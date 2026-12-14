import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ServerE2eHttpResponse } from './helpers/client'
import type { ServerE2eNativeClientType, ServerE2eNativeSession } from './helpers/native-client'
import { Buffer } from 'node:buffer'
import { AuthRoutes, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'
import { nativeCodeOf, ServerE2eNativeClient } from './helpers/native-client'
import {
  assertServerE2eExpectedMode,
  assertServerE2eSuiteFlag,
  SERVER_E2E_ADMIN_NATIVE_OTP_ENV,
} from './helpers/sentinels'
import { createHarnessPgClient, createHarnessRedisClient } from './helpers/setup'

/**
 * K7c · miniapp / mobile-app 的 **admin 账号**真实全链（子进程 + HTTP + PG/Redis）。
 *
 * 覆盖管理员 OTP→MFA 会话、app 账号仍 app realm、QR 权限只随账号 realm、body RT 刷新。
 * OTP 需要预热 settings：只在专用 run 打开（`SERVER_E2E_ADMIN_NATIVE_OTP=1`）。
 */

const identity = serverE2eIdentity()
const RUN_OTP = process.env[SERVER_E2E_ADMIN_NATIVE_OTP_ENV] === '1'

// 专用 run sentinel：EXPECT_MODE=all 时实际模式不匹配 → 抛错；EXPECT_SUITE=admin-native
// 时 OTP 开关必须为 1（缺开关直接 fail，而不是让 it.skipIf 静默跳过）。
assertServerE2eExpectedMode({ specMode: 'all', actualMode: identity.authAdmissionMode })
assertServerE2eSuiteFlag({
  suite: 'admin-native',
  flagName: SERVER_E2E_ADMIN_NATIVE_OTP_ENV,
  enabled: RUN_OTP,
  hint: 'OTP 用例依赖专用 run 预热的 settings（进程内 memo），共享 run 不跑',
})

const SETTING_CACHE_KEY = 'APP:SETTING'
const EMAIL_SETTING_KEY = 'app.auth.email'
const QRCODE_SETTING_KEY = 'app.auth.qrcode'

interface AtPayload {
  ct?: string
  realm?: string
  sid?: string
  userId?: string
  mfaSetup?: boolean
  mfaVerified?: boolean
}

interface OtpSessionData {
  accessToken?: string
  refreshToken?: string
  sessionKey?: string
  clientType?: string
}

interface QrTicketData {
  ticket: string | null
  matchCode?: string
}

interface QrScanData {
  state?: string
  matchCode?: string
  account?: { userNameMasked?: string }
  accessToken?: string
  refreshToken?: string
  sessionKey?: string
  token?: string
}

interface Envelope<T = unknown> {
  code: number
  data: T
  msg?: string
}

function decodeAt(accessToken: string): AtPayload {
  return JSON.parse(
    Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
  ) as AtPayload
}

function cacheKey(logicalKey: string): string {
  return `${identity.cachePrefix}_${logicalKey}`
}

function emailSettingValue(): string {
  return JSON.stringify({
    authEnable: 1,
    sendEnable: 1,
    verifyFigure: 6,
    verifyTtl: 300,
    sendLimit: 50,
    sendTtl: 600,
    newUserSignup: 1,
    dailyLimit: 0,
  })
}

function primeSettingsPayload(): string {
  return JSON.stringify({
    v: {
      [EMAIL_SETTING_KEY]: emailSettingValue(),
      [QRCODE_SETTING_KEY]: '1',
    },
    ttl: 0,
    start: Date.now(),
    t: 'built-in',
  })
}

let forwardedCounter = 0
function nextForwardedFor(): string {
  forwardedCounter += 1
  return `127.0.4.${forwardedCounter}`
}

const APP_CARRIERS: readonly ServerE2eNativeClientType[] = ['miniapp', 'mobile-app']

describe('server-e2e · K7c 原生载体 admin 账号（OTP + MFA / QR）', () => {
  let pg: Client
  let redis: RedisClientType
  let settingsPrimed = false
  const createdUserIds = new Set<string>()

  /** 创建一台原生设备（独立 realIp / deviceId） */
  async function createNative(
    clientType: ServerE2eNativeClientType,
  ): Promise<ServerE2eNativeClient> {
    return ServerE2eNativeClient.create(identity.baseUrl, {
      apiPrefix: identity.apiPrefix,
      apiVersion: identity.apiVersion,
      clientType,
      forwardedFor: nextForwardedFor(),
    })
  }

  async function createWeb(): Promise<ServerE2eApiClient> {
    return ServerE2eApiClient.create(identity.baseUrl, {
      apiPrefix: identity.apiPrefix,
      apiVersion: identity.apiVersion,
      opaqueServerIdentifier: identity.opaqueServerIdentifier,
      forwardedFor: nextForwardedFor(),
    })
  }

  /** 真实 OTP：send → Redis 读码 → verify（自动注册 app 账号，再由调用方提升 realm） */
  async function otpLogin(
    client: ServerE2eNativeClient,
    identifier: string,
  ): Promise<{ session: ServerE2eNativeSession; payload: AtPayload }> {
    const send = await client.anon('POST', '/auth/otp/send', {
      type: 'email',
      identifier,
    })
    expect(nativeCodeOf(send), 'otp send').toBe(WalnutAdminConstAppResponseCode.SUCCESS)

    const raw = await redis.get(cacheKey(`AUTH:VERIFY_CODE:visitor:login:${identifier}`))
    if (raw === null) {
      const keys = await redis.keys(cacheKey('AUTH:VERIFY_CODE:*'))
      throw new Error(`[k7c-e2e] Redis 里没有 OTP 验证码；现有键：${keys.join(', ')}`)
    }
    const verifyCode = String((JSON.parse(raw) as { v: number }).v)

    const verify = await client.anon('POST', '/auth/otp/verify', {
      type: 'email',
      identifier,
      verifyCode,
    })
    const body = verify.body as Envelope<OtpSessionData>
    expect(body.code, `otp verify: ${String(body.msg ?? '')}`).toBe(
      WalnutAdminConstAppResponseCode.SUCCESS,
    )
    if (
      typeof body.data.accessToken !== 'string' ||
      typeof body.data.refreshToken !== 'string' ||
      typeof body.data.sessionKey !== 'string'
    ) {
      throw new TypeError('[k7c-e2e] OTP verify 响应缺少 AT/RT/sessionKey')
    }

    const session = {
      accessToken: body.data.accessToken,
      refreshToken: body.data.refreshToken,
      sessionKey: body.data.sessionKey,
    }
    client.setSession(session)
    const payload = decodeAt(session.accessToken)
    if (typeof payload.userId === 'string') {
      createdUserIds.add(payload.userId)
    }
    return { session, payload }
  }

  /** 写产品同源的 MFA verified 缓存（让 signKey 签发 / 业务端点通过真实 guard） */
  async function markSessionMfaVerified(client: ServerE2eNativeClient): Promise<void> {
    const session = client.currentSession
    if (session === null) throw new Error('[k7c-e2e] markSessionMfaVerified 需要先登录')
    const payload = decodeAt(session.accessToken)
    if (payload.userId === undefined || payload.sid === undefined) {
      throw new Error('[k7c-e2e] AT 缺少 userId / sid')
    }

    await redis.set(
      cacheKey(`AUTH:MFA:VERIFIED:${payload.userId}:${client.serverDeviceId}:${payload.sid}`),
      JSON.stringify({ v: true, ttl: 600, start: Date.now(), t: 'auth' }),
      { EX: 600 },
    )
  }

  /** 写产品同源的 MFA ticket（TOTP 验证成功后由因子端点写入；这里只绕开种子 secret） */
  async function writeMfaTicket(client: ServerE2eNativeClient): Promise<void> {
    const session = client.currentSession
    if (session === null) throw new Error('[k7c-e2e] writeMfaTicket 需要先登录')
    const payload = decodeAt(session.accessToken)
    if (payload.userId === undefined || payload.sid === undefined) {
      throw new Error('[k7c-e2e] AT 缺少 userId / sid')
    }

    await redis.set(
      cacheKey(`AUTH:MFA:TICKET:${payload.userId}:${client.serverDeviceId}:${payload.sid}`),
      JSON.stringify({ v: true, ttl: 120, start: Date.now(), t: 'auth' }),
      { EX: 120 },
    )
  }

  async function createQrTicket(web: ServerE2eApiClient): Promise<QrTicketData> {
    const response = await web.anon('POST', AuthRoutes.QR_TICKET, { replace: true })
    const body = response.body as Envelope<QrTicketData>
    expect(body.code, 'qr ticket').toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    if (typeof body.data.ticket !== 'string' || body.data.ticket === '') {
      throw new Error('[k7c-e2e] QR ticket 缺失')
    }
    return body.data
  }

  function expectNoSessionMaterial(data: unknown, label: string): void {
    const record = (data ?? {}) as Record<string, unknown>
    for (const key of ['accessToken', 'refreshToken', 'sessionKey', 'token']) {
      expect(record[key] ?? null, `${label} 不得返回 ${key}`).toBeNull()
    }
  }

  function codeOf(response: ServerE2eHttpResponse): number {
    const body = response.body as Envelope | null
    return typeof body?.code === 'number' ? body.code : response.status
  }

  let adminIdentifier = ''
  let appIdentifier = ''
  let adminUserId = ''
  let mfaRowName = ''

  beforeAll(async () => {
    pg = await createHarnessPgClient()
    redis = await createHarnessRedisClient()

    // 专用 run：预热 settings 缓存（email OTP + QR 开关）。进程内 memo 只在本 run 生效。
    await redis.set(cacheKey(SETTING_CACHE_KEY), primeSettingsPayload())
    settingsPrimed = true

    adminIdentifier = `k7c-admin-${identity.runId.slice(-8)}@example.com`
    appIdentifier = `k7c-app-${identity.runId.slice(-8)}@example.com`

    // 1. 用 miniapp OTP 自动注册一个 app 账号（新账号注册域 = app）
    const bootstrap = await createNative('miniapp')
    const first = await otpLogin(bootstrap, adminIdentifier)
    expect(first.payload.realm).toBe('app')
    adminUserId = first.payload.userId ?? ''
    if (adminUserId === '') throw new Error('[k7c-e2e] 自动注册账号缺 userId')

    // 2. 提升为 admin 账号并置 mfa_setup=true（等价于既有的管理员账号 + 已绑定 TOTP）
    await pg.query(
      `UPDATE sys_user SET realm = 'admin', mfa_setup = true, updated_at = now() WHERE id = $1`,
      [adminUserId],
    )

    // 3. 绑一条已启用 TOTP 因子：MFA verify 的就绪判据是「类型集合达标」，
    //    真实 TOTP secret 不是本 spec 的取证对象（ticket 由产品同源缓存写入）。
    mfaRowName = `k7c-e2e-${identity.runId}`
    await pg.query(
      `INSERT INTO sys_user_mfa (user_id, type, device_id, name, totp_secret_ciphertext, status)
       VALUES ($1, 'totp', $2, $3, 'k7c-e2e-not-a-secret', true)`,
      [adminUserId, bootstrap.serverDeviceId, mfaRowName],
    )
  })

  afterAll(async () => {
    if (mfaRowName !== '') {
      await pg.query('DELETE FROM sys_user_mfa WHERE name = $1', [mfaRowName])
    }
    if (createdUserIds.size > 0) {
      await pg.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [[...createdUserIds]])
    }
    if (settingsPrimed) {
      await redis.del(cacheKey(SETTING_CACHE_KEY))
    }
    await pg.end().catch(() => undefined)
    await redis.quit().catch(() => undefined)
  })

  describe('管理员 OTP 第一因子 + MFA 第二因子', () => {
    it.each(APP_CARRIERS)(
      '%s：OTP → admin realm；未完成 MFA 进不了业务端点；MFA verify 后签发 mfaVerified 会话',
      async (clientType) => {
        const client = await createNative(clientType)
        const { session, payload } = await otpLogin(client, adminIdentifier)

        expect(payload.realm).toBe('admin')
        expect(payload.ct).toBe(clientType)
        expect(payload.mfaSetup).toBe(true)
        expect(typeof payload.sid).toBe('string')

        // 业务端点：MFA guard 先于 Sign → 未验证 40115（不是 20000，也不是 40112）
        const blocked = await client.authed('GET', '/auth/permissions')
        expect(nativeCodeOf(blocked)).toBe(40115)

        // 产品同源 verified 缓存 → signKey 可签发（真实 guard 读取）
        await markSessionMfaVerified(client)
        const issued = await client.issueSignKey()
        expect(issued.signKey).toMatch(/^[0-9a-f]{64}$/)
        expect(issued.signKeyId).toMatch(/^[0-9a-f]{32}$/)

        // 第二因子证明：ticket 一次性消费 → 轮换 AT/RT，AT.mfaVerified=true
        await writeMfaTicket(client)
        const verified = await client.signed('POST', '/auth/mfa/verify', {
          trusted: true,
          refreshToken: session.refreshToken,
        })
        const verifiedBody = verified.body as Envelope<OtpSessionData>
        expect(verifiedBody.code, 'mfa verify').toBe(WalnutAdminConstAppResponseCode.SUCCESS)
        expect(verifiedBody.data.clientType).toBe(clientType)
        expect(typeof verifiedBody.data.refreshToken).toBe('string')
        expect(verifiedBody.data.refreshToken).not.toBe(session.refreshToken)

        const nextToken = verifiedBody.data.accessToken ?? ''
        const nextPayload = decodeAt(nextToken)
        expect(nextPayload.realm).toBe('admin')
        expect(nextPayload.ct).toBe(clientType)
        expect(nextPayload.mfaVerified).toBe(true)

        client.setSession({
          accessToken: nextToken,
          sessionKey: session.sessionKey,
          refreshToken: verifiedBody.data.refreshToken ?? '',
        })

        const allowed = await client.signed('GET', '/auth/permissions')
        expect(nativeCodeOf(allowed)).toBe(WalnutAdminConstAppResponseCode.SUCCESS)

        // body RT 刷新仍保持 admin / ct
        const rotated = await client.refresh()
        const rotatedPayload = decodeAt(rotated.accessToken)
        expect(rotatedPayload.realm).toBe('admin')
        expect(rotatedPayload.ct).toBe(clientType)
      },
    )
  })

  describe('app 账号：仍 app realm / 不要求 MFA', () => {
    it.each(APP_CARRIERS)('%s：OTP → app realm；签名访问零 MFA', async (clientType) => {
      const client = await createNative(clientType)
      const { payload } = await otpLogin(client, appIdentifier)

      expect(payload.realm).toBe('app')
      expect(payload.ct).toBe(clientType)
      expect(payload.mfaSetup).toBe(false)

      await client.issueSignKey()
      const allowed = await client.signed('GET', '/auth/permissions')
      // app 账号访问 admin 端点：RealmGuard 40122（不是 MFA 40114/40115）
      expect(nativeCodeOf(allowed)).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    })
  })

  describe('qr scan / confirm：权限只随账号 realm', () => {
    let web: ServerE2eApiClient
    let adminNative: Record<ServerE2eNativeClientType, ServerE2eNativeClient>
    let appNative: Record<ServerE2eNativeClientType, ServerE2eNativeClient>

    beforeAll(async () => {
      web = await createWeb()
      adminNative = {
        miniapp: await createNative('miniapp'),
        'mobile-app': await createNative('mobile-app'),
      }
      appNative = {
        miniapp: await createNative('miniapp'),
        'mobile-app': await createNative('mobile-app'),
      }

      for (const clientType of APP_CARRIERS) {
        // admin：OTP → verified 缓存 → signKey（与上一组同一账号，换设备）
        await otpLogin(adminNative[clientType], adminIdentifier)
        await markSessionMfaVerified(adminNative[clientType])
        await adminNative[clientType].issueSignKey()

        // app：OTP → signKey
        await otpLogin(appNative[clientType], appIdentifier)
        await appNative[clientType].issueSignKey()
      }
    })

    it.each(APP_CARRIERS)(
      '%s：admin 会话 scan → confirm 成功（票内不泄露 token）',
      async (clientType) => {
        const ticket = await createQrTicket(web)
        const client = adminNative[clientType]

        const scan = await client.signed('POST', AuthRoutes.QR_SCAN, { ticket: ticket.ticket })
        const scanBody = scan.body as Envelope<QrScanData>
        expect(scanBody.code, 'qr scan').toBe(WalnutAdminConstAppResponseCode.SUCCESS)
        expect(scanBody.data.state).toBe('ATTACHED')
        expect(scanBody.data.matchCode).toBe(ticket.matchCode)
        expectNoSessionMaterial(scanBody.data, 'qr scan')

        const confirm = await client.signed('POST', AuthRoutes.QR_CONFIRM, {
          ticket: ticket.ticket,
          decision: 'approve',
        })
        const confirmBody = confirm.body as Envelope<{ state?: string }>
        expect(confirmBody.code, 'qr confirm').toBe(WalnutAdminConstAppResponseCode.SUCCESS)
        expect(confirmBody.data.state).toBe('APPROVED')
        expectNoSessionMaterial(confirmBody.data, 'qr confirm')
      },
    )

    it.each(APP_CARRIERS)(
      '%s：app 会话 scan / confirm → 40122（票保持 PENDING）',
      async (clientType) => {
        const scanTicket = await createQrTicket(web)
        const client = appNative[clientType]

        const scan = await client.signed('POST', AuthRoutes.QR_SCAN, { ticket: scanTicket.ticket })
        expect(codeOf(scan)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)

        const confirmTicket = await createQrTicket(web)
        const confirm = await client.signed('POST', AuthRoutes.QR_CONFIRM, {
          ticket: confirmTicket.ticket,
          decision: 'approve',
        })
        expect(codeOf(confirm)).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
        )
      },
    )
  })

  it('signout：原生 body RT 撤销后重放 40102（无 cookie / CAP）', async () => {
    const client = await createNative('miniapp')
    const { session } = await otpLogin(client, appIdentifier)

    const signout = await client.anon('POST', '/auth/signout', {
      refreshToken: session.refreshToken,
    })
    expect(nativeCodeOf(signout)).toBe(WalnutAdminConstAppResponseCode.SUCCESS)

    const revoked = await pg.query<{ revoked: boolean }>(
      'SELECT revoked FROM auth_refresh_token WHERE jti = $1',
      [session.refreshToken],
    )
    expect(revoked.rows[0]?.revoked).toBe(true)

    const replay = await client.anon('POST', '/auth/signout', {
      refreshToken: session.refreshToken,
    })
    expect(nativeCodeOf(replay)).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    )
  })
})
