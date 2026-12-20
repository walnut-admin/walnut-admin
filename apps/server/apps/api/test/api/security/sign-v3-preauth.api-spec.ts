import type { NestExpressApplication } from '@nestjs/platform-express'
import type { KeyObject } from 'node:crypto'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { Buffer } from 'node:buffer'
import { createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  buildPreAuthKeyPopRaw,
  buildSignV3PreRequestHeaders,
  preAuthKeyFingerprint,
  preAuthKeyKidForSpki,
  prepareSignV3PreRequest,
} from '@walnut/sign-sdk/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { resignAccessToken } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'
import {
  decryptSignInitialChallenge,
  generateClientRsaKeyPair,
  generateNonce,
  WALNUT_TEST_USER_AGENT,
} from '../helpers/sign-handshake'

/**
 * pre-auth B2（设备级 pk1 + v3-pre）真实 HTTP API spec：challenge/initial 可选 preAuthKey、P-256 PoP
 * 正负、匿名 v3-pre 成功/负向、R2-B reset 与 RSA 换钥清 key、`off/observe/required` 分派
 * （required 匿名 v2 → 40125、v3-pre 通过、已认证 pk1 → 40126、MFA-pending 宽限）。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md §4
 */
const PREAUTH_KEY_CACHE = (deviceId: string) => `SECURITY:SIGN:PREAUTH_KEY:${deviceId}`
const NONCE_KEY = (kid: string, nonce: string) => `SECURITY:SIGN:NONCE:V3P:${kid}:${nonce}`

interface TestP256Key {
  privateKey: KeyObject
  spki: string
  kid: string
  fp: string
}

interface ChallengeData {
  challengeId: string
  challenge: string
  issuedAt?: number
  expiresAt: number
  previousChallenge?: string | null
}

function makeP256Key(): TestP256Key {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  return {
    privateKey,
    spki,
    kid: preAuthKeyKidForSpki(spki),
    fp: preAuthKeyFingerprint(spki),
  }
}

function signP256(key: TestP256Key, message: string): string {
  return sign('sha256', Buffer.from(message, 'utf8'), {
    key: key.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url')
}

function preAuthKeyPayload(key: TestP256Key) {
  return { kid: key.kid, alg: 'ES256', publicKey: key.spki }
}

function popRaw(input: {
  deviceId: string
  key: TestP256Key
  challenge: ChallengeData
  nonce: string
}): string {
  return buildPreAuthKeyPopRaw({
    purpose: 'register',
    deviceId: input.deviceId,
    kid: input.key.kid,
    alg: 'ES256',
    spkiSha256Hex: input.key.fp,
    challengeId: input.challenge.challengeId,
    nonce: input.nonce,
    issuedAt: input.challenge.issuedAt ?? input.challenge.expiresAt - 120_000,
    expiresAt: input.challenge.expiresAt,
  })
}

describe('Round12 · pre-auth B2（pk1 登记 + v3-pre 验签 + required 匿名 v2）真实 HTTP', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let anonClient: WalnutApiClient
  let rsaPublicKeyPem: string
  let fixture: WalnutRootUserFixture
  let tokens: { userId: string; userName: string; accessToken: string; sessionKey: string }

  const seed8 = randomUUID().slice(0, 8)
  const keyA = makeP256Key()
  const keyB = makeP256Key()
  const keyC = makeP256Key()

  function setMode(mode: 'off' | 'observe' | 'prefer' | 'required'): void {
    const raw = app.get(ConfigService).get<{ mode?: string }>('app.signV3')
    if (raw === undefined) throw new Error('app.signV3 config missing')
    raw.mode = mode
  }

  async function challenge(input: {
    rsaPubKeyPem: string
    force: boolean
    preAuthKey: TestP256Key | null
  }): Promise<ChallengeData> {
    const res = await api.anon('POST', api.apiPath('/security/sign/challenge'), {
      rsaPubKey: input.rsaPubKeyPem,
      force: input.force,
      ...(input.preAuthKey === null ? {} : { preAuthKey: preAuthKeyPayload(input.preAuthKey) }),
    })
    expectOk(res, 'pre-auth challenge')
    return bodyOf<ChallengeData>(res).data
  }

  /** 用同一 RSA challenge 完成 RSA PoP +（可选）P-256 PoP 的 initial（支持换 RSA 的 previousNonce）。 */
  async function initialWithPreAuth(input: {
    rsaPubKeyPem: string
    rsaPrivateKeyPem: string
    challenge: ChallengeData
    force: boolean
    preAuthKey: TestP256Key | null
    popKey?: TestP256Key
    previousRsaPrivateKeyPem?: string
    omitPreAuthInInitial?: boolean
  }) {
    const nonce = decryptSignInitialChallenge(input.rsaPrivateKeyPem, input.challenge.challenge)
    const previousChallenge = input.challenge.previousChallenge ?? undefined
    const previousNonce =
      previousChallenge === undefined
        ? undefined
        : decryptSignInitialChallenge(
            input.previousRsaPrivateKeyPem ?? input.rsaPrivateKeyPem,
            previousChallenge,
          )

    const preAuthKey = input.preAuthKey
    const body = {
      rsaPubKey: input.rsaPubKeyPem,
      force: input.force,
      challengeId: input.challenge.challengeId,
      nonce,
      ...(previousNonce === undefined ? {} : { previousNonce }),
      ...(preAuthKey === null || input.omitPreAuthInInitial === true
        ? {}
        : {
            preAuthKey: {
              ...preAuthKeyPayload(preAuthKey),
              signature: signP256(
                input.popKey ?? preAuthKey,
                popRaw({
                  deviceId: api.deviceId,
                  key: preAuthKey,
                  challenge: input.challenge,
                  nonce,
                }),
              ),
            },
          }),
    }
    const res = await api.anon('POST', api.apiPath('/security/sign/initial'), body)
    return { res, nonce }
  }

  /** 生成一组 pre-auth v3-pre 请求头（canonical 用共享 prepareSignV3PreRequest + P-256 签名）。 */
  function preHeaders(input: {
    method: 'GET' | 'POST'
    path: string
    query?: string
    body?: unknown
    key: TestP256Key
    timestamp?: number
    nonce?: string
    kid?: string
    deviceId?: string
  }) {
    const target = input.query === undefined ? input.path : `${input.path}?${input.query}`
    const prepared = prepareSignV3PreRequest(
      {
        method: input.method,
        path: target,
        ...(input.body === undefined ? {} : { wireBody: JSON.stringify(input.body) }),
      },
      {
        timestamp: input.timestamp ?? Date.now(),
        nonce: input.nonce ?? generateNonce(),
        kid: input.kid ?? input.key.kid,
        deviceId: input.deviceId ?? api.deviceId,
      },
      WALNUT_TEST_USER_AGENT,
    )
    const headers: Record<string, string> = {
      ...buildSignV3PreRequestHeaders(prepared, signP256(input.key, prepared.raw)),
    }
    return { headers, nonce: prepared.nonce }
  }

  async function v3PreGetHome(key: TestP256Key, opts: { nonce?: string; timestamp?: number } = {}) {
    const { headers, nonce } = preHeaders({ method: 'GET', path: '/', key, ...opts })
    return { res: await api.unsigned('GET', api.apiPath('/'), undefined, headers), headers, nonce }
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    anonClient = await WalnutApiClient.create(app)
    rsaPublicKeyPem = createPublicKey(api.clientRsaPrivateKeyPem)
      .export({ type: 'spki', format: 'pem' })
      .toString()
    fixture = await registerRootUserFixture(app, api.pgDataSource, `preauth-${seed8}`)
    setMode('observe')
  })

  afterAll(async () => {
    setMode('off')
    if (api !== undefined) {
      const pg = api.pgDataSource
      if (fixture !== undefined) {
        await pg.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      }
      for (const deviceId of [api.deviceId, anonClient?.deviceId].filter(
        (item): item is string => typeof item === 'string' && item.length > 0,
      )) {
        await pg.query('DELETE FROM sys_device WHERE device_id = $1', [deviceId])
      }
      if (fixture !== undefined) await cleanupRootUserFixture(pg, fixture)
      await api.cleanupWalnutCacheKeys(
        ...[seed8, api.deviceId, anonClient?.deviceId, fixture?.userId].filter(
          (item): item is string => typeof item === 'string' && item.length > 0,
        ),
      )
    }
    await app?.close()
  })

  it('observe：challenge+initial 带 preAuthKey 登记成功（30d Redis），匿名 v3-pre 与匿名 v2 均可', async () => {
    const c = await challenge({ rsaPubKeyPem: rsaPublicKeyPem, force: true, preAuthKey: keyA })
    expect(typeof c.challengeId).toBe('string')
    expect(typeof c.issuedAt).toBe('number')
    expect(c.expiresAt - (c.issuedAt ?? 0)).toBe(120_000)

    const { res } = await initialWithPreAuth({
      rsaPubKeyPem: rsaPublicKeyPem,
      rsaPrivateKeyPem: api.clientRsaPrivateKeyPem,
      challenge: c,
      force: true,
      preAuthKey: keyA,
    })
    expectOk(res, 'initial with preAuthKey')

    expect(await api.hasWalnutCacheKey(PREAUTH_KEY_CACHE(api.deviceId))).toBe(true)
    const ttl = await api.getWalnutCacheTtl(PREAUTH_KEY_CACHE(api.deviceId))
    expect(ttl).toBeGreaterThan(29 * 24 * 3600)
    expect(ttl).toBeLessThanOrEqual(30 * 24 * 3600)

    const v3pre = await v3PreGetHome(keyA)
    expectOk(v3pre.res, 'anonymous v3-pre GET /')

    // observe 下匿名 v2 仍可用
    expectOk(await api.anon('GET', api.apiPath('/')), 'anonymous v2 under observe')
  })

  it('登记负向：错 PoP / 换 key / 缺 preAuthKey / 未绑定 challenge 带 key / 错材料 → 40099 且旧 key 仍有效', async () => {
    // 1) 错 PoP（用 keyB 签 keyA 的 PoP 原文）→ 40099
    {
      const c = await challenge({ rsaPubKeyPem: rsaPublicKeyPem, force: true, preAuthKey: keyA })
      const { res } = await initialWithPreAuth({
        rsaPubKeyPem: rsaPublicKeyPem,
        rsaPrivateKeyPem: api.clientRsaPrivateKeyPem,
        challenge: c,
        force: true,
        preAuthKey: keyA,
        popKey: keyB,
      })
      expect(bodyOf(res).code).toBe(40099)
    }

    // 2) challenge 绑定 keyA，initial 提交 keyB（B 的 PoP 正确）→ 40099 绑定不符
    {
      const c = await challenge({ rsaPubKeyPem: rsaPublicKeyPem, force: true, preAuthKey: keyA })
      const { res } = await initialWithPreAuth({
        rsaPubKeyPem: rsaPublicKeyPem,
        rsaPrivateKeyPem: api.clientRsaPrivateKeyPem,
        challenge: c,
        force: true,
        preAuthKey: keyB,
      })
      expect(bodyOf(res).code).toBe(40099)
    }

    // 3) challenge 绑定 keyA，initial 不带 preAuthKey → 40099（绑定必须兑现）
    {
      const c = await challenge({ rsaPubKeyPem: rsaPublicKeyPem, force: true, preAuthKey: keyA })
      const { res } = await initialWithPreAuth({
        rsaPubKeyPem: rsaPublicKeyPem,
        rsaPrivateKeyPem: api.clientRsaPrivateKeyPem,
        challenge: c,
        force: true,
        preAuthKey: keyA,
        omitPreAuthInInitial: true,
      })
      expect(bodyOf(res).code).toBe(40099)
    }

    // 4) challenge 未绑定 preAuthKey，initial 却提交 → 40099
    {
      const c = await challenge({ rsaPubKeyPem: rsaPublicKeyPem, force: true, preAuthKey: null })
      const { res } = await initialWithPreAuth({
        rsaPubKeyPem: rsaPublicKeyPem,
        rsaPrivateKeyPem: api.clientRsaPrivateKeyPem,
        challenge: c,
        force: true,
        preAuthKey: keyA,
      })
      expect(bodyOf(res).code).toBe(40099)
    }

    // 5) challenge 的 preAuthKey 材料非法（kid 与 SPKI 不匹配）→ 40099
    {
      const res = await api.anon('POST', api.apiPath('/security/sign/challenge'), {
        rsaPubKey: rsaPublicKeyPem,
        force: true,
        preAuthKey: { kid: keyB.kid, alg: 'ES256', publicKey: keyA.spki },
      })
      expect(bodyOf(res).code).toBe(40099)
    }

    // 以上失败均未写状态：旧 keyA 仍能签 v3-pre；Redis 仍为 keyA
    expectOk((await v3PreGetHome(keyA)).res, 'old key remains valid after failed enrollments')
  })

  it('匿名 v3-pre 负向：篡改 query / body、错 kid、重放、越窗、缺设备、缺 key → 40126 / 40113 / 40125', async () => {
    // 篡改 query：按 `a=1` 签，实际发 `a=2` → 40126 preauth_signature_invalid
    {
      const { headers } = preHeaders({ method: 'GET', path: '/', query: 'a=1', key: keyA })
      const res = await api.unsigned('GET', `${api.apiPath('/')}?a=2`, undefined, headers)
      expect(bodyOf(res).code).toBe(40126)
      expect(bodyOf(res).meta?.reason).toBe('preauth_signature_invalid')
    }

    // 篡改 body：按 {a:1} 签，实际发 {a:2} → 40126 preauth_signature_invalid
    {
      const { headers } = preHeaders({
        method: 'POST',
        path: '/auth/opaque/user/login/start',
        body: { a: 1 },
        key: keyA,
      })
      const res = await api.unsigned(
        'POST',
        api.apiPath('/auth/opaque/user/login/start'),
        { a: 2 },
        headers,
      )
      expect(bodyOf(res).code).toBe(40126)
      expect(bodyOf(res).meta?.reason).toBe('preauth_signature_invalid')
    }

    // 错 kid（格式合法但非本设备 activeKid）→ 40126 preauth_key_unknown；失败不写 nonce
    {
      const wrongKid = 'pk1-AAAAAAAAAAAAAAAA'
      const { headers, nonce } = preHeaders({
        method: 'GET',
        path: '/',
        key: keyA,
        kid: wrongKid,
      })
      const res = await api.unsigned('GET', api.apiPath('/'), undefined, headers)
      expect(bodyOf(res).code).toBe(40126)
      expect(bodyOf(res).meta?.reason).toBe('preauth_key_unknown')
      expect(await api.hasWalnutCacheKey(NONCE_KEY(wrongKid, nonce))).toBe(false)
    }

    // 越窗：-121s → 40113
    {
      const stale = await v3PreGetHome(keyA, { timestamp: Date.now() - 121_000 })
      expect(bodyOf(stale.res).code).toBe(40113)
    }

    // 重放：同一签名头第二次 → 40126 preauth_nonce_replay
    {
      const first = await v3PreGetHome(keyA)
      expectOk(first.res, 'first v3-pre request')
      const replay = await api.unsigned('GET', api.apiPath('/'), undefined, first.headers)
      expect(bodyOf(replay).code).toBe(40126)
      expect(bodyOf(replay).meta?.reason).toBe('preauth_nonce_replay')
      // 验签通过后已写独立 V3P nonce 命名空间
      expect(await api.hasWalnutCacheKey(NONCE_KEY(keyA.kid, first.nonce))).toBe(true)
    }

    // 缺 DEVICE_ID cookie → 40126 preauth_device_missing；恢复后可用
    {
      const saved = api.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID)
      const { headers } = preHeaders({ method: 'GET', path: '/', key: keyA })
      api.dropCookie(WalnutAdminConstCookieKeys.DEVICE_ID)
      try {
        const res = await api.unsigned('GET', api.apiPath('/'), undefined, headers)
        expect(bodyOf(res).code).toBe(40126)
        expect(bodyOf(res).meta?.reason).toBe('preauth_device_missing')
      } finally {
        if (saved !== undefined) api.setCookie(WalnutAdminConstCookieKeys.DEVICE_ID, saved)
      }
    }

    // 缺 pre-auth key 记录 → 40125 preauth_key_required（不是 40126）；随后重登记恢复
    {
      await api.cleanupFixedCacheKeys(PREAUTH_KEY_CACHE(api.deviceId))
      const missing = await v3PreGetHome(keyA)
      expect(bodyOf(missing.res).code).toBe(40125)
      expect(bodyOf(missing.res).meta?.reason).toBe('preauth_key_required')

      const c = await challenge({ rsaPubKeyPem: rsaPublicKeyPem, force: true, preAuthKey: keyA })
      const { res } = await initialWithPreAuth({
        rsaPubKeyPem: rsaPublicKeyPem,
        rsaPrivateKeyPem: api.clientRsaPrivateKeyPem,
        challenge: c,
        force: true,
        preAuthKey: keyA,
      })
      expectOk(res, 're-enroll pre-auth key after cache loss')
      expectOk((await v3PreGetHome(keyA)).res, 'v3-pre after re-enrollment')
    }
  })

  it('R2-B reset：清 pre-auth key（v3-pre → 40125）；随后可重新登记', async () => {
    tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)

    const reset = await api.root('POST', api.apiPath('/security/sign/reset'), {})
    expectOk(reset, 'R2-B reset')
    expect(await api.hasWalnutCacheKey(PREAUTH_KEY_CACHE(api.deviceId))).toBe(false)

    const after = await v3PreGetHome(keyA)
    expect(bodyOf(after.res).code).toBe(40125)
    expect(bodyOf(after.res).meta?.reason).toBe('preauth_key_required')

    // reset 也清了 RSA：重新登记 RSA + preAuthKey（首次路径，无 previousNonce）
    const c = await challenge({ rsaPubKeyPem: rsaPublicKeyPem, force: false, preAuthKey: keyA })
    const { res } = await initialWithPreAuth({
      rsaPubKeyPem: rsaPublicKeyPem,
      rsaPrivateKeyPem: api.clientRsaPrivateKeyPem,
      challenge: c,
      force: false,
      preAuthKey: keyA,
    })
    expectOk(res, 're-enroll RSA + preAuthKey after reset')
    expectOk((await v3PreGetHome(keyA)).res, 'v3-pre after reset re-enrollment')
    api.setAuth(null)
  })

  it('RSA 换钥：带新 preAuthKey 替换（旧 pk1 → unknown）；不带 preAuthKey 的 RSA 换钥清旧 preauth', async () => {
    const nextRsa = generateClientRsaKeyPair()
    const c1 = await challenge({
      rsaPubKeyPem: nextRsa.publicKeyPem,
      force: true,
      preAuthKey: keyB,
    })
    expect(typeof c1.previousChallenge).toBe('string')
    const first = await initialWithPreAuth({
      rsaPubKeyPem: nextRsa.publicKeyPem,
      rsaPrivateKeyPem: nextRsa.privateKeyPem,
      previousRsaPrivateKeyPem: api.clientRsaPrivateKeyPem,
      challenge: c1,
      force: true,
      preAuthKey: keyB,
    })
    expectOk(first.res, 'RSA rotate with new preAuthKey')

    expectOk((await v3PreGetHome(keyB)).res, 'new pk1 unaffected by RSA change with keyB')

    const oldKey = await v3PreGetHome(keyA)
    expect(bodyOf(oldKey.res).code).toBe(40126)
    expect(bodyOf(oldKey.res).meta?.reason).toBe('preauth_key_unknown')

    // 再次 RSA 换钥，不带 preAuthKey → 旧 preauth key 清除
    const nextRsa2 = generateClientRsaKeyPair()
    const c2 = await challenge({
      rsaPubKeyPem: nextRsa2.publicKeyPem,
      force: true,
      preAuthKey: null,
    })
    const second = await initialWithPreAuth({
      rsaPubKeyPem: nextRsa2.publicKeyPem,
      rsaPrivateKeyPem: nextRsa2.privateKeyPem,
      previousRsaPrivateKeyPem: nextRsa.privateKeyPem,
      challenge: c2,
      force: true,
      preAuthKey: null,
    })
    expectOk(second.res, 'RSA rotate without preAuthKey')
    const cleared = await v3PreGetHome(keyB)
    expect(bodyOf(cleared.res).code).toBe(40125)
    expect(bodyOf(cleared.res).meta?.reason).toBe('preauth_key_required')

    // 同 RSA 幂等路径再登记 preAuthKey（keyC），供 required 用例使用
    const c3 = await challenge({
      rsaPubKeyPem: nextRsa2.publicKeyPem,
      force: true,
      preAuthKey: keyC,
    })
    const third = await initialWithPreAuth({
      rsaPubKeyPem: nextRsa2.publicKeyPem,
      rsaPrivateKeyPem: nextRsa2.privateKeyPem,
      challenge: c3,
      force: true,
      preAuthKey: keyC,
    })
    expectOk(third.res, 're-enroll preAuthKey C on same RSA')
    expectOk((await v3PreGetHome(keyC)).res, 'v3-pre with keyC')
  })

  it('required：匿名 v2 → 40125 preauth_key_required；v3-pre 通过；已认证 pk1 → 40126；post-MFA 不享宽限；off → 40129', async () => {
    setMode('required')

    // 匿名 v2（独立 anonClient，aesKey 有效、单因子签名合法）→ 40125 preauth_key_required
    // （off/observe/prefer 仍可用）；证明是 required 策略拒绝，而不是无效签名。
    const anonV2 = await anonClient.anon('GET', anonClient.apiPath('/'))
    expect(bodyOf(anonV2).code).toBe(40125)
    expect(bodyOf(anonV2).meta?.reason).toBe('preauth_key_required')

    // 匿名 v3-pre → 20000
    expectOk((await v3PreGetHome(keyC)).res, 'v3-pre under required')

    // 已认证请求使用 pk1 信封（前缀与主体不匹配）→ 40126 envelope_invalid
    api.setAuth(tokens)
    const preAuthOnAuthed = preHeaders({ method: 'GET', path: '/auth/mfa/status', key: keyC })
    const mismatched = await api.unsigned('GET', api.apiPath('/auth/mfa/status'), undefined, {
      ...preAuthOnAuthed.headers,
      Authorization: `Bearer ${tokens.accessToken}`,
    })
    expect(bodyOf(mismatched).code).toBe(40126)
    expect(bodyOf(mismatched).meta?.reason).toBe('envelope_invalid')

    // V3R-01 修复后：本 spec 的登录会话已 seed MFA verified cache（= MFA 已完成），虽有
    // `mfaVerified=false`（设备不信任 / AT 语义为 isTrusted），也不再享受 required v2 宽限 → 40125。
    // 真正的 fresh MFA-pending 20000 宽限路径见 session-key-v3.api-spec（pendingClient）。
    const pendingV2 = await api.root('GET', api.apiPath('/auth/mfa/status'))
    expect(bodyOf(pendingV2).code).toBe(40125)
    expect(bodyOf(pendingV2).meta?.reason).toBe('v3_required')

    // 已满足 MFA 的 AT（重签 mfaVerified=true）→ v2 40125 v3_required
    const verifiedToken = await resignAccessToken(app, tokens.accessToken, { mfaVerified: true })
    const savedAuth = api.getAuth()
    api.setAuth({ ...tokens, accessToken: verifiedToken })
    let verifiedCode = 0
    let verifiedReason: unknown
    try {
      const res = await api.root('GET', api.apiPath('/auth/permissions'))
      verifiedCode = bodyOf(res).code
      verifiedReason = bodyOf(res).meta?.reason
    } finally {
      api.setAuth(savedAuth)
    }
    expect(verifiedCode).toBe(40125)
    expect(verifiedReason).toBe('v3_required')

    // off 回滚：v3 请求 → 40129；匿名 v2 恢复
    setMode('off')
    const v3Off = await v3PreGetHome(keyC)
    expect(bodyOf(v3Off.res).code).toBe(40129)
    expect(bodyOf(v3Off.res).meta?.reason).toBe('v3_disabled')

    expectOk(
      await anonClient.anon('GET', anonClient.apiPath('/')),
      'anonymous v2 after off rollback',
    )
    setMode('observe')
  })
})
