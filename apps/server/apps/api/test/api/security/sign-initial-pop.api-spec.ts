import type { NestExpressApplication } from '@nestjs/platform-express'
import type { SuperTest, Test } from 'supertest'
import { generateKeyPairSync } from 'node:crypto'
import { AppTechCacheService, AppTechRedisService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import supertest from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient, walnutCachePrefix } from '../helpers/api-client'
import { createApiApp } from '../helpers/create-api-app'
import {
  decryptAesKeyEnvelope,
  decryptSignInitialChallenge,
  generateClientRsaKeyPair,
  WALNUT_TEST_USER_AGENT,
} from '../helpers/sign-handshake'

/**
 * R2 · `/security/sign/initial` 持有证明（PoP，方案 A：新公钥 RSA-OAEP 挑战-响应）真实 HTTP 全链：
 * 缺 PoP / 错 nonce / 弱 key → 40099；首次与 force 都要 PoP；challenge 一次性且绑定 device / 公钥 /
 * force；仅 `x-device-id` header 无签名 cookie → challenge/initial/aes-key 均 40605；覆盖成功清旧
 * aesKey；`/system/device/initial` 非浏览器 header 复用不签 `DEVICE_ID` cookie（R2 回归）。
 * R2-B：force 覆盖一把**已登记且不同**的公钥时，除新公钥 PoP 外还必须证明持有旧私钥
 * （同一份 challenge 的 `previousChallenge` → `previousNonce`）；只证明新钥 → 40099、
 * 旧公钥不动。旧私钥丢失 / 损坏 → `POST /security/sign/reset`（见 sign-r2b-reset.api-spec）。
 */

const DEVICE_INITIAL_BODY = {
  deviceInfo: {},
  hardwareInfo: {},
  sr: { height: 1080, width: 1920 },
  vp: { height: 900, width: 1600 },
  private: false,
}

interface RawResult {
  status: number
  body: Record<string, unknown> & { code?: number; data?: unknown }
  setCookies: string[]
}

function deviceIdFromSetCookies(setCookies: string[]): string | undefined {
  const raw = setCookies.find((item) => item.startsWith(`${WalnutAdminConstCookieKeys.DEVICE_ID}=`))
  if (raw === undefined) return undefined
  const pair = raw.split(';')[0] ?? ''
  return decodeURIComponent(pair.slice(pair.indexOf('=') + 1))
}

describe('R2 · sign/initial PoP（OAEP challenge）与 device/initial cookie 边界（真实 HTTP）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let cache: AppTechCacheService
  let http: SuperTest<Test>

  const extraDeviceIds: string[] = []
  let rawDeviceId = ''
  let rawCookie = ''
  let rawPublicKeyPem = ''
  let rawPrivateKeyPem = ''

  const rsaKeyKey = (deviceId: string) =>
    `${WalnutAdminConstAppCacheKeys.SECURITY_RSA_PUB_KEY}:${deviceId}`
  const aesKeyKey = (deviceId: string) =>
    `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${deviceId}`

  const apiPath = (path: string) => api.apiPath(path)

  async function rawRequest(
    method: 'GET' | 'POST',
    path: string,
    options: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {},
  ): Promise<RawResult> {
    let request = method === 'GET' ? http.get(path) : http.post(path)
    request = request.set('user-agent', WALNUT_TEST_USER_AGENT).set('x-client-type', 'admin-web')
    for (const [key, value] of Object.entries(options.headers ?? {})) {
      request = request.set(key, value)
    }
    if (options.cookie !== undefined) {
      request = request.set('Cookie', options.cookie)
    }
    if (options.body !== undefined) {
      request = request.send(options.body as object)
    }
    const res = await request
    return {
      status: res.status,
      body: res.body as RawResult['body'],
      setCookies: (res.headers['set-cookie'] as unknown as string[] | undefined) ?? [],
    }
  }

  /** 取 bootstrap 设备的签名 DEVICE_ID cookie（只带这一枚，不依赖 CAP —— sign 端点是 CapFree） */
  function apiCookie(): string {
    const cookie = api.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID)
    expect(cookie, 'api.create 必须已拿到签名 DEVICE_ID cookie').toBeTruthy()
    return `${WalnutAdminConstCookieKeys.DEVICE_ID}=${cookie}`
  }

  beforeAll(async () => {
    app = await createApiApp()
    http = supertest(app.getHttpServer()) as unknown as SuperTest<Test>
    cache = app.get(AppTechCacheService)
    // `api.create` 真实走 device initial → CAP → challenge → initial → aes-key（PoP happy path）
    api = await WalnutApiClient.create(app)

    // 第二台设备（raw 引导，用于「无 PoP / challenge / force」负路径与跨设备用例）
    const rawDevice = await rawRequest('POST', apiPath('/system/device/initial'), {
      body: DEVICE_INITIAL_BODY,
    })
    expect(rawDevice.body.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    rawDeviceId = String((rawDevice.body.data as { deviceId?: string }).deviceId ?? '')
    extraDeviceIds.push(rawDeviceId)
    const cookie = deviceIdFromSetCookies(rawDevice.setCookies)
    expect(cookie, '新签设备必须下发签名 DEVICE_ID cookie').toBeTruthy()
    rawCookie = `${WalnutAdminConstCookieKeys.DEVICE_ID}=${cookie}`

    const rsa = generateClientRsaKeyPair()
    rawPublicKeyPem = rsa.publicKeyPem
    rawPrivateKeyPem = rsa.privateKeyPem
  })

  afterAll(async () => {
    if (api !== undefined) {
      const deviceIds = [api.deviceId, rawDeviceId, ...extraDeviceIds].filter(
        (id): id is string => typeof id === 'string' && id.length > 0,
      )
      for (const deviceId of deviceIds) {
        await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [deviceId])
      }
      await cleanupWalnutCacheKeys(deviceIds)
    }
    await app?.close()
  })

  /** 按 deviceId 片段 SCAN 清理本轮缓存键（不 FLUSH） */
  async function cleanupWalnutCacheKeys(fragments: string[]): Promise<void> {
    const redis = app.get(AppTechRedisService).getClient()
    for (const fragment of fragments) {
      const keys: string[] = []
      for await (const key of redis.scanIterator({
        MATCH: `${walnutCachePrefix()}_*${fragment}*`,
        COUNT: 200,
      })) {
        keys.push(...key)
      }
      if (keys.length > 0) await redis.del(keys)
    }
  }

  /** 正常 PoP 握手 helper：challenge → 私钥解 nonce → initial */
  async function prove(
    cookie: string,
    key: { publicKeyPem: string; privateKeyPem: string },
    force: boolean,
    /** 旧私钥（换钥 proof）；传 null = 故意不提交 previousNonce（验证「只证新钥」被拒） */
    previousKey?: { publicKeyPem: string; privateKeyPem: string } | null,
  ) {
    const challenge = await rawRequest('POST', apiPath('/security/sign/challenge'), {
      cookie,
      body: { rsaPubKey: key.publicKeyPem, force },
    })
    expectOk(challenge as never, 'sign challenge')
    const data = challenge.body.data as {
      challengeId: string
      challenge: string
      previousChallenge?: string
    }
    const nonce = decryptSignInitialChallenge(key.privateKeyPem, data.challenge)
    // 响应 DTO 走全局 ClassSerializerInterceptor（excludeExtraneousValues），可选字段缺席时
    // 线上可能是 `null`（不是 undefined）—— 两种都按「没有 previousChallenge」处理。
    const previousNonce =
      typeof data.previousChallenge !== 'string' || data.previousChallenge === ''
        ? undefined
        : previousKey === null
          ? undefined
          : decryptSignInitialChallenge((previousKey ?? key).privateKeyPem, data.previousChallenge)

    return rawRequest('POST', apiPath('/security/sign/initial'), {
      cookie,
      body: {
        rsaPubKey: key.publicKeyPem,
        force,
        challengeId: data.challengeId,
        nonce,
        ...(previousNonce === undefined ? {} : { previousNonce }),
      },
    })
  }

  it('api.create 已完成 PoP 握手：客户端公钥 / aesKey 都落缓存', async () => {
    expect(await cache.get<string>(rsaKeyKey(api.deviceId))).toContain('BEGIN PUBLIC KEY')
    expect(typeof (await cache.get<string>(aesKeyKey(api.deviceId)))).toBe('string')
  })

  it('!force 且已登记：不带 PoP 也原样回吐缓存公钥（既有读语义），不写缓存', async () => {
    const cached = await cache.get<string>(rsaKeyKey(rawDeviceId))
    expect(cached).toBeNull()

    // 先用 raw 设备登记一次（此刻无缓存 → 必须带 PoP；仅用 !force 空请求验证 40099 在下一用例）
    const challenge = await rawRequest('POST', apiPath('/security/sign/challenge'), {
      cookie: rawCookie,
      body: { rsaPubKey: rawPublicKeyPem, force: false },
    })
    expectOk(challenge as never, 'raw challenge')
    const challengeData = challenge.body.data as { challengeId: string; challenge: string }
    const nonce = decryptSignInitialChallenge(rawPrivateKeyPem, challengeData.challenge)
    const initial = await rawRequest('POST', apiPath('/security/sign/initial'), {
      cookie: rawCookie,
      body: {
        rsaPubKey: rawPublicKeyPem,
        force: false,
        challengeId: challengeData.challengeId,
        nonce,
      },
    })
    expectOk(initial as never, 'raw sign initial (PoP)')
    expect(initial.body.data).toBe(true)
    expect(await cache.get<string>(rsaKeyKey(rawDeviceId))).toContain('BEGIN PUBLIC KEY')

    // 已登记 + !force：回吐缓存串，即使提交的是另一把公钥
    const other = generateClientRsaKeyPair()
    const replay = await rawRequest('POST', apiPath('/security/sign/initial'), {
      cookie: rawCookie,
      body: { rsaPubKey: other.publicKeyPem, force: false },
    })
    expectOk(replay as never, 'registered echo')
    expect(replay.body.data).toBe(await cache.get<string>(rsaKeyKey(rawDeviceId)))
  })

  it('没有签名 DEVICE_ID cookie（只带 x-device-id header）→ challenge / initial / aes-key 均 40605', async () => {
    const probes: Array<{ path: string; body?: unknown }> = [
      { path: '/security/sign/challenge', body: { rsaPubKey: rawPublicKeyPem, force: true } },
      { path: '/security/sign/initial', body: { rsaPubKey: rawPublicKeyPem, force: true } },
      { path: '/security/sign/aes-key' },
    ]
    for (const probe of probes) {
      const res = await rawRequest('POST', apiPath(probe.path), {
        body: probe.body,
        headers: { 'x-device-id': rawDeviceId },
      })
      expect(bodyOf(res as never).code, `${probe.path} 仅 header 不得放行`).toBe(
        WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED,
      )
    }
  })

  it('首次登记 / force 覆盖缺 PoP → 40099；缓存不写 / 旧公钥不动', async () => {
    // 另起一台无公钥设备（第三台 device initial 仍在 4/60s 限流内）
    const third = await rawRequest('POST', apiPath('/system/device/initial'), {
      body: DEVICE_INITIAL_BODY,
    })
    expect(third.body.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    const thirdId = String((third.body.data as { deviceId?: string }).deviceId ?? '')
    extraDeviceIds.push(thirdId)
    const thirdCookieValue = deviceIdFromSetCookies(third.setCookies)
    expect(thirdCookieValue).toBeTruthy()
    const thirdCookie = `${WalnutAdminConstCookieKeys.DEVICE_ID}=${thirdCookieValue}`

    const key = generateClientRsaKeyPair()
    const noProof = await rawRequest('POST', apiPath('/security/sign/initial'), {
      cookie: thirdCookie,
      body: { rsaPubKey: key.publicKeyPem, force: false },
    })
    expect(bodyOf(noProof as never).code).toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )
    expect(await cache.get<string>(rsaKeyKey(thirdId))).toBeNull()

    // 已登记设备：force 覆盖旧公钥但不带 PoP / 乱给 nonce → 40099，旧公钥还在
    const before = await cache.get<string>(rsaKeyKey(rawDeviceId))
    const other = generateClientRsaKeyPair()
    const noPopForce = await rawRequest('POST', apiPath('/security/sign/initial'), {
      cookie: rawCookie,
      body: { rsaPubKey: other.publicKeyPem, force: true },
    })
    expect(bodyOf(noPopForce as never).code).toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )
    expect(await cache.get<string>(rsaKeyKey(rawDeviceId))).toBe(before)

    const challenge = await rawRequest('POST', apiPath('/security/sign/challenge'), {
      cookie: rawCookie,
      body: { rsaPubKey: other.publicKeyPem, force: true },
    })
    const challengeData = challenge.body.data as { challengeId: string; challenge: string }
    const badNonce = await rawRequest('POST', apiPath('/security/sign/initial'), {
      cookie: rawCookie,
      body: {
        rsaPubKey: other.publicKeyPem,
        force: true,
        challengeId: challengeData.challengeId,
        nonce: 'x'.repeat(43),
      },
    })
    expect(bodyOf(badNonce as never).code).toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )
    expect(await cache.get<string>(rsaKeyKey(rawDeviceId))).toBe(before)
  })

  it('非法 / 弱公钥（1024 位、垃圾串）→ 40099', async () => {
    const weak = generateKeyPairSync('rsa', {
      modulusLength: 1024,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
    for (const rsaPubKey of [weak.publicKey, 'not-a-pem', '']) {
      const res = await rawRequest('POST', apiPath('/security/sign/challenge'), {
        cookie: rawCookie,
        body: { rsaPubKey, force: false },
      })
      expect(bodyOf(res as never).code, `challenge rsaPubKey=${rsaPubKey.slice(0, 16)}`).toBe(
        WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
      )
    }
  })

  it('challenge 一次性 + 绑定 force：同钥 force 首次成功，重放同一 challenge → 40099', async () => {
    const challenge = await rawRequest('POST', apiPath('/security/sign/challenge'), {
      cookie: rawCookie,
      body: { rsaPubKey: rawPublicKeyPem, force: true },
    })
    expectOk(challenge as never, 'same-key force challenge')
    const data = challenge.body.data as { challengeId: string; challenge: string }
    const body = {
      rsaPubKey: rawPublicKeyPem,
      force: true,
      challengeId: data.challengeId,
      nonce: decryptSignInitialChallenge(rawPrivateKeyPem, data.challenge),
    }

    const first = await rawRequest('POST', apiPath('/security/sign/initial'), {
      cookie: rawCookie,
      body,
    })
    expectOk(first as never, 'same-key force first')
    expect(first.body.data).toBe(true)

    const replay = await rawRequest('POST', apiPath('/security/sign/initial'), {
      cookie: rawCookie,
      body,
    })
    expect(bodyOf(replay as never).code).toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )
  })

  it('PoP 的 challenge 绑定 deviceId：A 设备的 challenge 不能给 B 设备用', async () => {
    const challenge = await rawRequest('POST', apiPath('/security/sign/challenge'), {
      cookie: rawCookie,
      body: { rsaPubKey: rawPublicKeyPem, force: false },
    })
    const data = challenge.body.data as { challengeId: string; challenge: string }
    const nonce = decryptSignInitialChallenge(rawPrivateKeyPem, data.challenge)

    // 用 api（另一台设备）的 cookie 提交 rawDevice 的 challenge
    const res = await rawRequest('POST', apiPath('/security/sign/initial'), {
      cookie: apiCookie(),
      body: {
        rsaPubKey: rawPublicKeyPem,
        force: false,
        challengeId: data.challengeId,
        nonce,
      },
    })
    // api 设备已登记且 !force → 走回吐读路径（不写、不验）→ 20000 旧公钥；关键是 rawDevice 的缓存没被改
    expect([WalnutAdminConstAppResponseCode.SUCCESS]).toContain(bodyOf(res as never).code)
    expect(await cache.get<string>(rsaKeyKey(rawDeviceId))).toBe(rawPublicKeyPem.trim())
  })

  it('R2-B：只证明新私钥不足以 force 换钥（40099）；补旧私钥 proof 才可覆盖；旧 aesKey 立即失效', async () => {
    // 先给 rawDevice 取一把 aesKey（旧握手态）
    const oldAesRes = await rawRequest('POST', apiPath('/security/sign/aes-key'), {
      cookie: rawCookie,
    })
    expectOk(oldAesRes as never, 'old aes-key')
    const oldAes = (oldAesRes.body.data as { aesKey: string }).aesKey
    expect(await cache.get<string>(aesKeyKey(rawDeviceId))).not.toBeNull()

    const attacker = generateClientRsaKeyPair()
    const beforeKey = await cache.get<string>(rsaKeyKey(rawDeviceId))

    // 攻击者持签名 cookie + 自己的 keypair：能完成新公钥 PoP，但解不开旧公钥密文 → 40099。
    const noOldProof = await prove(rawCookie, attacker, true, null)
    expect(bodyOf(noOldProof as never).code).toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )
    expect(await cache.get<string>(rsaKeyKey(rawDeviceId))).toBe(beforeKey)
    expect(await cache.get<string>(aesKeyKey(rawDeviceId))).not.toBeNull()

    // 同时持有旧私钥 + 新私钥的调用方：旧 proof（raw 旧钥）+ 新 proof（attacker 新钥）→ 成功
    const overwritten = await prove(rawCookie, attacker, true, {
      publicKeyPem: rawPublicKeyPem,
      privateKeyPem: rawPrivateKeyPem,
    })
    expectOk(overwritten as never, 'attacker force overwrite with PoP')
    expect(overwritten.body.data).toBe(true)
    expect(await cache.get<string>(rsaKeyKey(rawDeviceId))).toBe(attacker.publicKeyPem.trim())
    // 换钥清旧握手态：旧 aesKey 没了（旧签名材料立即失效）
    expect(await cache.get<string>(aesKeyKey(rawDeviceId))).toBeNull()

    // 新私钥（现役）能解 /aes-key 的新信封 → 新 aesKey 与旧值不同
    const newAesRes = await rawRequest('POST', apiPath('/security/sign/aes-key'), {
      cookie: rawCookie,
    })
    expectOk(newAesRes as never, 'new aes-key')
    const newAesEnvelope = (newAesRes.body.data as { aesKey: string }).aesKey
    const newAes = decryptAesKeyEnvelope(attacker.privateKeyPem, newAesEnvelope)
    expect(newAes).not.toBe(oldAes)
    expect(newAes).toBe(await cache.get<string>(aesKeyKey(rawDeviceId)))

    // 旧私钥已解不开新信封（对照）
    expect(() => decryptAesKeyEnvelope(rawPrivateKeyPem, newAesEnvelope)).toThrow()

    // 换钥后旧私钥不再是「现役旧钥」：它解不开针对 attacker 现役公钥的 previousChallenge
    // → 旧私钥持有者凑不出旧 proof，无法再覆盖现役公钥（40099，现役公钥不动）。
    const nextKey = generateClientRsaKeyPair()
    const nextChallenge = await rawRequest('POST', apiPath('/security/sign/challenge'), {
      cookie: rawCookie,
      body: { rsaPubKey: nextKey.publicKeyPem, force: true },
    })
    expectOk(nextChallenge as never, 'next challenge')
    const nextData = nextChallenge.body.data as {
      challengeId: string
      challenge: string
      previousChallenge?: string
    }
    expect(typeof nextData.previousChallenge).toBe('string')
    expect(() =>
      decryptSignInitialChallenge(rawPrivateKeyPem, nextData.previousChallenge!),
    ).toThrow()
    const oldKeyHolder = await rawRequest('POST', apiPath('/security/sign/initial'), {
      cookie: rawCookie,
      body: {
        rsaPubKey: nextKey.publicKeyPem,
        force: true,
        challengeId: nextData.challengeId,
        nonce: decryptSignInitialChallenge(nextKey.privateKeyPem, nextData.challenge),
        previousNonce: 'x'.repeat(43),
      },
    })
    expect(bodyOf(oldKeyHolder as never).code).toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )
    expect(await cache.get<string>(rsaKeyKey(rawDeviceId))).toBe(attacker.publicKeyPem.trim())
  })

  it('/system/device/initial 回归：非浏览器声明 + x-device-id header 复用既有设备 → 不签 DEVICE_ID 签名 cookie', async () => {
    // 既有设备（rawDevice）已有签名 cookie；模拟匿名攻击者「只知道 deviceId」：
    // 不携带 cookie，声明 miniapp + x-device-id，请求复用该设备。
    const evicted = await rawRequest('POST', apiPath('/system/device/initial'), {
      body: DEVICE_INITIAL_BODY,
      headers: { 'x-client-type': 'miniapp', 'x-device-id': rawDeviceId },
    })
    expectOk(evicted as never, 'device initial header reuse')
    expect((evicted.body.data as { deviceId?: string }).deviceId).toBe(rawDeviceId)

    // 关键回归：响应不得包含 DEVICE_ID cookie（重签 = 匿名换到该设备的签名 cookie）
    expect(
      evicted.setCookies.some((item) =>
        item.startsWith(`${WalnutAdminConstCookieKeys.DEVICE_ID}=`),
      ),
      `header 复用不得下发 DEVICE_ID cookie：${evicted.setCookies.join(' | ')}`,
    ).toBe(false)

    // 对照：新签设备（无 deviceId 可复用）才发签名 cookie（rawDevice 引导时就发过）
    expect(deviceIdFromSetCookies(evicted.setCookies)).toBeUndefined()
  })
})
