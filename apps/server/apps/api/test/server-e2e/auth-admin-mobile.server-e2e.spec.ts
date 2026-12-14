import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import { Buffer } from 'node:buffer'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'
import { nativeCodeOf, ServerE2eNativeClient } from './helpers/native-client'
import {
  assertServerE2eExpectedMode,
  assertServerE2eSuiteFlag,
  SERVER_E2E_ADMIN_MOBILE_OTP_ENV,
} from './helpers/sentinels'
import { createHarnessPgClient, createHarnessRedisClient } from './helpers/setup'

/**
 * M0b · admin-mobile 原生登录取证（真实子进程 + HTTP + PG/Redis）。
 * 无 cookie jar：只带 `x-client-type` + `x-device-id`；入口不送 CAP / 不签名，
 * 登录后只走 body RT + per-session signKey。覆盖 OPAQUE / OTP / MFA / refresh、
 * CAP override 条件、admin-web·desktop 零回归；OTP 只在专用 run 打开。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.2
 */

const identity = serverE2eIdentity()
/** OTP 通道需要临时预热 settings 缓存：只在专用 run 打开 */
const RUN_OTP = process.env[SERVER_E2E_ADMIN_MOBILE_OTP_ENV] === '1'

// 专用 run sentinel：EXPECT_MODE=all 时实际模式不匹配 → 抛错；EXPECT_SUITE=admin-mobile
// 时 OTP 开关必须为 1（缺开关直接 fail，而不是让 it.skipIf 静默跳过）。
assertServerE2eExpectedMode({ specMode: 'all', actualMode: identity.authAdmissionMode })
assertServerE2eSuiteFlag({
  suite: 'admin-mobile',
  flagName: SERVER_E2E_ADMIN_MOBILE_OTP_ENV,
  enabled: RUN_OTP,
  hint: 'OTP 用例依赖专用 run 预热的 settings（进程内 memo），共享 run 不跑',
})

const EMAIL_SETTING_KEY = 'app.auth.email'

interface AtPayload {
  ct?: string
  realm?: string
  sid?: string
  userId?: string
  mfaVerified?: boolean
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

let forwardedCounter = 0
function nextForwardedFor(): string {
  forwardedCounter += 1
  return `127.0.3.${forwardedCounter}`
}

async function createNative(): Promise<ServerE2eNativeClient> {
  return ServerE2eNativeClient.create(identity.baseUrl, {
    apiPrefix: identity.apiPrefix,
    apiVersion: identity.apiVersion,
    opaqueServerIdentifier: identity.opaqueServerIdentifier,
    forwardedFor: nextForwardedFor(),
  })
}

async function createCookieClient(): Promise<ServerE2eApiClient> {
  return ServerE2eApiClient.create(identity.baseUrl, {
    apiPrefix: identity.apiPrefix,
    apiVersion: identity.apiVersion,
    opaqueServerIdentifier: identity.opaqueServerIdentifier,
    forwardedFor: nextForwardedFor(),
  })
}

const OPAQUE_PROBE_BODY = { userName: 'se2e-m0b-probe', start: 'se2e-not-a-real-start' } as const

describe('server-e2e · admin-mobile 原生登录（无 cookie / CAP / pre-auth sign）', () => {
  let pg: Client
  let redis: RedisClientType
  let native: ServerE2eNativeClient
  let mfaNative: ServerE2eNativeClient | null = null
  let mfaRowName = ''
  let adminMfaSetupSnapshot: boolean | null = null
  let otpUserId: string | null = null
  let settingsPrimed = false

  beforeAll(async () => {
    pg = await createHarnessPgClient()
    redis = await createHarnessRedisClient()
    native = await createNative()

    // K7b admin floor：admin-mobile 默认 require_mfa=true。seed admin 初始 mfa_setup=false，
    // AT 会把该快照固化；受保护端点 / signKey 会先被 MFA guard 40114 拦下。这里在**登录前**
    // 打开 mfa_setup，并记录快照供 afterAll 恢复（不改产品策略，只改夹具基线）。
    const snapshot = await pg.query<{ mfa_setup: boolean }>(
      'SELECT mfa_setup FROM sys_user WHERE user_name = $1',
      [identity.adminUserName],
    )
    adminMfaSetupSnapshot = snapshot.rows[0]?.mfa_setup ?? false
    await pg.query(
      'UPDATE sys_user SET mfa_setup = true, updated_at = now() WHERE user_name = $1',
      [identity.adminUserName],
    )
  })

  /**
   * 写产品同源的 MFA verified 缓存（`AUTH:MFA:VERIFIED:<userId>:<deviceId>:<sid>`），
   * 让**已登录 AT** 的第二因子腿通过真实 guard 读取；不 mock guard、不改 AT 签发逻辑。
   * 用于 seed admin 的 mfa_setup=true 但本次登录尚未完成 MFA 的夹具会话。
   */
  async function markSessionMfaVerified(client: ServerE2eNativeClient): Promise<void> {
    const session = client.currentSession
    if (session === null) {
      throw new Error('[m0b-e2e] markSessionMfaVerified 需要先登录')
    }

    const payload = decodeAt(session.accessToken)
    if (payload.userId === undefined || payload.sid === undefined) {
      throw new Error('[m0b-e2e] AT 缺少 userId / sid，无法写 MFA verified 缓存')
    }

    await redis.set(
      cacheKey(`AUTH:MFA:VERIFIED:${payload.userId}:${client.serverDeviceId}:${payload.sid}`),
      JSON.stringify({ v: true, ttl: 600, start: Date.now(), t: 'auth' }),
      { EX: 600 },
    )
  }

  afterAll(async () => {
    // 恢复 seed admin 的 MFA 基线（不把 fixture 泄漏给后续 spec）
    if (adminMfaSetupSnapshot !== null) {
      await pg.query(
        'UPDATE sys_user SET mfa_setup = $2, updated_at = now() WHERE user_name = $1',
        [identity.adminUserName, adminMfaSetupSnapshot],
      )
    }
    if (mfaRowName !== '') {
      await pg.query('DELETE FROM sys_user_mfa WHERE name = $1', [mfaRowName])
    }
    if (otpUserId !== null) {
      await pg.query('DELETE FROM sys_user WHERE id = $1', [otpUserId])
    }
    if (settingsPrimed) {
      await redis.del(cacheKey('APP:SETTING'))
    }
    await pg.end().catch(() => undefined)
    await redis.quit().catch(() => undefined)
  })

  it('opaque 登录：AT / body RT / sessionKey，CT=admin-mobile（无 cookie / CAP / 签名）', async () => {
    const session = await native.loginWithOpaque(identity.adminUserName, identity.adminPassword)

    expect(session.accessToken.split('.')).toHaveLength(3)
    expect(session.sessionKey.length).toBeGreaterThan(16)
    expect(session.refreshToken.length).toBeGreaterThan(16)

    const payload = decodeAt(session.accessToken)
    expect(payload.ct).toBe('admin-mobile')
    expect(payload.realm).toBe('admin')
    expect(typeof payload.sid).toBe('string')
    expect(payload.sid).not.toBe('')
  })

  it('登录后 Sign：无 signKey 40112；签发后受保护端点 20000', async () => {
    // AT 的 mfaSetup 已在登录前置 true；本次登录未走第二因子，补产品同源的 verified 缓存，
    // 让请求落到 Sign guard（40112），而不是被 MFA guard 先拦成 40114。
    await markSessionMfaVerified(native)

    const blocked = await native.authed('GET', '/auth/permissions')
    expect(nativeCodeOf(blocked)).toBe(40112)

    const issued = await native.issueSignKey()
    expect(issued.signKey).toMatch(/^[0-9a-f]{64}$/)
    expect(issued.signKeyId).toMatch(/^[0-9a-f]{32}$/)

    const allowed = await native.signed('GET', '/auth/permissions')
    expect(nativeCodeOf(allowed)).toBe(20000)
  })

  it('refresh：body RT + x-client-type admin-mobile → 20000 且 body 回新 RT', async () => {
    const before = native.currentSession
    expect(before).not.toBeNull()

    const rotated = await native.refresh()

    expect(rotated.refreshToken).not.toBe(before?.refreshToken)
    expect(decodeAt(rotated.accessToken).ct).toBe('admin-mobile')
  })

  it('signout：无 cookie / CAP + body RT → 20000 且 RT 行 revoked（重放 40102）', async () => {
    const session = native.currentSession
    expect(session).not.toBeNull()
    const refreshToken = session?.refreshToken ?? ''

    const signout = await native.anon('POST', '/auth/signout', { refreshToken })
    expect(nativeCodeOf(signout)).toBe(20000)

    const revoked = await pg.query<{ revoked: boolean }>(
      'SELECT revoked FROM auth_refresh_token WHERE jti = $1',
      [refreshToken],
    )
    expect(revoked.rows[0]?.revoked).toBe(true)

    const replay = await native.anon('POST', '/auth/signout', { refreshToken })
    expect(nativeCodeOf(replay)).toBe(40102)
  })

  it('cap override：admin-mobile 登录入口设备已验证 + 策略 ok → 不返回 40116/40117', async () => {
    const probe = await createNative()
    const response = await probe.anon('POST', '/auth/opaque/user/login/start', OPAQUE_PROBE_BODY)
    const code = nativeCodeOf(response)

    expect([40116, 40117, 40122, 40099]).not.toContain(code)
  })

  it('cap 零回归：admin-web / admin-desktop 登录入口无 CAP token → 40116/40117', async () => {
    const cookieClient = await createCookieClient()

    for (const clientType of ['admin-web', 'admin-desktop']) {
      const response = await cookieClient.request({
        method: 'POST',
        path: '/auth/opaque/user/login/start',
        body: OPAQUE_PROBE_BODY,
        headers: {
          'x-client-type': clientType,
          'x-device-id': cookieClient.serverDeviceId,
        },
        sign: false,
        sendCookies: false,
        captureCookies: false,
      })
      expect([40116, 40117]).toContain(nativeCodeOf(response))
    }
  })

  it('cap override 只收 admin-mobile：mobile-app 声明仍被入口 40122 拒绝', async () => {
    const probe = await createNative()
    const response = await probe.anon('POST', '/auth/opaque/user/login/start', OPAQUE_PROBE_BODY, {
      'x-client-type': 'mobile-app',
    })

    expect(nativeCodeOf(response)).toBe(40122)
  })

  it('admin-web / admin-desktop OPAQUE 登录仍成功（档位与浏览器通道零回归）', async () => {
    const webClient = await createCookieClient()
    const web = await webClient.attemptOpaqueLogin({
      userName: identity.adminUserName,
      password: identity.adminPassword,
    })
    expect(web.code).toBe(20000)
    expect(web.tokens).not.toBeNull()
    expect(decodeAt(web.tokens?.accessToken ?? '').ct).toBe('admin-web')

    const desktopClient = await createCookieClient()
    const desktop = await desktopClient.attemptOpaqueLogin({
      userName: identity.adminUserName,
      password: identity.adminPassword,
      clientTypeHeader: 'admin-desktop',
    })
    expect(desktop.code).toBe(20000)
    expect(decodeAt(desktop.tokens?.accessToken ?? '').ct).toBe('admin-desktop')
  })

  it('mfa：/auth/mfa/verify 的 body RT 通道 + TOTP/WebAuthn 允许集（真实 PG/Redis）', async () => {
    mfaNative = await createNative()
    const session = await mfaNative.loginWithOpaque(identity.adminUserName, identity.adminPassword)
    const payload = decodeAt(session.accessToken)

    if (payload.userId === undefined || payload.sid === undefined) {
      throw new Error('[m0b-e2e] AT 缺少 userId / sid')
    }

    // MFA 就绪判据需要「已启用类型数 >= methodsRequiredCount（默认 1）」
    mfaRowName = `m0b-e2e-${identity.runId}`
    await pg.query(
      `INSERT INTO sys_user_mfa (user_id, type, device_id, name, totp_secret_ciphertext, status)
         VALUES ($1, 'totp', $2, $3, 'm0b-e2e-not-a-secret', true)`,
      [payload.userId, mfaNative.serverDeviceId, mfaRowName],
    )
    // mfa_setup 已在 beforeAll 置 true（AT 登录时固化）；这里补本次会话的 verified 缓存，
    // signKey 签发会先过 MFA guard，再由 Sign/Cap 规则放行。
    await markSessionMfaVerified(mfaNative)
    await mfaNative.issueSignKey()

    // 真实前端路径：TOTP 因子校验成功后写 MFA ticket；这里直接写同一份 Redis 记录，
    // 只绕开「从种子 secret 现算 TOTP」的测试夹具成本。
    await redis.set(
      cacheKey(`AUTH:MFA:TICKET:${payload.userId}:${mfaNative.serverDeviceId}:${payload.sid}`),
      JSON.stringify({ v: true, ttl: 120, start: Date.now(), t: 'auth' }),
      { EX: 120 },
    )

    const verified = await mfaNative.signed('POST', '/auth/mfa/verify', {
      trusted: true,
      refreshToken: session.refreshToken,
    })
    const verifiedBody = verified.body as {
      code: number
      data?: { accessToken?: string; refreshToken?: string; clientType?: string }
    }

    expect(verifiedBody.code).toBe(20000)
    expect(verifiedBody.data?.clientType).toBe('admin-mobile')
    expect(typeof verifiedBody.data?.refreshToken).toBe('string')
    expect(verifiedBody.data?.refreshToken).not.toBe(session.refreshToken)

    const nextToken = verifiedBody.data?.accessToken ?? ''
    const nextPayload = decodeAt(nextToken)
    expect(nextPayload.ct).toBe('admin-mobile')

    mfaNative.setSession({
      accessToken: nextToken,
      sessionKey: session.sessionKey,
      refreshToken: verifiedBody.data?.refreshToken ?? '',
    })

    // MFA verify 后（verified 缓存在 after-commit 写入）业务端点可正常访问
    const permissions = await mfaNative.signed('GET', '/auth/permissions')
    expect(nativeCodeOf(permissions)).toBe(20000)

    // MFA 因子端点允许集：TOTP verify / WebAuthn authenticate options 均不得 40122
    const totp = await mfaNative.signed('POST', '/system/user/mfa/totp/verify', {
      trusted: false,
      code: '000000',
    })
    expect(nativeCodeOf(totp)).not.toBe(40122)

    const webauthn = await mfaNative.signed(
      'POST',
      '/system/user/mfa/webauthn/authenticate/options',
      {},
    )
    expect(nativeCodeOf(webauthn)).not.toBe(40122)
  })

  it('refresh 严格模式：错 ct → 40121（RT 行仍现役）', async () => {
    const probe = await createNative()
    const session = await probe.loginWithOpaque(identity.adminUserName, identity.adminPassword)

    // 声明 miniapp（app realm）换 admin-mobile 的 RT：pre-auth CAP 走 app realm 例外放行，
    // 刷新 policy 再因 ct / realm 不一致 40121（admin-web 声明会先被 CAP 40116 挡住）。
    const response = await probe.anon(
      'POST',
      '/auth/refresh',
      {
        refreshToken: session.refreshToken,
        clientType: 'miniapp',
      },
      { 'x-client-type': 'miniapp' },
    )
    expect(nativeCodeOf(response)).toBe(40121)

    // 未轮换：同一条 RT 仍可正常刷新
    const rotated = await probe.refresh()
    expect(rotated.refreshToken).not.toBe(session.refreshToken)
  })

  it('refresh 严格模式：跨 realm 行 → 40121', async () => {
    const probe = await createNative()
    const session = await probe.loginWithOpaque(identity.adminUserName, identity.adminPassword)

    await pg.query(`UPDATE auth_refresh_token SET realm = 'app' WHERE jti = $1`, [
      session.refreshToken,
    ])
    try {
      const response = await probe.anon('POST', '/auth/refresh', {
        refreshToken: session.refreshToken,
        clientType: 'admin-mobile',
      })
      expect(nativeCodeOf(response)).toBe(40121)
    } finally {
      await pg.query(`UPDATE auth_refresh_token SET realm = 'admin' WHERE jti = $1`, [
        session.refreshToken,
      ])
    }
  })

  it.skipIf(!RUN_OTP)('otp 登录：真实发码 → Redis 取码 → verify，body 回 RT', async () => {
    // 专用 run 才预热 settings（进程内 memo 只在本 run 生效；shared run 不跑本用例）
    await redis.set(
      cacheKey('APP:SETTING'),
      JSON.stringify({
        v: { [EMAIL_SETTING_KEY]: emailSettingValue() },
        ttl: 0,
        start: Date.now(),
        t: 'built-in',
      }),
    )
    settingsPrimed = true

    const otpIdentifier = `m0b-e2e-${identity.runId.slice(-8)}@example.com`

    const otpNative = await createNative()
    const send = await otpNative.anon('POST', '/auth/otp/send', {
      type: 'email',
      identifier: otpIdentifier,
    })
    expect(nativeCodeOf(send)).toBe(20000)

    const raw = await redis.get(cacheKey(`AUTH:VERIFY_CODE:visitor:login:${otpIdentifier}`))
    if (raw === null) {
      // 只打键名（不打值）：区分「码存到别的 scope」与「根本没发码」
      const keys = await redis.keys(cacheKey('AUTH:VERIFY_CODE:*'))
      throw new Error(
        `[m0b-e2e] Redis 里没有 OTP 验证码（send 未真正落码）；现有键：${keys.join(', ')}`,
      )
    }
    const code = (JSON.parse(raw) as { v: number }).v

    const verify = await otpNative.anon('POST', '/auth/otp/verify', {
      type: 'email',
      identifier: otpIdentifier,
      verifyCode: String(code),
    })
    const body = verify.body as {
      code: number
      data?: { accessToken?: string; refreshToken?: string; sessionKey?: string }
    }

    expect(body.code).toBe(20000)
    expect(typeof body.data?.refreshToken).toBe('string')
    const otpPayload = decodeAt(body.data?.accessToken ?? '')
    expect(otpPayload.ct).toBe('admin-mobile')
    expect(otpPayload.realm).toBe('admin')
    // 自动注册的新 admin 用户：记下 id 供 afterAll 清理（identity 随 FK 级联删除）
    otpUserId = otpPayload.userId ?? null
  })
})
