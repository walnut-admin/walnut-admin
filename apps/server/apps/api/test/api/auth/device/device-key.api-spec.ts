import type { NestExpressApplication } from '@nestjs/platform-express'
import type { KeyObject } from 'node:crypto'
import type { WalnutAuthTokens } from '../../helpers/api-client'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { Buffer } from 'node:buffer'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import * as process from 'node:process'
import { AuthSessionService } from '@walnut-server/auth'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { SysUserRepositoryService, SysUserSharedService } from '@walnut-server/identity'
import { AppTokenService } from '@walnut-server/token'
import {
  AuthRoutes,
  ClientType,
  DESKTOP_APPROVE_SIGN_CONTEXT,
  WalnutAdminConstAppResponseCode,
} from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import { cleanupRootUserFixture, registerRootUserFixture } from '../../helpers/auth-login'
import { performHttpOpaqueLoginWithClient } from '../../helpers/client-login'
import { createApiApp } from '../../helpers/create-api-app'

/**
 * 桌面设备密钥真实 HTTP 全链（真实 PG + Redis + auth 内核 metadata）。
 *
 * 覆盖：注册 → 列表 → 同设备 active 冲突 40066 → 用注册的 key 批准 intent
 * → 轮换（旧 key 不能再验签 40065 / 新 key 可以）→ 吊销（幂等、不复活）→ 列表；
 * 算法 / 公钥 / keyId 不一致 40065；跨设备 + 跨用户不可读 / 不可改；
 * admin-web / miniapp 40122；admin-desktop 20000；`app.auth.deviceLogin=0` → 50301。
 * deviceId 只取 AT 会话：body 里出现 deviceId 会被白名单校验直接拒绝（40099）。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

interface IDeviceKeyMetadataData {
  keyId: string
  deviceId: string
  deviceLabel: string | null
  alg: string
  status: string
  createdAt: number
  lastUsedAt: number | null
  revokedAt: number | null
  expiresAt: number | null
}

interface IDeviceKeyRotateData {
  previousKeyId: string
  key: IDeviceKeyMetadataData
}

interface IDeviceKeyRevokeData {
  keyId: string
  status: string
  revokedNow: boolean
  revokedAt: number | null
}

interface IDeviceKeyListData {
  items: IDeviceKeyMetadataData[]
}

interface IDeviceIntentData {
  intentId: string
  challenge: string
}

/** 与桌面端 `device-key.ts` 同形的材料：base64url 原始 32 字节公钥 + sha256 前 16 字符 */
function newDeviceKeyMaterial() {
  const pair = generateKeyPairSync('ed25519')
  const jwk = pair.publicKey.export({ format: 'jwk' }) as { x?: string }
  const publicKey = jwk.x ?? ''
  const keyId = createHash('sha256')
    .update(Buffer.from(publicKey, 'base64url'))
    .digest('base64url')
    .slice(0, 16)

  return { privateKey: pair.privateKey, publicKey, keyId }
}

function signDecision(
  privateKey: KeyObject,
  input: { intentId: string; challenge: string; decision: 'approve' | 'deny'; issuedAt: number },
): string {
  const text = [
    DESKTOP_APPROVE_SIGN_CONTEXT,
    input.intentId,
    input.challenge,
    input.decision,
    String(input.issuedAt),
  ].join('\n')

  return sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64url')
}

describe('device key · 真实 HTTP + PG + Redis', () => {
  let app: NestExpressApplication
  let web: WalnutApiClient
  let desktop: WalnutApiClient
  let otherDesktop: WalnutApiClient
  let mobile: WalnutApiClient

  let fixture: WalnutRootUserFixture
  let otherFixture: WalnutRootUserFixture
  let restoreSettings: (() => Promise<void>) | null = null
  /** test 2 在 otherDesktop 上注册的合法 key，test 3 的跨设备用例复用（设备只有一个 active） */
  let otherKey: ReturnType<typeof newDeviceKeyMaterial>

  const previousAdmissionMode = process.env.AUTH_ADMISSION_MODE
  const previousSummaryKey = process.env.DESKTOP_SUMMARY_PRIVATE_KEY
  const seed8 = randomUUID().slice(0, 8)

  const keyPath = () => web.apiPath(AuthRoutes.DEVICE_KEY)
  const rotatePath = () => web.apiPath(AuthRoutes.DEVICE_KEY_ROTATE)
  const revokePath = () => web.apiPath(AuthRoutes.DEVICE_KEY_REVOKE)
  const listPath = () => web.apiPath(AuthRoutes.DEVICE_KEY_LIST)
  const intentPath = () => web.apiPath(AuthRoutes.DEVICE_INTENT)
  const attachPath = () => web.apiPath(AuthRoutes.DEVICE_INTENT_ATTACH)
  const approvePath = () => web.apiPath(AuthRoutes.DEVICE_INTENT_APPROVE)

  beforeAll(async () => {
    process.env.AUTH_ADMISSION_MODE = 'all'
    // device intent 的开关判定还要求摘要私钥可用；本套用例只用 intent 证明 key 能/不能验签。
    const summaryKeyPair = generateKeyPairSync('ed25519')
    process.env.DESKTOP_SUMMARY_PRIVATE_KEY = summaryKeyPair.privateKey
      .export({ format: 'der', type: 'pkcs8' })
      .toString('base64url')

    app = await createApiApp()
    web = await WalnutApiClient.create(app)
    desktop = await WalnutApiClient.create(app)
    otherDesktop = await WalnutApiClient.create(app)
    mobile = await WalnutApiClient.create(app)

    // 一键登录默认关闭：本套用例显式打开；关闭态在最后一组用例里单独验证。
    restoreSettings = await overrideAppSettings(app, {
      [WalnutAdminConstAppSettingKeys.APP_AUTH_DEVICE_LOGIN]: '1',
    })

    fixture = await registerRootUserFixture(app, web.pgDataSource, `dkey-${seed8}`)
    otherFixture = await registerRootUserFixture(app, web.pgDataSource, `dkey-o-${seed8}`)

    await loginAs(desktop, fixture, ClientType.ADMIN_DESKTOP)
    await loginAs(otherDesktop, otherFixture, ClientType.ADMIN_DESKTOP)
    // K7c：miniapp / mobile-app 的管理员走 OTP + MFA，不走 OPAQUE；这里用服务层造
    // 一条真实 admin×miniapp 会话（只用于断言设备密钥端点的 40122 白名单）。
    await loginAsNativeAdmin(mobile, fixture, ClientType.MINIAPP)
    // web 保持匿名：intent create 走 `anon()`（单因子签名）；登录留到 40122 用例，
    // 否则 api-client 会按已登录态算双因子签名 → 40112。
  })

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }

    if (app !== undefined) {
      await web.cleanupWalnutCacheKeys('AUTH:INTENT')

      const deviceIds = [web.deviceId, desktop.deviceId, otherDesktop.deviceId, mobile.deviceId]

      await web.pgDataSource.query(
        'DELETE FROM auth_device_key WHERE device_id = ANY($1::text[])',
        [deviceIds],
      )
      await web.pgDataSource.query(
        'DELETE FROM auth_refresh_token WHERE user_id = ANY($1::uuid[])',
        [[fixture.userId, otherFixture.userId]],
      )
      await web.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = ANY($1::uuid[])', [
        [fixture.userId, otherFixture.userId],
      ])
      await web.pgDataSource.query('DELETE FROM sys_user_device WHERE user_id = ANY($1::uuid[])', [
        [fixture.userId, otherFixture.userId],
      ])
      await web.pgDataSource.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [
        [fixture.userId, otherFixture.userId],
      ])
      await cleanupRootUserFixture(web.pgDataSource, fixture)
      await cleanupRootUserFixture(web.pgDataSource, otherFixture)

      await web.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        deviceIds,
      ])

      await app.close()
    }

    if (previousAdmissionMode === undefined) {
      delete process.env.AUTH_ADMISSION_MODE
    } else {
      process.env.AUTH_ADMISSION_MODE = previousAdmissionMode
    }

    if (previousSummaryKey === undefined) {
      delete process.env.DESKTOP_SUMMARY_PRIVATE_KEY
    } else {
      process.env.DESKTOP_SUMMARY_PRIVATE_KEY = previousSummaryKey
    }
  })

  // ── 请求助手 ────────────────────────────────────────────────────────────────

  async function loginAs(
    client: WalnutApiClient,
    userFixture: WalnutRootUserFixture,
    clientType: string,
  ): Promise<WalnutAuthTokens> {
    const tokens = await performHttpOpaqueLoginWithClient(client, app, userFixture, {
      'x-client-type': clientType,
    })
    client.setAuth(tokens)
    await client.seedMfaVerifiedCache(userFixture.userId)
    return tokens
  }

  async function loginAsNativeAdmin(
    client: WalnutApiClient,
    userFixture: WalnutRootUserFixture,
    clientType: string,
  ): Promise<WalnutAuthTokens> {
    const authSessionService = app.get(AuthSessionService)
    const userRepo = app.get(SysUserRepositoryService)
    const userShared = app.get(SysUserSharedService)
    const tokenService = app.get(AppTokenService)
    const { sessionId, authSessionKey } = await authSessionService.createAuthSession(
      userFixture.userId,
      client.deviceId,
      undefined,
      { realm: 'admin', clientType: clientType as never },
    )
    const user = await userRepo.findUserByUserId(userFixture.userId)
    if (user === null) throw new Error('[device-key] fixture user must exist')
    const payload = await userShared.getAccessTokenPayloadWhenUserExisted(
      user,
      client.deviceId,
      undefined,
      clientType as never,
    )
    const accessToken = await tokenService.generateJwtAccessToken({
      ...payload,
      sid: sessionId,
    })
    const tokens: WalnutAuthTokens = {
      userId: userFixture.userId,
      userName: userFixture.userName,
      accessToken,
      sessionKey: authSessionKey.toString('base64'),
    }
    client.setAuth(tokens)
    await client.seedMfaVerifiedCache(userFixture.userId)
    return tokens
  }

  async function register(
    client: WalnutApiClient,
    material: { keyId: string; publicKey: string; alg?: string; deviceLabel?: string | null },
    extraBody: Record<string, unknown> = {},
  ) {
    return client.root(
      'POST',
      keyPath(),
      {
        keyId: material.keyId,
        publicKey: material.publicKey,
        alg: material.alg ?? 'ed25519',
        ...(material.deviceLabel === undefined ? {} : { deviceLabel: material.deviceLabel }),
        ...extraBody,
      },
      { 'x-client-type': ClientType.ADMIN_DESKTOP },
    )
  }
  async function rotate(
    client: WalnutApiClient,
    oldKeyId: string,
    material: { keyId: string; publicKey: string; alg?: string; deviceLabel?: string | null },
  ) {
    return client.root(
      'POST',
      rotatePath(),
      {
        oldKeyId,
        keyId: material.keyId,
        publicKey: material.publicKey,
        alg: material.alg ?? 'ed25519',
        ...(material.deviceLabel === undefined ? {} : { deviceLabel: material.deviceLabel }),
      },
      { 'x-client-type': ClientType.ADMIN_DESKTOP },
    )
  }

  async function revoke(client: WalnutApiClient, keyId: string) {
    return client.root(
      'POST',
      revokePath(),
      { keyId },
      { 'x-client-type': ClientType.ADMIN_DESKTOP },
    )
  }

  async function list(client: WalnutApiClient) {
    return client.root('GET', listPath(), undefined, {
      'x-client-type': ClientType.ADMIN_DESKTOP,
    })
  }

  async function listItems(client: WalnutApiClient): Promise<IDeviceKeyMetadataData[]> {
    const res = await list(client)
    expectOk(res, 'device key list')
    return bodyOf<IDeviceKeyListData>(res).data.items
  }

  async function createIntent(): Promise<IDeviceIntentData> {
    const res = await web.anon('POST', intentPath(), { replace: true })
    expectOk(res, 'device intent create')
    const data = bodyOf<IDeviceIntentData>(res).data
    expect(data.intentId).toBeTruthy()
    expect(data.challenge).toBeTruthy()
    return data
  }

  async function attach(client: WalnutApiClient, intent: IDeviceIntentData): Promise<void> {
    const res = await client.root(
      'POST',
      attachPath(),
      { intentId: intent.intentId, challenge: intent.challenge },
      { 'x-client-type': ClientType.ADMIN_DESKTOP },
    )
    expectOk(res, 'device intent attach')
  }

  async function approveWith(
    client: WalnutApiClient,
    material: ReturnType<typeof newDeviceKeyMaterial>,
    intent: IDeviceIntentData,
  ) {
    const issuedAt = Date.now()

    return client.root(
      'POST',
      approvePath(),
      {
        intentId: intent.intentId,
        challenge: intent.challenge,
        decision: 'approve',
        keyId: material.keyId,
        signature: signDecision(material.privateKey, {
          intentId: intent.intentId,
          challenge: intent.challenge,
          decision: 'approve',
          issuedAt,
        }),
        issuedAt,
      },
      { 'x-client-type': ClientType.ADMIN_DESKTOP },
    )
  }

  /** 用指定 key 走一遍「创建 → attach → approve」；返回 approve 的响应 */
  async function approveWithKey(
    material: ReturnType<typeof newDeviceKeyMaterial>,
  ): Promise<Awaited<ReturnType<WalnutApiClient['root']>>> {
    const intent = await createIntent()
    await attach(desktop, intent)
    return approveWith(desktop, material, intent)
  }

  async function expectCode(
    response: Awaited<ReturnType<WalnutApiClient['root']>>,
    code: number,
    label: string,
  ): Promise<void> {
    const body = bodyOf(response)
    expect(body.code, `${label}: HTTP ${response.status} body=${JSON.stringify(body)}`).toBe(code)
  }

  // ── 用例 ────────────────────────────────────────────────────────────────────

  it('注册 → 列表 → active 冲突 → 轮换 → 旧 key 不能验签 → 吊销 → 幂等吊销 → 列表', async () => {
    const k1 = newDeviceKeyMaterial()

    // 设备身份只认 AT 会话：body 里塞 deviceId 会被全局白名单校验直接拒绝（40000）。
    await expectCode(
      await register(desktop, k1, { deviceId: otherDesktop.deviceId }),
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
      'register with body deviceId',
    )

    const registered = await register(desktop, { ...k1, deviceLabel: 'Off\u0000ice\nPC' })
    expectOk(registered, 'register k1')
    const k1Meta = bodyOf<IDeviceKeyMetadataData>(registered).data
    expect(k1Meta.keyId).toBe(k1.keyId)
    expect(k1Meta.deviceId).toBe(desktop.deviceId)
    expect(k1Meta.status).toBe('active')
    expect(k1Meta.alg).toBe('ed25519')
    // 控制字符被剥掉（DB CHECK 同口径）
    expect(k1Meta.deviceLabel).toBe('OfficePC')
    expect(k1Meta.createdAt).toBeGreaterThan(0)

    const afterRegister = await listItems(desktop)
    expect(afterRegister.map((item) => item.keyId)).toEqual([k1.keyId])
    expect(afterRegister[0]?.status).toBe('active')

    // 同设备已有 active → 40066（即使 keyId 不同）
    await expectCode(
      await register(desktop, newDeviceKeyMaterial()),
      WalnutAdminConstAppResponseCode.DEVICE_KEY_CONFLICT,
      'same-device active conflict',
    )

    // 注册的 key 真的能批准 intent
    expectOk(await approveWithKey(k1), 'approve with registered k1')

    // 轮换：旧 active → rotated，新 active
    const k2 = newDeviceKeyMaterial()
    const rotated = await rotate(desktop, k1.keyId, {
      ...k2,
      deviceLabel: 'Rotated PC',
    })
    expectOk(rotated, 'rotate k1 -> k2')
    const rotatedData = bodyOf<IDeviceKeyRotateData>(rotated).data
    expect(rotatedData.previousKeyId).toBe(k1.keyId)
    expect(rotatedData.key.keyId).toBe(k2.keyId)
    expect(rotatedData.key.status).toBe('active')
    expect(rotatedData.key.deviceId).toBe(desktop.deviceId)

    const afterRotate = await listItems(desktop)
    expect(afterRotate.map((item) => [item.keyId, item.status])).toEqual([
      [k2.keyId, 'active'],
      [k1.keyId, 'rotated'],
    ])

    // 旧 key 已不是 active：再拿它当轮换起点是状态冲突 40066
    await expectCode(
      await rotate(desktop, k1.keyId, newDeviceKeyMaterial()),
      WalnutAdminConstAppResponseCode.DEVICE_KEY_CONFLICT,
      'rotate from rotated old key',
    )

    // 旧 key 不再是 active：approve 直接 40065（不给验签机会）
    await expectCode(
      await approveWithKey(k1),
      WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
      'approve with rotated k1',
    )

    // 新 key 可以验签
    expectOk(await approveWithKey(k2), 'approve with rotated-in k2')

    // 吊销：active → revoked
    const revoked = await revoke(desktop, k2.keyId)
    expectOk(revoked, 'revoke k2')
    const revokedData = bodyOf<IDeviceKeyRevokeData>(revoked).data
    expect(revokedData).toMatchObject({
      keyId: k2.keyId,
      status: 'revoked',
      revokedNow: true,
    })
    expect(typeof revokedData.revokedAt).toBe('number')

    // 幂等吊销：20000、revokedNow=false、revokedAt 不刷新
    const revokedAgain = await revoke(desktop, k2.keyId)
    expectOk(revokedAgain, 'revoke k2 again')
    const revokedAgainData = bodyOf<IDeviceKeyRevokeData>(revokedAgain).data
    expect(revokedAgainData.status).toBe('revoked')
    expect(revokedAgainData.revokedNow).toBe(false)
    expect(revokedAgainData.revokedAt).toBe(revokedData.revokedAt)

    // 吊销后不能验签
    await expectCode(
      await approveWithKey(k2),
      WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
      'approve with revoked k2',
    )

    const afterRevoke = await listItems(desktop)
    expect(afterRevoke.map((item) => [item.keyId, item.status])).toEqual([
      [k2.keyId, 'revoked'],
      [k1.keyId, 'rotated'],
    ])
    expect(afterRevoke.some((item) => item.status === 'active')).toBe(false)

    // 吊销不可复活：同设备可以用**新** key 重新注册，但 revoked 行保持 revoked
    const k3 = newDeviceKeyMaterial()
    expectOk(await register(desktop, k3), 'register k3 after revoke')
    const afterK3 = await listItems(desktop)
    expect(afterK3.find((item) => item.keyId === k2.keyId)?.status).toBe('revoked')
    expect(afterK3.find((item) => item.keyId === k3.keyId)?.status).toBe('active')
  })

  it('算法 / 公钥 / keyId 非法 → 40065；合法材料注册成功', async () => {
    const baseline = newDeviceKeyMaterial()
    otherKey = baseline

    await expectCode(
      await register(otherDesktop, { ...baseline, alg: 'rsa' }),
      WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
      'unsupported alg',
    )

    await expectCode(
      await register(otherDesktop, { keyId: baseline.keyId, publicKey: 'not-base64url!' }),
      WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
      'malformed public key',
    )

    // 31 字节公钥（长度不对）
    const shortPublicKey = Buffer.alloc(31, 7).toString('base64url')
    await expectCode(
      await register(otherDesktop, {
        keyId: baseline.keyId,
        publicKey: shortPublicKey,
      }),
      WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
      'public key wrong length',
    )

    // keyId 与公钥摘要不一致
    const mismatch = newDeviceKeyMaterial()
    await expectCode(
      await register(otherDesktop, {
        keyId: mismatch.keyId,
        publicKey: baseline.publicKey,
      }),
      WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
      'keyId / publicKey mismatch',
    )

    // 合法材料（错误尝试不落行，仍能注册）
    expectOk(
      await register(otherDesktop, { ...baseline, deviceLabel: 'Validator' }),
      'register valid material',
    )
  })

  it('跨设备 / 跨用户不可操作：读不到也改不了别人的 key', async () => {
    const otherKeys = await listItems(otherDesktop)
    expect(otherKeys.map((item) => item.deviceId)).toEqual([otherDesktop.deviceId])
    expect(otherKeys.map((item) => item.keyId)).toEqual([otherKey.keyId])

    const desktopKeys = await listItems(desktop)
    expect(desktopKeys.every((item) => item.deviceId === desktop.deviceId)).toBe(true)
    expect(desktopKeys.some((item) => item.keyId === otherKey.keyId)).toBe(false)

    // 跨设备（同时也是跨用户）吊销 / 轮换 → 40065，且对方行保持不变
    await expectCode(
      await revoke(desktop, otherKey.keyId),
      WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
      'cross-device revoke',
    )

    await expectCode(
      await rotate(desktop, otherKey.keyId, newDeviceKeyMaterial()),
      WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
      'cross-device rotate',
    )

    const otherAfter = await listItems(otherDesktop)
    expect(otherAfter).toHaveLength(1)
    expect(otherAfter[0]).toMatchObject({ keyId: otherKey.keyId, status: 'active' })
  })

  it('admin-web / miniapp 调用设备密钥端点 → 40122；admin-desktop → 20000', async () => {
    // web 此前保持匿名（intent create 需要单因子签名），这里再登录成 admin-web。
    await loginAs(web, fixture, ClientType.ADMIN_WEB)

    await expectCode(
      await list(web),
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      'admin-web list',
    )

    await expectCode(
      await register(web, newDeviceKeyMaterial()),
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      'admin-web register',
    )

    await expectCode(
      await list(mobile),
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      'miniapp list',
    )

    expectOk(await list(desktop), 'admin-desktop list')
  })

  it('app.auth.deviceLogin=0：四个端点都 50301，重开恢复', async () => {
    const kOff = newDeviceKeyMaterial()
    const offRestore = await overrideAppSettings(app, {
      [WalnutAdminConstAppSettingKeys.APP_AUTH_DEVICE_LOGIN]: '0',
    })

    try {
      await expectCode(await list(desktop), 50301, 'list while disabled')
      await expectCode(await register(desktop, kOff), 50301, 'register while disabled')
      await expectCode(
        await rotate(desktop, 'missing-key-id-0000', kOff),
        50301,
        'rotate while disabled',
      )
      await expectCode(await revoke(desktop, 'missing-key-id-0000'), 50301, 'revoke while disabled')
    } finally {
      await offRestore()
    }

    // 重开后功能恢复（桌面端此时仍有 active key）
    expectOk(await list(desktop), 'list after re-enable')
  })
})
