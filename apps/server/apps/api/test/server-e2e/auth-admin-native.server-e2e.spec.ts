import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ServerE2eHttpResponse } from './helpers/client'
import type { ServerE2eNativeClientType, ServerE2eNativeSession } from './helpers/native-client'
import { Buffer } from 'node:buffer'
import { createCipheriv, randomBytes } from 'node:crypto'
import { AuthRoutes, Role, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { AES_GCM_WIRE } from '@walnut/contract/crypto-wire'
import { generate, generateSecret } from 'otplib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { clearOtpAbuseKeys } from './helpers/app-users'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'
import { readServerEnvFile, requireEnvValue } from './helpers/env'
import { nativeCodeOf, ServerE2eNativeClient } from './helpers/native-client'
import {
  assertServerE2eExpectedMode,
  assertServerE2eSuiteFlag,
  SERVER_E2E_ADMIN_NATIVE_OTP_ENV,
} from './helpers/sentinels'
import { resolveServerRoot } from './helpers/server-process'
import { createHarnessPgClient, createHarnessRedisClient } from './helpers/setup'

/**
 * K7c · miniapp / mobile-app 的 **admin 账号**真实全链（子进程 + HTTP + PG/Redis）。
 *
 * 覆盖管理员 OTP→MFA 会话、app 账号仍 app realm、QR 权限只随账号 realm、body RT 刷新。
 * 本套件会预热 OTP / QR settings（进程内 memo 不可回退），因此**只在 admin-native
 * 专用 run 执行**：observe / entry / all / default-deny 全量 run 一律 skip，避免
 * 污染同进程后续 spec。
 */

const identity = serverE2eIdentity()
const RUN_OTP = process.env[SERVER_E2E_ADMIN_NATIVE_OTP_ENV] === '1'
const RUN_SUITE = RUN_OTP && identity.authAdmissionMode === 'all'

// 专用 run sentinel：EXPECT_MODE=all 时实际模式不匹配 → 抛错；EXPECT_SUITE=admin-native
// 时 OTP 开关必须为 1（缺开关直接 fail，而不是让 skipIf 静默跳过）。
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
const AUTH_SETTING_KEYS = [EMAIL_SETTING_KEY, QRCODE_SETTING_KEY] as const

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
  targetRealm?: string | null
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

/**
 * 只覆盖 email / qrcode 两个键；其余投影（如 IP 黑名单）必须保留 —— Round6 起
 * `SharedIpService` 对缺投影 fail-closed（50302），整包覆盖会把夹具自己打红。
 */
function primeSettingsPayload(base: string | null): string {
  let current: { v?: Record<string, string> } = {}
  if (base !== null) {
    try {
      current = JSON.parse(base) as { v?: Record<string, string> }
    } catch {
      // 快照异常时退回仅含本套件两键的最小投影。
    }
  }
  return JSON.stringify({
    v: {
      ...(current.v ?? {}),
      [EMAIL_SETTING_KEY]: emailSettingValue(),
      [QRCODE_SETTING_KEY]: '1',
    },
    ttl: 0,
    start: Date.now(),
    t: 'built-in',
  })
}

/**
 * 生成 `sys_user_mfa.totp_secret_ciphertext` 的真实密文：与
 * `AppTechCryptoService.encrypt(secret, 'crypto.mfaKey')` 逐字节同源 ——
 * AES-256-GCM，key = base64 decode(`MFA_ENCRYPTION_KEY`)，`base64(iv || ciphertext || authTag)`。
 * 只用内存里的 key / secret，不写日志。
 */
function encryptMfaSecret(secret: string): string {
  const envFile = readServerEnvFile(resolveServerRoot())
  const key = Buffer.from(requireEnvValue(envFile.values, 'MFA_ENCRYPTION_KEY'), 'base64')
  const iv = randomBytes(AES_GCM_WIRE.IV_LENGTH)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()

  return Buffer.concat([iv, ciphertext, authTag]).toString('base64')
}

/** 每个客户端一个独立 realIp：OTP send 的设备 / IP 限流分桶（同 full-chain 口径） */
let forwardedCounter = 0
function nextForwardedFor(): string {
  forwardedCounter += 1
  return `127.0.4.${forwardedCounter}`
}

const APP_CARRIERS: readonly ServerE2eNativeClientType[] = ['miniapp', 'mobile-app']

describe.skipIf(!RUN_SUITE)('server-e2e · K7c 原生载体 admin 账号（OTP + MFA / QR）', () => {
  let pg: Client
  let redis: RedisClientType
  let settingsCacheSnapshot: string | null = null
  let settingRowsSnapshot: Array<{ setting_key: string; setting_value: string }> = []
  let seedAdminSnapshot: {
    mfa_setup: boolean
    role_mode: string
    current_role_id: string | null
  } | null = null

  const createdUserIds = new Set<string>()
  const createdIdentifiers = new Set<string>()
  const mfaRowNames = new Set<string>()
  let identifierSeq = 0

  /** 唯一 email：同一 identifier 的连续发码会撞 cooldown，每个用例各自独立 */
  function nextIdentifier(kind: 'admin' | 'app'): string {
    identifierSeq += 1
    return `k7c-${kind}-${identity.runId.slice(-8)}-${identifierSeq}@example.com`
  }

  /** 清掉本 run 的 OTP 计数 / 冷却 / 预算与目标 identifier 的旧验证码（不 FLUSH） */
  async function resetOtpState(identifier: string): Promise<void> {
    await clearOtpAbuseKeys(redis, identity)
    await redis.del(cacheKey(`AUTH:VERIFY_CODE:visitor:login:${identifier}`))
  }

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

  /** 真实 OTP：先清限流状态 → send → Redis 读码 → verify */
  async function otpLogin(
    client: ServerE2eNativeClient,
    identifier: string,
  ): Promise<{ session: ServerE2eNativeSession; payload: AtPayload }> {
    createdIdentifiers.add(identifier)
    await resetOtpState(identifier)

    const send = await client.anon('POST', '/auth/otp/send', {
      type: 'email',
      identifier,
    })
    const sendBody = send.body as Envelope<unknown>
    expect(
      nativeCodeOf(send),
      `otp send: code=${String(sendBody.code)} msg=${String(sendBody.msg ?? '')}`,
    ).toBe(WalnutAdminConstAppResponseCode.SUCCESS)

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

  /**
   * 每个管理员用例各自建一个真实 admin 账号：
   * OTP 自动注册 app 账号 → 提升 realm / mfa_setup → 绑 TOTP → 新设备 OTP 登录。
   * 不复用 seed admin，也不碰它的 root junction。
   */
  async function createAdminNativeAccount(
    clientType: ServerE2eNativeClientType,
    /**
     * 可选：真实 TOTP secret（base32）。缺省时沿用假密文夹具 —— 那些用例靠手写
     * verified / ticket 缓存绕过第二因子校验，不读 secret；真实 TOTP 用例必须传。
     */
    options: { totpSecret?: string } = {},
  ): Promise<{
    client: ServerE2eNativeClient
    identifier: string
    userId: string
  }> {
    const identifier = nextIdentifier('admin')
    const bootstrap = await createNative(clientType)
    const signup = await otpLogin(bootstrap, identifier)
    expect(signup.payload.realm).toBe('app')
    const userId = signup.payload.userId ?? ''
    if (userId === '') throw new Error('[k7c-e2e] 自动注册账号缺 userId')

    // 只改 realm 会留下 app 角色 junction：admin realm 查不到角色 → OTP verify 40104。
    // 换成 seed 的 admin visitor 角色（登录只要求「有启用角色」，QR/自助不要求权限点）。
    const visitorRole = await pg.query<{ id: string }>(
      `SELECT id FROM sys_role WHERE role_name = $1 AND realm = 'admin' LIMIT 1`,
      [Role.VISITOR],
    )
    const visitorRoleId = visitorRole.rows[0]?.id
    if (visitorRoleId === undefined) {
      throw new Error('[k7c-e2e] seed 里找不到 admin visitor 角色')
    }
    await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
    await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      userId,
      visitorRoleId,
    ])
    await pg.query(
      `UPDATE sys_user
          SET realm = 'admin',
              mfa_setup = true,
              role_mode = 'switchable',
              current_role_id = $2,
              updated_at = now()
        WHERE id = $1`,
      [userId, visitorRoleId],
    )

    const mfaRowName = `k7c-e2e-${identity.runId}-${identifierSeq}`
    const totpSecretCiphertext =
      options.totpSecret === undefined
        ? 'k7c-e2e-not-a-secret'
        : encryptMfaSecret(options.totpSecret)
    await pg.query(
      `INSERT INTO sys_user_mfa (user_id, type, device_id, name, totp_secret_ciphertext, status)
       VALUES ($1, 'totp', $2, $3, $4, true)`,
      [userId, bootstrap.serverDeviceId, mfaRowName, totpSecretCiphertext],
    )
    mfaRowNames.add(mfaRowName)

    const client = await createNative(clientType)
    await otpLogin(client, identifier)
    return { client, identifier, userId }
  }

  async function createAppNativeAccount(clientType: ServerE2eNativeClientType): Promise<{
    client: ServerE2eNativeClient
    identifier: string
    userId: string
  }> {
    const identifier = nextIdentifier('app')
    const client = await createNative(clientType)
    const { payload } = await otpLogin(client, identifier)
    const userId = payload.userId ?? ''
    if (userId === '') throw new Error('[k7c-e2e] app 账号缺 userId')
    return { client, identifier, userId }
  }

  /** 写产品同源的 MFA verified 缓存（让签名握手 / 业务端点通过真实 guard） */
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

  /** 清掉本 run 的 intent / QR 票限流计数（与 full-chain 同口径，不 FLUSH） */
  async function clearQrRateKeys(): Promise<void> {
    const keys = await redis.keys(cacheKey('AUTH:INTENT:RATE:*'))
    if (keys.length > 0) {
      await redis.del(keys)
    }
  }

  async function createQrTicket(
    web: ServerE2eApiClient,
    targetRealm?: 'admin' | 'app',
  ): Promise<QrTicketData> {
    await clearQrRateKeys()
    const response = await web.anon('POST', AuthRoutes.QR_TICKET, {
      replace: true,
      ...(targetRealm === undefined ? {} : { targetRealm }),
    })
    const body = response.body as Envelope<QrTicketData>
    expect(body.code, 'qr ticket').toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    if (typeof body.data.ticket !== 'string' || body.data.ticket === '') {
      throw new Error('[k7c-e2e] QR ticket 缺失')
    }
    return body.data
  }

  /** QR 票状态查询（匿名 capability；只回 state / version / masked 账号，无会话物料） */
  async function fetchQrTicketState(
    web: ServerE2eApiClient,
    ticket: string,
  ): Promise<{ state?: string; version?: number }> {
    const response = await web.anon('POST', AuthRoutes.QR_STATUS, { ticket })
    const body = response.body as Envelope<{ state?: string; version?: number }>
    expect(body.code, 'qr status').toBe(WalnutAdminConstAppResponseCode.SUCCESS)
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

  beforeAll(async () => {
    pg = await createHarnessPgClient()
    redis = await createHarnessRedisClient()

    // 记录并临时启用 OTP / QR settings（DB + 缓存都写，缓存是进程内 memo 的实际读源）
    const settingRows = await pg.query<{ setting_key: string; setting_value: string }>(
      'SELECT setting_key, setting_value FROM app_setting WHERE setting_key = ANY($1::text[])',
      [AUTH_SETTING_KEYS],
    )
    settingRowsSnapshot = settingRows.rows
    for (const [key, value] of [
      [EMAIL_SETTING_KEY, emailSettingValue()],
      [QRCODE_SETTING_KEY, '1'],
    ] as const) {
      await pg.query(
        `INSERT INTO app_setting (setting_name, setting_key, setting_value, setting_type)
         VALUES ($1, $2, $3, 'auth')
         ON CONFLICT (setting_key) DO UPDATE
           SET setting_value = EXCLUDED.setting_value,
               updated_at = now()`,
        [key, key, value],
      )
    }

    settingsCacheSnapshot = await redis.get(cacheKey(SETTING_CACHE_KEY))
    await redis.set(cacheKey(SETTING_CACHE_KEY), primeSettingsPayload(settingsCacheSnapshot))

    // seed admin 快照：本套件不修改它，但 afterAll 仍按快照恢复，防止其它夹具链式污染
    const seedAdmin = await pg.query<{
      mfa_setup: boolean
      role_mode: string
      current_role_id: string | null
    }>(
      `SELECT mfa_setup, role_mode, current_role_id
         FROM sys_user
        WHERE user_name = $1 AND realm = 'admin'
        LIMIT 1`,
      [identity.adminUserName],
    )
    seedAdminSnapshot = seedAdmin.rows[0] ?? null
  })

  afterAll(async () => {
    try {
      // 1. 本 run 的 OTP / MFA / code 键（不 FLUSH，只按前缀清）
      await clearOtpAbuseKeys(redis, identity)
      for (const identifier of createdIdentifiers) {
        await redis.del(cacheKey(`AUTH:VERIFY_CODE:visitor:login:${identifier}`))
      }
      for (const userId of createdUserIds) {
        for (const pattern of [`AUTH:MFA:VERIFIED:${userId}:*`, `AUTH:MFA:TICKET:${userId}:*`]) {
          const keys = await redis.keys(cacheKey(pattern))
          if (keys.length > 0) await redis.del(keys)
        }
      }

      // 2. 恢复 settings 缓存与 DB 行（只动本套件用到的两个 auth 开关）
      if (settingsCacheSnapshot === null) {
        await redis.del(cacheKey(SETTING_CACHE_KEY))
      } else {
        await redis.set(cacheKey(SETTING_CACHE_KEY), settingsCacheSnapshot)
      }
      const snapshotKeys = new Set(settingRowsSnapshot.map((row) => row.setting_key))
      for (const key of AUTH_SETTING_KEYS) {
        if (!snapshotKeys.has(key)) {
          await pg.query('DELETE FROM app_setting WHERE setting_key = $1', [key])
        }
      }
      for (const row of settingRowsSnapshot) {
        await pg.query(
          `UPDATE app_setting SET setting_value = $2, updated_at = now() WHERE setting_key = $1`,
          [row.setting_key, row.setting_value],
        )
      }

      // 3. 恢复 seed admin 的 MFA / 角色选择（本套件不动 root junction）
      if (seedAdminSnapshot !== null) {
        await pg.query(
          `UPDATE sys_user
              SET mfa_setup = $2, role_mode = $3, current_role_id = $4, updated_at = now()
            WHERE user_name = $1 AND realm = 'admin'`,
          [
            identity.adminUserName,
            seedAdminSnapshot.mfa_setup,
            seedAdminSnapshot.role_mode,
            seedAdminSnapshot.current_role_id,
          ],
        )
      }

      // 4. 清理本套件建的用户 / MFA 行
      if (mfaRowNames.size > 0) {
        await pg.query('DELETE FROM sys_user_mfa WHERE name = ANY($1::text[])', [[...mfaRowNames]])
      }
      if (createdUserIds.size > 0) {
        await pg.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [[...createdUserIds]])
      }
    } finally {
      await pg.end().catch(() => undefined)
      await redis.quit().catch(() => undefined)
    }
  })

  describe('管理员 OTP 第一因子 + MFA 第二因子', () => {
    it.each(APP_CARRIERS)(
      '%s：OTP → admin realm；未完成 MFA 进不了业务端点；MFA verify 后签发 mfaVerified 会话',
      async (clientType) => {
        const { client } = await createAdminNativeAccount(clientType)
        const session = client.currentSession
        if (session === null) throw new Error('[k7c-e2e] admin 登录缺会话')
        const payload = decodeAt(session.accessToken)

        expect(payload.realm).toBe('admin')
        expect(payload.ct).toBe(clientType)
        expect(payload.mfaSetup).toBe(true)
        expect(typeof payload.sid).toBe('string')

        // 业务端点：MFA guard 先于 Sign → 未验证 40115（不是 20000，也不是 40112）
        const blocked = await client.authed('GET', '/auth/permissions')
        expect(nativeCodeOf(blocked)).toBe(40115)

        // 产品同源 verified 缓存 → 签名握手可完成（真实 guard 读取）
        await markSessionMfaVerified(client)
        const handshake = await client.ensureSignHandshake()
        expect(handshake.aesKey.length).toBeGreaterThan(0)
        expect(handshake.hkdfInfo).toBeTruthy()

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
        // `mfaVerified` 不是 AT claim（由缓存 / 会话事实派生）；下面 signed 请求 20000
        // 才是「第二因子已通过 guard」的判据。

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

  describe('全新设备管理员：签名握手先于第二因子完成（真实 TOTP 闭环）', () => {
    it.each(APP_CARRIERS)(
      '%s：不预写 verified/ticket 缓存 → 签名握手 → 签名读 MFA 状态 → 真实 TOTP → 业务端点',
      async (clientType) => {
        // 真实 secret 只在本进程内生成 / 加密 / 现算码，不落日志
        const totpSecret = generateSecret()
        const { client, userId } = await createAdminNativeAccount(clientType, { totpSecret })
        const session = client.currentSession
        if (session === null) throw new Error('[k7c-e2e] 真实 TOTP 用例缺会话')
        const payload = decodeAt(session.accessToken)
        const sid = payload.sid ?? ''
        if (sid === '') throw new Error('[k7c-e2e] 真实 TOTP 用例的 AT 缺 sid')

        expect(payload.realm).toBe('admin')
        expect(payload.ct).toBe(clientType)
        expect(payload.mfaSetup).toBe(true)

        // 前置事实：全新设备 / 新会话，没有任何第二因子证明缓存（旧用例在这里手工写入）
        expect(
          await redis.get(cacheKey(`AUTH:MFA:VERIFIED:${userId}:${client.serverDeviceId}:${sid}`)),
        ).toBeNull()
        expect(
          await redis.get(cacheKey(`AUTH:MFA:TICKET:${userId}:${client.serverDeviceId}:${sid}`)),
        ).toBeNull()

        // 死锁回归点：签名握手只绑定已认证的 user/device/sid，必须在第二因子完成前可完成
        const handshake = await client.ensureSignHandshake()
        expect(handshake.aesKey.length).toBeGreaterThan(0)
        expect(handshake.hkdfInfo).toBeTruthy()

        // 非 SignFree 端点：能带签名读取 MFA 状态，才算签名材料真可用
        const status = await client.signed('GET', '/auth/mfa/status')
        expect(nativeCodeOf(status), 'mfa status').toBe(WalnutAdminConstAppResponseCode.SUCCESS)

        // 真实 TOTP：secret 由本用例生成，6 位码在请求前现算
        const code = await generate({ strategy: 'totp', secret: totpSecret })
        const verified = await client.signed(
          'POST',
          '/system/user/mfa/totp/verify',
          { code, trusted: true },
          // 原生端 RT jti 走 header 通道；body 加字段会被全局 whitelist 判 40099
          { 'x-refresh-token': session.refreshToken },
        )
        const verifiedBody = verified.body as Envelope<OtpSessionData>
        expect(verifiedBody.code, `totp verify: ${String(verifiedBody.msg ?? '')}`).toBe(
          WalnutAdminConstAppResponseCode.SUCCESS,
        )
        expect(verifiedBody.data.clientType).toBe(clientType)
        expect(typeof verifiedBody.data.refreshToken).toBe('string')
        expect(verifiedBody.data.refreshToken).not.toBe(session.refreshToken)

        const nextToken = verifiedBody.data.accessToken ?? ''
        const nextPayload = decodeAt(nextToken)
        expect(nextPayload.realm).toBe('admin')
        expect(nextPayload.ct).toBe(clientType)

        client.setSession({
          accessToken: nextToken,
          sessionKey: session.sessionKey,
          refreshToken: verifiedBody.data.refreshToken ?? '',
        })

        // 第二因子已通过 guard：同一握手材料继续签业务端点，20000 而不是 40115
        const allowed = await client.signed('GET', '/auth/permissions')
        expect(nativeCodeOf(allowed)).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
      },
    )
  })

  describe('app 账号：仍 app realm / 不要求 MFA', () => {
    it.each(APP_CARRIERS)('%s：OTP → app realm；签名访问零 MFA', async (clientType) => {
      const { client } = await createAppNativeAccount(clientType)
      const session = client.currentSession
      if (session === null) throw new Error('[k7c-e2e] app 登录缺会话')
      const payload = decodeAt(session.accessToken)

      expect(payload.realm).toBe('app')
      expect(payload.ct).toBe(clientType)
      expect(payload.mfaSetup).toBe(false)

      await client.ensureSignHandshake()
      const allowed = await client.signed('GET', '/auth/permissions')
      expect(nativeCodeOf(allowed)).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    })
  })

  describe('app 会话访问 MFA 自助端点：双 realm 放开（不再 40122）', () => {
    it.each(APP_CARRIERS)(
      '%s：mfa status 20000（app 自助）；totp verify 不因 realm 被 40122 拦',
      async (clientType) => {
        const { client } = await createAppNativeAccount(clientType)
        await client.ensureSignHandshake()

        const status = await client.signed('GET', '/auth/mfa/status')
        expect(codeOf(status), 'app 会话 MFA 自助状态应可用').toBe(
          WalnutAdminConstAppResponseCode.SUCCESS,
        )

        // app 会话已可进入 MFA 自助流程；未绑定 TOTP 时校验失败的业务码不再被 realm 误拦。
        const verify = await client.signed('POST', '/system/user/mfa/totp/verify', {
          code: '000000',
          trusted: true,
        })
        expect(codeOf(verify), 'app 会话 totp verify 不因 realm 被 40122 拦').not.toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
        )
      },
    )
  })

  describe('qr scan / confirm：权限只随账号 realm', () => {
    let web: ServerE2eApiClient

    beforeAll(async () => {
      web = await createWeb()
    })

    it.each(APP_CARRIERS)(
      '%s：admin 会话 scan → confirm 成功（票内不泄露 token）',
      async (clientType) => {
        const { client } = await createAdminNativeAccount(clientType)
        await markSessionMfaVerified(client)
        await client.ensureSignHandshake()

        const ticket = await createQrTicket(web)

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
      '%s：app 会话 scan / confirm admin 目标票 → 40054（票保持 PENDING）',
      async (clientType) => {
        const { client } = await createAppNativeAccount(clientType)
        await client.ensureSignHandshake()

        const scanTicket = await createQrTicket(web, 'admin')
        expect(scanTicket.targetRealm).toBe('admin')
        const scan = await client.signed('POST', AuthRoutes.QR_SCAN, {
          ticket: scanTicket.ticket,
        })
        expect(codeOf(scan)).toBe(WalnutAdminConstAppResponseCode.QR_TICKET_SCANNER_MISMATCH)
        // 拒绝只是 realm 矩阵门禁：票的真状态仍由 QR 状态机决定，必须仍是 PENDING
        expect((await fetchQrTicketState(web, scanTicket.ticket!)).state).toBe('PENDING')

        const confirmTicket = await createQrTicket(web, 'admin')
        const confirm = await client.signed('POST', AuthRoutes.QR_CONFIRM, {
          ticket: confirmTicket.ticket,
          decision: 'approve',
        })
        expect(codeOf(confirm)).toBe(WalnutAdminConstAppResponseCode.QR_TICKET_SCANNER_MISMATCH)
        expect((await fetchQrTicketState(web, confirmTicket.ticket!)).state).toBe('PENDING')
      },
    )
  })

  it('signout：原生 body RT 撤销后重放被拒（CAP 先于已撤销 RT 判定 → 40116）', async () => {
    const { client } = await createAppNativeAccount('miniapp')
    const session = client.currentSession
    if (session === null) throw new Error('[k7c-e2e] signout 缺会话')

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
    // 首次 signout 由 `@WalnutAdminGuardCapFree('native')` 凭活跃 RT 行识别原生载体而免 CAP；
    // RT 已撤销后该判定不再成立 → CAP 先返回 40116（不是旧快照的 40102）。重放仍被拒、
    // RT 不会再轮换/恢复（上面的 DB revoked 断言）。
    expect(nativeCodeOf(replay)).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
    )
  })
})
