import type { KeyObject } from 'node:crypto'
import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ServerE2eHttpResponse } from './helpers/client'
import type { FullChainActor } from './helpers/full-chain-fixture'
import { Buffer } from 'node:buffer'
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  AuthRoutes,
  ClientType,
  DESKTOP_APPROVE_SIGN_CONTEXT,
  DESKTOP_SUMMARY_SIGN_CONTEXT,
  DESKTOP_SUMMARY_VERSION,
} from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { solveCapChallenge, WALNUT_TEST_USER_AGENT } from '../api/helpers/sign-handshake'
import {
  clearOtpAbuseKeys,
  loginAppUserWithOtp,
  readVerifyCode,
  sendOtpCode,
} from './helpers/app-users'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'
import { createFullChainActor } from './helpers/full-chain-fixture'
import { miniAppCodeOf, ServerE2eMiniAppClient } from './helpers/miniapp-client'
import { assertServerE2eExpectedMode } from './helpers/sentinels'
import { createHarnessPgClient, createHarnessRedisClient } from './helpers/setup'

/**
 * 真实全链路矩阵（真实子进程 + 真实 TCP/HTTP + 真实 PG/Redis）：QR / 桌面设备密钥 /
 * 本机一键登录 / app realm OTP 与 app 密码交叉断言。全部走真实 OPAQUE / OTP 登录与
 * 真实设备密钥签名，不手搓 JWT、不 mock 认证链；断言 HTTP status + body.code。
 *
 * 端点准入 40122 只在 `AUTH_ADMISSION_MODE=all` 下 enforce；其余链路在 observe 下同样
 * 可跑。设置项经 PG + 真实 `setting/cache/refresh` 切换并恢复快照，不污染同 run 其它 spec。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md
 */

const identity = serverE2eIdentity()
const IS_ALL = identity.authAdmissionMode === 'all'

// 专用 all run：若注入了 EXPECT_MODE=all 而实际模式不符，直接抛错（不允许整组 skip）。
assertServerE2eExpectedMode({ specMode: 'all', actualMode: identity.authAdmissionMode })

const SETTING_KEYS = [
  'app.auth.qrcode',
  'app.auth.deviceLogin',
  'app.auth.email',
  'app.auth.password',
] as const

/**
 * server-e2e 的 seed 刻意不灌 `app_setting`（部署配置不是参考数据），本 spec 自己
 * 落最小配置行，再走真实 `setting/cache/refresh` 写进缓存；afterAll 按快照还原。
 */
const SETTING_SEEDS: ReadonlyArray<{
  key: (typeof SETTING_KEYS)[number]
  name: string
  type: 'auth'
  value: string
}> = [
  { key: 'app.auth.qrcode', name: '认证 - 二维码', type: 'auth', value: '1' },
  {
    key: 'app.auth.deviceLogin',
    name: '认证 - 桌面端一键登录',
    type: 'auth',
    value: '1',
  },
  { key: 'app.auth.email', name: '邮箱验证码', type: 'auth', value: '' },
  { key: 'app.auth.password', name: 'app 账号密码', type: 'auth', value: '' },
]

const EMAIL_SETTING_VALUE = JSON.stringify({
  authEnable: 1,
  sendEnable: 1,
  verifyFigure: 6,
  verifyTtl: 300,
  sendLimit: 50,
  sendTtl: 600,
  newUserSignup: 1,
  dailyLimit: 0,
})

const PASSWORD_SETTING_VALUE = JSON.stringify({ authEnable: 1 })

const APP_PASSWORD = 'se2e-full-chain-password-2026'

interface Envelope<T = unknown> {
  code: number
  data?: T
  msg?: string
}

interface IQrTicketData {
  ticket: string | null
  expiresAt: number
  matchCode: string
  qrPayload: string | null
  reused: boolean
  version: number
}

interface IQrStatusData {
  state: string
  version: number
  approved?: { userNameMasked: string } | null
}

interface IQrScanData {
  state: string
  version: number
  matchCode: string
  origin: string
  uaLabel: string
  region: string | null
  createdAt: number
  expiresAt: number
  account: { userNameMasked: string }
}

interface IQrExchangeData {
  accessToken?: string
  sessionKey?: string
  clientType?: string
  refreshToken?: string
}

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

interface IDeviceKeyListData {
  items: IDeviceKeyMetadataData[]
}

interface IDeviceIntentData {
  intentId: string | null
  challenge: string
  verifier: string | null
  expiresAt: number
  matchCode: string
  pollAfterMs: number
  reused: boolean
  version: number
}

interface IDeviceStatusData {
  state: string
  version: number
  expiresAt: number
  approvedAt?: number | null
}

interface IDeviceSummaryData {
  v: number
  intentId: string
  challenge: string
  origin: string
  uaLabel: string
  region: string
  matchCode: string
  createdAt: number
  expiresAt: number
  sig: string
}

/** 匿名摘要的完整键集合：任何账号 / 凭据字段出现都视为回归 */
const SUMMARY_PAYLOAD_KEYS = [
  'v',
  'intentId',
  'challenge',
  'origin',
  'uaLabel',
  'region',
  'matchCode',
  'createdAt',
  'expiresAt',
  'sig',
] as const

interface IDeviceClaimData {
  state: string
  pollAfterMs?: number
  expiresAt?: number
  accessToken?: string
  sessionKey?: string
  clientType?: string
  refreshToken?: string
}

interface DeviceKeyMaterial {
  privateKey: KeyObject
  publicKey: string
  keyId: string
}

let forwardedCounter = 0
function nextForwardedFor(): string {
  forwardedCounter += 1
  return `127.0.5.${forwardedCounter}`
}

let miniAppForwardedCounter = 0
function nextMiniAppForwardedFor(): string {
  miniAppForwardedCounter += 1
  return `127.0.6.${miniAppForwardedCounter}`
}

function codeOf(response: { status: number; body: unknown }): number {
  const body = response.body as Envelope | null
  return typeof body?.code === 'number' ? body.code : response.status
}

function expectCode(response: ServerE2eHttpResponse, code: number, label: string): Envelope {
  const body = (response.body ?? { code: -1 }) as Envelope
  expect(body.code, `${label}: HTTP ${response.status} body=${JSON.stringify(body)}`).toBe(code)
  expect(response.status, `${label}: 统一异常壳应保持 HTTP 200`).toBe(200)
  return body
}

function expectOk(response: ServerE2eHttpResponse, label: string): Envelope {
  const body = expectCode(response, WalnutAdminConstAppResponseCode.SUCCESS, label)
  return body
}

/** 确认端 / 摘要响应不得出现任何会话材料（undefined 或 null 都算没有） */
function expectNoSessionMaterial(data: unknown, label: string): void {
  const record = (data ?? {}) as Record<string, unknown>
  for (const key of ['accessToken', 'refreshToken', 'sessionKey', 'token']) {
    expect(record[key] ?? null, `${label} 不得返回 ${key}`).toBeNull()
  }
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function cacheKey(logicalKey: string): string {
  return `${identity.cachePrefix}_${logicalKey}`
}

function intentStateKey(secret: string): string {
  return cacheKey(`AUTH:INTENT:${sha256Hex(secret)}:STATE`)
}

/** 与桌面端 `device-key.ts` 同形的设备材料：base64url 原始 32 字节公钥 + sha256 前 16 字符 */
function newDeviceKeyMaterial(): DeviceKeyMaterial {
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

let summaryPublicKey: KeyObject

/** 按 contract 字段顺序重建 canonical JSON 验摘要签名 */
function verifySummary(data: IDeviceSummaryData, label: string): void {
  const payload: Record<string, unknown> = {
    v: data.v,
    intentId: data.intentId,
    challenge: data.challenge,
    origin: data.origin,
    uaLabel: data.uaLabel,
    region: data.region,
    matchCode: data.matchCode,
    createdAt: data.createdAt,
    expiresAt: data.expiresAt,
  }

  const text = `${DESKTOP_SUMMARY_SIGN_CONTEXT}\n${JSON.stringify(payload)}`

  expect(
    verify(null, Buffer.from(text, 'utf8'), summaryPublicKey, Buffer.from(data.sig, 'base64url')),
    `${label}: 服务端摘要签名必须能被本轮临时公钥验证`,
  ).toBe(true)
}

function maskOf(userName: string): string {
  if (userName.length <= 2) {
    return `${userName[0]}*`
  }
  return `${userName[0]}${'*'.repeat(userName.length - 2)}${userName[userName.length - 1]}`
}

async function createClient(): Promise<ServerE2eApiClient> {
  return ServerE2eApiClient.create(identity.baseUrl, {
    apiPrefix: identity.apiPrefix,
    apiVersion: identity.apiVersion,
    opaqueServerIdentifier: identity.opaqueServerIdentifier,
    forwardedFor: nextForwardedFor(),
  })
}

async function createMiniApp(): Promise<ServerE2eMiniAppClient> {
  return ServerE2eMiniAppClient.create(identity.baseUrl, {
    apiPrefix: identity.apiPrefix,
    apiVersion: identity.apiVersion,
    forwardedFor: nextMiniAppForwardedFor(),
  })
}

/**
 * 为「无 DEVICE_ID cookie 的浏览器声明」换一枚新鲜 CAP cookie：真实 challenge → PoW 解题
 * → redeem（cap.js token 单次可用，不能复用别的设备已校验过的 token）。
 * 返回可直接放进 `Cookie` 头的 `CAPJS_TOKEN=<signed>`。
 */
async function acquireFreshCapCookie(): Promise<string> {
  const apiUrl = (path: string): URL =>
    new URL(`/${identity.apiPrefix}/v${identity.apiVersion}${path}`, identity.baseUrl)
  const baseHeaders = {
    'user-agent': WALNUT_TEST_USER_AGENT,
    'x-forwarded-for': nextForwardedFor(),
  }

  const challengeResponse = await fetch(apiUrl('/security/cap/challenge'), {
    method: 'POST',
    headers: baseHeaders,
  })
  const challenge = (await challengeResponse.json()) as {
    challenge: { c: number; s: number; d: number }
    token: string
  }
  if (challengeResponse.status !== 200 || typeof challenge.token !== 'string') {
    throw new Error(`[server-e2e][full-chain] CAP challenge 失败：HTTP ${challengeResponse.status}`)
  }

  const solutions = solveCapChallenge(challenge.challenge, challenge.token)
  const redeemResponse = await fetch(apiUrl('/security/cap/redeem'), {
    method: 'POST',
    headers: { ...baseHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ token: challenge.token, solutions }),
  })
  const redeem = (await redeemResponse.json()) as { success?: boolean }
  if (redeem.success !== true) {
    throw new Error(`[server-e2e][full-chain] CAP redeem 失败：HTTP ${redeemResponse.status}`)
  }

  const pairs = (redeemResponse.headers.getSetCookie?.() ?? []).map(
    (raw) => raw.split(';')[0] ?? '',
  )
  const capPair = pairs.find((pair) =>
    pair.startsWith(`${WalnutAdminConstCookieKeys.CAPJS_TOKEN}=`),
  )
  if (capPair === undefined) {
    throw new Error('[server-e2e][full-chain] CAP redeem 响应缺少 CAPJS_TOKEN cookie')
  }

  return capPair
}

describe('auth 真实全链路矩阵（QR / device / app realm）', () => {
  let pg: Client
  let redis: RedisClientType
  let actor: FullChainActor

  let qrWeb: ServerE2eApiClient
  let otherWeb: ServerE2eApiClient
  let intentWeb: ServerE2eApiClient
  let desktop: ServerE2eApiClient

  let appSession: Awaited<ReturnType<typeof loginAppUserWithOtp>>
  let passwordSession: {
    client: ServerE2eMiniAppClient
    accessToken: string
    refreshToken: string
    sessionKey: string
  } | null = null

  let settingsSnapshot: Map<string, string>

  /** 上一组用例注册的 active key（本组 approve 用）与已轮换 / 已吊销的 key（40065 用） */
  let activeKey: DeviceKeyMaterial
  let rotatedKey: DeviceKeyMaterial

  async function trustDevice(client: ServerE2eApiClient, userId: string): Promise<void> {
    const result = await pg.query(
      `UPDATE sys_user_device
          SET trusted = true,
              trusted_expired_at = now() + interval '7 days',
              last_active_at = COALESCE(last_active_at, now()),
              updated_at = now()
        WHERE user_id = $1 AND device_id = $2`,
      [userId, client.serverDeviceId],
    )
    expect(result.rowCount, 'sys_user_device 必须有登录设备行').toBe(1)
  }

  async function refreshAppSettings(): Promise<void> {
    const response = await actor.rootClient.root('POST', '/app/setting/cache/refresh')
    expectOk(response, 'setting/cache/refresh')
  }

  async function applySettingValues(patch: Record<string, string>): Promise<void> {
    for (const [key, value] of Object.entries(patch)) {
      await pg.query(
        'UPDATE app_setting SET setting_value = $2, updated_at = now() WHERE setting_key = $1',
        [key, value],
      )
    }
    await refreshAppSettings()
  }

  async function restoreSettings(): Promise<void> {
    for (const key of SETTING_KEYS) {
      const value = settingsSnapshot.get(key)
      if (value === undefined) {
        // seed 本来没有这一行：删掉本 spec 插入的配置，恢复「未配置」现场
        await pg.query('DELETE FROM app_setting WHERE setting_key = $1', [key])
        continue
      }
      await pg.query(
        'UPDATE app_setting SET setting_value = $2, updated_at = now() WHERE setting_key = $1',
        [key, value],
      )
    }
    await refreshAppSettings()
  }

  /** 清掉本 run 的 intent 限流计数（功能用例不重复测 42901） */
  async function clearIntentRateKeys(): Promise<void> {
    const keys = await redis.keys(cacheKey('AUTH:INTENT:RATE:*'))
    if (keys.length > 0) {
      await redis.del(keys)
    }
  }

  /** 直接改 Redis 里的票记录（模拟时间边界；与业务代码同一键族，不是 mock 认证） */
  async function patchIntentState(secret: string, patch: Record<string, unknown>): Promise<void> {
    const key = intentStateKey(secret)
    const raw = await redis.get(key)
    if (raw === null) {
      throw new Error(`[server-e2e][full-chain] intent 状态键不存在：${key}`)
    }
    const record = JSON.parse(raw) as Record<string, unknown>
    Object.assign(record, patch)
    await redis.set(key, JSON.stringify(record), { EX: 600 })
  }

  // ── QR 助手 ──────────────────────────────────────────────────────────────────

  async function createQrTicket(client: ServerE2eApiClient): Promise<IQrTicketData> {
    await clearIntentRateKeys()
    const response = await client.anon('POST', AuthRoutes.QR_TICKET, { replace: true })
    return expectOk(response, 'qr ticket').data as IQrTicketData
  }

  async function scanQr(ticket: string): Promise<Envelope<IQrScanData>> {
    const response = await desktop.root('POST', AuthRoutes.QR_SCAN, { ticket })
    return expectOk(response, 'qr scan') as Envelope<IQrScanData>
  }

  async function confirmQr(
    ticket: string,
    decision: 'approve' | 'deny' = 'approve',
  ): Promise<Envelope<{ state: string; version: number }>> {
    const response = await desktop.root('POST', AuthRoutes.QR_CONFIRM, { ticket, decision })
    return expectOk(response, 'qr confirm') as Envelope<{ state: string; version: number }>
  }

  async function qrStatus(client: ServerE2eApiClient, ticket: string) {
    return client.anon('POST', AuthRoutes.QR_STATUS, { ticket })
  }

  async function exchangeQr(client: ServerE2eApiClient, ticket: string) {
    return client.anon('POST', AuthRoutes.QR_EXCHANGE, { ticket })
  }

  // ── device intent / key 助手 ────────────────────────────────────────────────

  async function createIntent(client: ServerE2eApiClient): Promise<IDeviceIntentData> {
    await clearIntentRateKeys()
    const response = await client.anon('POST', AuthRoutes.DEVICE_INTENT, { replace: true })
    const data = expectOk(response, 'device intent create').data as IDeviceIntentData
    expect(data.intentId).not.toBeNull()
    expect(data.verifier).not.toBeNull()
    return data
  }

  async function attachIntent(
    intentId: string,
    challenge: string,
  ): Promise<Envelope<{ state: string; version: number; expiresAt: number }>> {
    const response = await desktop.root('POST', AuthRoutes.DEVICE_INTENT_ATTACH, {
      intentId,
      challenge,
    })
    return expectOk(response, 'device attach') as Envelope<{
      state: string
      version: number
      expiresAt: number
    }>
  }

  async function approveIntent(input: {
    intentId: string
    challenge: string
    keyId?: string
    signature?: string
    issuedAt?: number
    decision?: 'approve' | 'deny'
  }): Promise<Envelope<{ state: string; version: number }>> {
    const issuedAt = input.issuedAt ?? Date.now()
    const decision = input.decision ?? 'approve'
    const signature =
      input.signature ??
      signDecision(activeKey.privateKey, {
        intentId: input.intentId,
        challenge: input.challenge,
        decision,
        issuedAt,
      })

    const response = await desktop.root('POST', AuthRoutes.DEVICE_INTENT_APPROVE, {
      intentId: input.intentId,
      challenge: input.challenge,
      decision,
      keyId: input.keyId ?? activeKey.keyId,
      signature,
      issuedAt,
    })

    return expectOk(response, 'device approve') as Envelope<{ state: string; version: number }>
  }

  async function claimIntent(
    client: ServerE2eApiClient,
    intentId: string,
    verifier: string,
  ): Promise<ServerE2eHttpResponse> {
    return client.anon('POST', AuthRoutes.DEVICE_INTENT_CLAIM, { intentId, verifier })
  }

  async function deviceStatus(
    client: ServerE2eApiClient,
    intentId: string,
    verifier: string,
  ): Promise<ServerE2eHttpResponse> {
    return client.anon('POST', AuthRoutes.DEVICE_INTENT_STATUS, { intentId, verifier })
  }

  /** 主进程直连摘要：无 cookie / 无 x-device-id / 无 AT / 不签名（未登录客户端也不要 Authorization） */
  async function summaryWithoutDeviceIdentity(
    intentId: string,
    challenge: string,
  ): Promise<ServerE2eHttpResponse> {
    return intentWeb.request({
      method: 'POST',
      path: AuthRoutes.DEVICE_INTENT_SUMMARY,
      body: { intentId, challenge },
      headers: { 'x-client-type': ClientType.ADMIN_DESKTOP },
      sign: false,
      sendCookies: false,
      captureCookies: false,
    })
  }

  beforeAll(async () => {
    pg = await createHarnessPgClient()
    redis = await createHarnessRedisClient()

    // root 操作者（设置刷新 / admin-web 负路径）+ 本轮专属 admin 确认端；不复用其它 spec 的会话
    actor = await createFullChainActor({ identity, pg, redis })

    // 设置快照（seed 里本来没有 app_setting 行）→ 落最小配置行 → 打开
    // QR / deviceLogin / 邮箱 OTP 新用户注册 / app 密码；afterAll 按快照还原。
    const snapshot = await pg.query<{ setting_key: string; setting_value: string }>(
      'SELECT setting_key, setting_value FROM app_setting WHERE setting_key = ANY($1::text[])',
      [SETTING_KEYS],
    )
    settingsSnapshot = new Map(snapshot.rows.map((row) => [row.setting_key, row.setting_value]))

    for (const seed of SETTING_SEEDS) {
      await pg.query(
        `INSERT INTO app_setting (setting_name, setting_key, setting_value, setting_type)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (setting_key) DO NOTHING`,
        [seed.name, seed.key, seed.value, seed.type],
      )
    }

    await applySettingValues({
      'app.auth.qrcode': '1',
      'app.auth.deviceLogin': '1',
      'app.auth.email': EMAIL_SETTING_VALUE,
      'app.auth.password': PASSWORD_SETTING_VALUE,
    })

    // 三个匿名 Web 设备（各自的 DEVICE_ID / CAP / 签名握手）：
    // qrWeb 只跑 QR，intentWeb 只跑 device intent，otherWeb 只做「另一台设备」。
    qrWeb = await createClient()
    intentWeb = await createClient()
    otherWeb = await createClient()

    // 确认端：root 的 admin-desktop 会话（可信设备 + refresh → mfaVerified）
    desktop = await createClient()
    await desktop.loginWithOpaque({
      userName: actor.confirmerUserName,
      password: actor.confirmerPassword,
      clientTypeHeader: ClientType.ADMIN_DESKTOP,
    })
    await trustDevice(desktop, actor.confirmerUserId)
    await desktop.refresh()

    // app realm 用户：真实 OTP send → Redis 验证码 → verify（miniapp，无 cookie）
    appSession = await loginAppUserWithOtp({
      identity,
      redis,
      identifier: `se2e-app-${identity.runId.slice(-8)}@example.com`,
      forwardedFor: nextMiniAppForwardedFor(),
    })

    summaryPublicKey = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: identity.desktopSummaryPublicKey },
      format: 'jwk',
    })
  })

  afterAll(async () => {
    try {
      if (settingsSnapshot !== undefined) {
        await restoreSettings()
      }
    } finally {
      await actor?.restore().catch(() => undefined)
      await pg?.end().catch(() => undefined)
      await redis?.quit().catch(() => undefined)
    }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // QR 扫码登录
  // ═══════════════════════════════════════════════════════════════════════════

  describe('qr 扫码登录（admin-web 创建 / admin-desktop 确认）', () => {
    it('create → scan → confirm → status → exchange；确认端无 AT/RT；重复兑换 40052', async () => {
      const created = await createQrTicket(qrWeb)
      expect(created.ticket).toMatch(/^[\w-]{40,}$/)
      expect(created.qrPayload).toBe(`walnut-admin://auth/qr#t=${created.ticket}`)
      expect(created.matchCode).toMatch(/^\d{6}$/)
      expect(created.reused).toBe(false)

      const desktopTokensBefore = desktop.authTokens?.accessToken

      const scanned = await scanQr(created.ticket!)
      expect(scanned.data?.state).toBe('ATTACHED')
      expect(scanned.data?.matchCode).toBe(created.matchCode)
      expect(scanned.data?.origin).toMatch(/^https?:\/\//)
      expect(scanned.data?.account.userNameMasked).toContain('*')
      expectNoSessionMaterial(scanned.data, 'qr scan')

      const attached = await qrStatus(qrWeb, created.ticket!)
      expectOk(attached, 'qr status ATTACHED')
      expect((attached.body as Envelope<IQrStatusData>).data?.state).toBe('ATTACHED')
      expectNoSessionMaterial((attached.body as Envelope<IQrStatusData>).data, 'qr status')

      const confirmed = await confirmQr(created.ticket!)
      expect(confirmed.data?.state).toBe('APPROVED')
      expectNoSessionMaterial(confirmed.data, 'qr confirm')

      const approved = await qrStatus(qrWeb, created.ticket!)
      const approvedBody = approved.body as Envelope<IQrStatusData>
      expect(approvedBody.code).toBe(20000)
      expect(approvedBody.data?.state).toBe('APPROVED')
      expect(approvedBody.data?.approved?.userNameMasked).toBe(maskOf(actor.confirmerUserName))
      expectNoSessionMaterial(approvedBody.data, 'qr status approved')

      const exchangedResponse = await exchangeQr(qrWeb, created.ticket!)
      const exchanged = expectOk(exchangedResponse, 'qr exchange').data as IQrExchangeData
      expect(typeof exchanged.accessToken).toBe('string')
      expect(typeof exchanged.sessionKey).toBe('string')
      expect(exchanged.clientType).toBe(ClientType.ADMIN_WEB)
      // 浏览器端 RT 只走 HttpOnly cookie，不在 body
      expect(exchanged.refreshToken).toBeUndefined()
      expect(qrWeb.hasCookie(WalnutAdminConstCookieKeys.RT_JTI)).toBe(true)

      const claims = ServerE2eApiClient.decodeAccessToken(exchanged.accessToken ?? '')
      expect(claims.realm).toBe('admin')
      expect(claims.ct).toBe(ClientType.ADMIN_WEB)
      expect(typeof claims.sid).toBe('string')

      // 确认端（admin-desktop）的会话完全没变，也没有拿到新 token
      expect(desktop.authTokens?.accessToken).toBe(desktopTokensBefore)

      // 重复兑换：票已 CONSUMED → 40052
      expectCode(
        await exchangeQr(qrWeb, created.ticket!),
        WalnutAdminConstAppResponseCode.QR_TICKET_STATE_CONFLICT,
        'duplicate exchange',
      )
    })

    it('未知票据 40050 / 过期兑换 40051 / 其它 Web 设备兑换 40056', async () => {
      expectCode(
        await qrStatus(qrWeb, 'never-issued-ticket'),
        WalnutAdminConstAppResponseCode.QR_TICKET_INVALID,
        'unknown ticket status',
      )

      // 过期：把票记录的 expiresAt 推到过去（真实 Redis 状态机键，不 mock）
      const expired = await createQrTicket(qrWeb)
      await scanQr(expired.ticket!)
      await confirmQr(expired.ticket!)
      await patchIntentState(expired.ticket!, { expiresAt: Date.now() - 1_000 })
      expectCode(
        await exchangeQr(qrWeb, expired.ticket!),
        WalnutAdminConstAppResponseCode.QR_TICKET_EXPIRED,
        'expired exchange',
      )

      // Web device 不匹配：另一台已握手的 Web 设备不能兑换
      const mismatch = await createQrTicket(qrWeb)
      await scanQr(mismatch.ticket!)
      await confirmQr(mismatch.ticket!)
      expectCode(
        await exchangeQr(otherWeb, mismatch.ticket!),
        WalnutAdminConstAppResponseCode.QR_EXCHANGE_DEVICE_MISMATCH,
        'exchange from another web device',
      )
      // 原设备取消收尾，避免活跃票残留
      expectOk(
        await qrWeb.anon('POST', AuthRoutes.QR_CANCEL, { ticket: mismatch.ticket! }),
        'cleanup cancel',
      )
    })

    it.skipIf(!IS_ALL)(
      'app realm token 打 scan / confirm → 40122（准入层拒绝，票保持 PENDING）',
      async () => {
        const created = await createQrTicket(qrWeb)

        expectCode(
          await appSession.client.signed('POST', AuthRoutes.QR_SCAN, { ticket: created.ticket }),
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
          'app realm scan',
        )
        expectCode(
          await appSession.client.signed('POST', AuthRoutes.QR_CONFIRM, {
            ticket: created.ticket,
            decision: 'approve',
          }),
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
          'app realm confirm',
        )

        const current = await qrStatus(qrWeb, created.ticket!)
        expect((current.body as Envelope<IQrStatusData>).data?.state).toBe('PENDING')

        expectOk(
          await qrWeb.anon('POST', AuthRoutes.QR_CANCEL, { ticket: created.ticket! }),
          'cleanup cancel',
        )
      },
    )

    it('qrcode=0：create → 50301；恢复后同一设备可再建票', async () => {
      await applySettingValues({ 'app.auth.qrcode': '0' })
      try {
        expectCode(
          await qrWeb.anon('POST', AuthRoutes.QR_TICKET, { replace: true }),
          WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
          'qrcode=0 ticket',
        )
      } finally {
        await applySettingValues({ 'app.auth.qrcode': '1' })
      }

      const restored = await createQrTicket(qrWeb)
      expect(restored.ticket).toMatch(/^[\w-]{40,}$/)
    })
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // 桌面设备密钥
  // ═══════════════════════════════════════════════════════════════════════════

  describe('device key（注册 / 列表 / 轮换 / 吊销）', () => {
    it('注册 → 列表 → 同设备 active 冲突 40066 / 非法材料 40065', async () => {
      rotatedKey = newDeviceKeyMaterial()

      const registered = await desktop.root('POST', AuthRoutes.DEVICE_KEY, {
        keyId: rotatedKey.keyId,
        publicKey: rotatedKey.publicKey,
        alg: 'ed25519',
        deviceLabel: 't2-full-chain',
      })
      const metadata = expectOk(registered, 'device key register').data as IDeviceKeyMetadataData
      expect(metadata.keyId).toBe(rotatedKey.keyId)
      expect(metadata.deviceId).toBe(desktop.serverDeviceId)
      expect(metadata.alg).toBe('ed25519')
      expect(metadata.status).toBe('active')

      const listed = await desktop.root('GET', AuthRoutes.DEVICE_KEY_LIST)
      const listData = expectOk(listed, 'device key list').data as IDeviceKeyListData
      expect(listData.items.map((item) => item.keyId)).toContain(rotatedKey.keyId)

      // 同设备已有 active → 40066（换 key 走轮换）
      const conflicting = newDeviceKeyMaterial()
      expectCode(
        await desktop.root('POST', AuthRoutes.DEVICE_KEY, {
          keyId: conflicting.keyId,
          publicKey: conflicting.publicKey,
          alg: 'ed25519',
        }),
        WalnutAdminConstAppResponseCode.DEVICE_KEY_CONFLICT,
        'same-device active conflict',
      )

      // 非法算法 / 公钥与 keyId 不一致 → 40065
      expectCode(
        await desktop.root('POST', AuthRoutes.DEVICE_KEY, {
          keyId: conflicting.keyId,
          publicKey: conflicting.publicKey,
          alg: 'rsa',
        }),
        WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
        'invalid alg',
      )
      expectCode(
        await desktop.root('POST', AuthRoutes.DEVICE_KEY, {
          keyId: 'a'.repeat(16),
          publicKey: conflicting.publicKey,
          alg: 'ed25519',
        }),
        WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
        'keyId/publicKey mismatch',
      )
    })

    it('轮换（旧 rotated / 新 active）→ 吊销（幂等、不复活）→ 列表', async () => {
      activeKey = newDeviceKeyMaterial()

      const rotated = await desktop.root('POST', AuthRoutes.DEVICE_KEY_ROTATE, {
        oldKeyId: rotatedKey.keyId,
        keyId: activeKey.keyId,
        publicKey: activeKey.publicKey,
        alg: 'ed25519',
        deviceLabel: 't2-full-chain-rotated',
      })
      const rotatedData = expectOk(rotated, 'device key rotate').data as {
        previousKeyId: string
        key: IDeviceKeyMetadataData
      }
      expect(rotatedData.previousKeyId).toBe(rotatedKey.keyId)
      expect(rotatedData.key.keyId).toBe(activeKey.keyId)
      expect(rotatedData.key.status).toBe('active')

      // 已 rotated 的 key 不能再次轮换 / 也不能验签（40066 / 40065 各在各自层）
      expectCode(
        await desktop.root('POST', AuthRoutes.DEVICE_KEY_ROTATE, {
          oldKeyId: rotatedKey.keyId,
          keyId: newDeviceKeyMaterial().keyId,
          publicKey: newDeviceKeyMaterial().publicKey,
          alg: 'ed25519',
        }),
        WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
        'rotate old rotated key (keyId mismatch)',
      )

      const revoked = await desktop.root('POST', AuthRoutes.DEVICE_KEY_REVOKE, {
        keyId: rotatedKey.keyId,
      })
      const revokedData = expectOk(revoked, 'device key revoke').data as {
        keyId: string
        status: string
        revokedNow: boolean
      }
      expect(revokedData.status).toBe('revoked')
      expect(revokedData.revokedNow).toBe(true)

      const replayed = await desktop.root('POST', AuthRoutes.DEVICE_KEY_REVOKE, {
        keyId: rotatedKey.keyId,
      })
      const replayData = expectOk(replayed, 'device key revoke replay').data as {
        status: string
        revokedNow: boolean
      }
      expect(replayData.status).toBe('revoked')
      expect(replayData.revokedNow).toBe(false)

      const listed = await desktop.root('GET', AuthRoutes.DEVICE_KEY_LIST)
      const listData = expectOk(listed, 'device key list after revoke').data as IDeviceKeyListData
      const byKeyId = new Map(listData.items.map((item) => [item.keyId, item]))
      expect(byKeyId.get(activeKey.keyId)?.status).toBe('active')
      expect(byKeyId.get(rotatedKey.keyId)?.status).toBe('revoked')
    })

    it.skipIf(!IS_ALL)(
      'admin-web 调 device-key → 40122（设备密钥只给 admin-desktop）',
      async () => {
        expectCode(
          await actor.rootClient.root('GET', AuthRoutes.DEVICE_KEY_LIST),
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
          'admin-web device key list',
        )
        expectCode(
          await actor.rootClient.root('POST', AuthRoutes.DEVICE_KEY, {
            keyId: newDeviceKeyMaterial().keyId,
            publicKey: newDeviceKeyMaterial().publicKey,
            alg: 'ed25519',
          }),
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
          'admin-web device key register',
        )
      },
    )

    it('deviceLogin=0：设备密钥端点 → 50301；恢复后可用', async () => {
      await applySettingValues({ 'app.auth.deviceLogin': '0' })
      try {
        expectCode(
          await desktop.root('GET', AuthRoutes.DEVICE_KEY_LIST),
          WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
          'deviceLogin=0 list',
        )
      } finally {
        await applySettingValues({ 'app.auth.deviceLogin': '1' })
      }

      expectOk(await desktop.root('GET', AuthRoutes.DEVICE_KEY_LIST), 'device key list restored')
    })
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // 本机桌面端一键登录（device intent）
  // ═══════════════════════════════════════════════════════════════════════════

  describe('device intent（create → summary → attach → approve → claim）', () => {
    it('summary：无 cookie / 无 x-device-id 的主进程直连 → 200 + 可验签', async () => {
      const created = await createIntent(intentWeb)

      const response = await summaryWithoutDeviceIdentity(created.intentId!, created.challenge)
      // 方法级 DeviceFree 是这条用例的回归点：被 DeviceGuard 40605 拦住必须硬红，
      // 不能用 skip 把整条用例藏起来（否则 DeviceFree 回归时套件仍然全绿）。
      expect(
        codeOf(response),
        `summary 不得被设备校验拦成 40605（body=${JSON.stringify(response.body)}）`,
      ).not.toBe(40605)

      const data = expectOk(response, 'device summary without device identity')
        .data as IDeviceSummaryData
      expect(data.v).toBe(DESKTOP_SUMMARY_VERSION)
      expect(data.intentId).toBe(created.intentId)
      expect(data.challenge).toBe(created.challenge)
      expect(data.matchCode).toBe(created.matchCode)
      expect(Object.keys(data).sort()).toEqual([...SUMMARY_PAYLOAD_KEYS].sort())
      expect(data).not.toHaveProperty('confirmer')
      expect(JSON.stringify(data)).not.toContain('userNameMasked')
      verifySummary(data, 'summary without device identity')
      expectNoSessionMaterial(data, 'device summary')
      expect(JSON.stringify(data)).not.toContain(created.verifier!)
    })

    it('主链：create → PENDING → detail → summary → attach → summary(字段一致、无账号) → approve → claim → Web AT/RT；确认端无 token', async () => {
      const created = await createIntent(intentWeb)
      expect(created.challenge.length).toBeGreaterThan(30)
      expect(created.verifier!.length).toBeGreaterThan(30)

      const pending = await deviceStatus(intentWeb, created.intentId!, created.verifier!)
      const pendingBody = expectOk(pending, 'device status PENDING').data as IDeviceStatusData
      expect(pendingBody.state).toBe('PENDING')

      // 未批准时 claim 是 200 PENDING（轮询），不是错误、也不签发 token
      const pendingClaim = await claimIntent(intentWeb, created.intentId!, created.verifier!)
      const pendingClaimBody = expectOk(pendingClaim, 'device claim PENDING')
        .data as IDeviceClaimData
      expect(pendingClaimBody.state).toBe('PENDING')
      expectNoSessionMaterial(pendingClaimBody, 'device claim pending')

      const detail = await desktop.root('POST', AuthRoutes.DEVICE_INTENT_DETAIL, {
        intentId: created.intentId,
      })
      const detailData = expectOk(detail, 'device detail').data as {
        state: string
        matchCode: string
        web: { origin: string; uaLabel: string; region: string | null }
        account: { userNameMasked: string }
      }
      expect(detailData.state).toBe('PENDING')
      expect(detailData.matchCode).toBe(created.matchCode)
      expect(detailData.web.origin).toMatch(/^https?:\/\//)
      expect(detailData.web.uaLabel.length).toBeGreaterThan(0)
      expect(detailData.account.userNameMasked).toBe(maskOf(actor.confirmerUserName))
      expectNoSessionMaterial(detailData, 'device detail')

      const summaryBeforeResponse = await summaryWithoutDeviceIdentity(
        created.intentId!,
        created.challenge,
      )
      const summaryBefore = expectOk(summaryBeforeResponse, 'device summary before attach')
        .data as IDeviceSummaryData
      expect(Object.keys(summaryBefore).sort()).toEqual([...SUMMARY_PAYLOAD_KEYS].sort())
      expect(JSON.stringify(summaryBefore)).not.toContain('userNameMasked')

      const attached = await attachIntent(created.intentId!, created.challenge)
      expect(attached.data?.state).toBe('ATTACHED')
      expectNoSessionMaterial(attached.data, 'device attach')

      // attach 只影响状态机（approve 需要）；匿名摘要字段不因 attach 变化，也不含账号。
      const summaryResponse = await summaryWithoutDeviceIdentity(
        created.intentId!,
        created.challenge,
      )
      expect(
        codeOf(summaryResponse),
        `summary 不得被设备校验拦成 40605（body=${JSON.stringify(summaryResponse.body)}）`,
      ).not.toBe(40605)
      const summaryData = expectOk(summaryResponse, 'device summary after attach')
        .data as IDeviceSummaryData
      expect(summaryData).toEqual(summaryBefore)
      expect(Object.keys(summaryData).sort()).toEqual([...SUMMARY_PAYLOAD_KEYS].sort())
      expect(summaryData).not.toHaveProperty('confirmer')
      expect(JSON.stringify(summaryData)).not.toContain('userNameMasked')
      verifySummary(summaryData, 'summary after attach')

      const approved = await approveIntent({
        intentId: created.intentId!,
        challenge: created.challenge,
      })
      expect(approved.data?.state).toBe('APPROVED')
      expectNoSessionMaterial(approved.data, 'device approve')

      const approvedStatus = await deviceStatus(intentWeb, created.intentId!, created.verifier!)
      const approvedStatusBody = expectOk(approvedStatus, 'device status APPROVED')
        .data as IDeviceStatusData
      expect(approvedStatusBody.state).toBe('APPROVED')
      expect(typeof approvedStatusBody.approvedAt).toBe('number')

      const claimedResponse = await claimIntent(intentWeb, created.intentId!, created.verifier!)
      const claimed = expectOk(claimedResponse, 'device claim CLAIMED').data as IDeviceClaimData
      expect(claimed.state).toBe('CLAIMED')
      expect(typeof claimed.accessToken).toBe('string')
      expect(typeof claimed.sessionKey).toBe('string')
      expect(claimed.clientType).toBe(ClientType.ADMIN_WEB)
      expect(claimed.refreshToken).toBeUndefined()
      expect(intentWeb.hasCookie(WalnutAdminConstCookieKeys.RT_JTI)).toBe(true)

      const claims = ServerE2eApiClient.decodeAccessToken(claimed.accessToken ?? '')
      expect(claims.realm).toBe('admin')
      expect(claims.ct).toBe(ClientType.ADMIN_WEB)

      // 重复 claim：票已 CONSUMED → 40062
      expectCode(
        await claimIntent(intentWeb, created.intentId!, created.verifier!),
        WalnutAdminConstAppResponseCode.DEVICE_INTENT_STATE_CONFLICT,
        'duplicate claim',
      )
    })

    it('40060：未知 intent / verifier 不匹配统一（不区分原因）', async () => {
      const unknownId = `never-issued-${Date.now()}`
      expectCode(
        await deviceStatus(intentWeb, unknownId, 'never-issued-verifier'),
        WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
        'unknown status',
      )
      expectCode(
        await claimIntent(intentWeb, unknownId, 'never-issued-verifier'),
        WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
        'unknown claim',
      )

      const created = await createIntent(intentWeb)
      expectCode(
        await deviceStatus(intentWeb, created.intentId!, 'wrong-verifier'),
        WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
        'status verifier mismatch',
      )
      expectCode(
        await claimIntent(intentWeb, created.intentId!, 'wrong-verifier'),
        WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
        'claim verifier mismatch',
      )
    })

    it('40061：过期 intent 的 status 回 EXPIRED；attach 明确 40061', async () => {
      const expired = await createIntent(intentWeb)
      await patchIntentState(expired.intentId!, { expiresAt: Date.now() - 1_000 })
      // status 是轮询面：过期收敛成 state=EXPIRED（20000），不抛错；细分错误码在确认端操作上
      const statusBody = expectOk(
        await deviceStatus(intentWeb, expired.intentId!, expired.verifier!),
        'expired status',
      ).data as IDeviceStatusData
      expect(statusBody.state).toBe('EXPIRED')

      const expiredAttach = await createIntent(intentWeb)
      await patchIntentState(expiredAttach.intentId!, {
        attachDeadline: Date.now() - 1_000,
      })
      expectCode(
        await desktop.root('POST', AuthRoutes.DEVICE_INTENT_ATTACH, {
          intentId: expiredAttach.intentId,
          challenge: expiredAttach.challenge,
        }),
        WalnutAdminConstAppResponseCode.DEVICE_INTENT_EXPIRED,
        'expired attach',
      )
    })

    it('40064/40065：错误签名 / issuedAt 越窗 / 未注册 key / 已吊销 key', async () => {
      const created = await createIntent(intentWeb)
      await attachIntent(created.intentId!, created.challenge)

      const otherKey = newDeviceKeyMaterial()
      // 未注册 key（keyId 不属于本设备 active）→ 40065
      expectCode(
        await desktop.root('POST', AuthRoutes.DEVICE_INTENT_APPROVE, {
          intentId: created.intentId,
          challenge: created.challenge,
          decision: 'approve',
          keyId: otherKey.keyId,
          signature: signDecision(otherKey.privateKey, {
            intentId: created.intentId!,
            challenge: created.challenge,
            decision: 'approve',
            issuedAt: Date.now(),
          }),
          issuedAt: Date.now(),
        }),
        WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
        'approve unregistered key',
      )

      // 已吊销的 key → 40065
      expectCode(
        await desktop.root('POST', AuthRoutes.DEVICE_INTENT_APPROVE, {
          intentId: created.intentId,
          challenge: created.challenge,
          decision: 'approve',
          keyId: rotatedKey.keyId,
          signature: signDecision(rotatedKey.privateKey, {
            intentId: created.intentId!,
            challenge: created.challenge,
            decision: 'approve',
            issuedAt: Date.now(),
          }),
          issuedAt: Date.now(),
        }),
        WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
        'approve revoked key',
      )

      // 已注册 key + 错误签名 → 40064
      expectCode(
        await desktop.root('POST', AuthRoutes.DEVICE_INTENT_APPROVE, {
          intentId: created.intentId,
          challenge: created.challenge,
          decision: 'approve',
          keyId: activeKey.keyId,
          signature: signDecision(otherKey.privateKey, {
            intentId: created.intentId!,
            challenge: created.challenge,
            decision: 'approve',
            issuedAt: Date.now(),
          }),
          issuedAt: Date.now(),
        }),
        WalnutAdminConstAppResponseCode.DEVICE_SIGNATURE_INVALID,
        'approve wrong signature',
      )

      // issuedAt 越窗（>60s）→ 40064
      expectCode(
        await desktop.root('POST', AuthRoutes.DEVICE_INTENT_APPROVE, {
          intentId: created.intentId,
          challenge: created.challenge,
          decision: 'approve',
          keyId: activeKey.keyId,
          signature: signDecision(activeKey.privateKey, {
            intentId: created.intentId!,
            challenge: created.challenge,
            decision: 'approve',
            issuedAt: Date.now() - 61_000,
          }),
          issuedAt: Date.now() - 61_000,
        }),
        WalnutAdminConstAppResponseCode.DEVICE_SIGNATURE_INVALID,
        'approve issuedAt out of window',
      )

      // 失败尝试不改变票状态；最终用 active key 正常批准（不 claim，避免与主链的会话冲突）
      const stillAttached = await deviceStatus(intentWeb, created.intentId!, created.verifier!)
      expect((stillAttached.body as Envelope<IDeviceStatusData>).data?.state).toBe('ATTACHED')

      const approved = await approveIntent({
        intentId: created.intentId!,
        challenge: created.challenge,
      })
      expect(approved.data?.state).toBe('APPROVED')
    })
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // app realm（miniapp OTP）+ 密码交叉断言
  // ═══════════════════════════════════════════════════════════════════════════

  describe('app realm（真实 OTP 登录 / 跨 realm / refresh 一致性）', () => {
    it('miniapp OTP 登录：/auth/permissions、/system/user/me/profile → 20000', async () => {
      const permissions = await appSession.client.signed('GET', '/auth/permissions')
      expect(miniAppCodeOf(permissions)).toBe(20000)

      const profile = await appSession.client.signed('GET', '/system/user/me/profile')
      expect(miniAppCodeOf(profile)).toBe(20000)
      expect((profile.body as Envelope).code).toBe(20000)
    })

    it.skipIf(!IS_ALL)(
      'app AT 打 admin 端点 /system/user/list → 40122（端点 realm metadata）',
      async () => {
        expectCode(
          await appSession.client.signed('POST', '/system/user/list', {}),
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
          'app AT user list',
        )
      },
    )

    it('app RT 用 admin-web 声明 refresh → 40121（RT 行权威，不轮换）', async () => {
      // 声明 admin-web 的刷新入口要求 CAP：现场跑一次真实 challenge / redeem，
      // 才能从 CAP guard 走到 refresh 一致性判定（不伪造 token、也不复用已消费的 token）。
      const capPair = await acquireFreshCapCookie()

      const response = await appSession.client.anon('POST', AuthRoutes.REFRESH, undefined, {
        'x-client-type': ClientType.ADMIN_WEB,
        'x-refresh-token': appSession.refreshToken,
        cookie: capPair,
      })
      expectCode(
        response,
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
        'app RT refresh declared admin-web',
      )
    })

    it('跨 realm：admin 用户标识走 miniapp OTP → 40137（不建新用户）', async () => {
      // 先真实 OTP 建一个 app 用户，再把它翻成 admin realm（身份 / 用户行都是真实数据）
      const crossIdentifier = `se2e-cross-${identity.runId.slice(-8)}@example.com`
      const crossSession = await loginAppUserWithOtp({
        identity,
        redis,
        identifier: crossIdentifier,
        forwardedFor: nextMiniAppForwardedFor(),
      })
      expect(crossSession.userId).toBeTruthy()

      await pg.query("UPDATE sys_user SET realm = 'admin', updated_at = now() WHERE id = $1", [
        crossSession.userId,
      ])

      try {
        await clearOtpAbuseKeys(redis, identity)
        const loginClient = await createMiniApp()
        const code = await sendOtpCode({
          client: loginClient,
          redis,
          identity,
          identifier: crossIdentifier,
          key: `AUTH:VERIFY_CODE:visitor:login:${crossIdentifier}`,
        })
        const verify = await loginClient.anon('POST', '/auth/otp/verify', {
          type: 'email',
          identifier: crossIdentifier,
          verifyCode: code,
          clientType: 'miniapp',
        })
        expectCode(
          verify,
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
          'cross realm otp verify',
        )
      } finally {
        await pg.query("UPDATE sys_user SET realm = 'app', updated_at = now() WHERE id = $1", [
          crossSession.userId,
        ])
      }
    })

    it('app 密码交叉：密码登录 AT 打 admin 端点 40122 / app 自助 20000', async () => {
      // reauth OTP → set password → password login（最小能力，不重跑 b4 全链）
      await clearOtpAbuseKeys(redis, identity)
      const reauthSend = await appSession.client.signed(
        'POST',
        '/auth/app/password/reauth/otp/send',
        { type: 'email' },
      )
      expect(miniAppCodeOf(reauthSend)).toBe(20000)

      const reauthCode = await readVerifyCode(
        redis,
        identity,
        `AUTH:VERIFY_CODE:${appSession.userId}:reauth:${appSession.identifier}`,
      )
      const reauthVerify = await appSession.client.signed(
        'POST',
        '/auth/app/password/reauth/otp/verify',
        { type: 'email', verifyCode: reauthCode },
      )
      const reauthBody = reauthVerify.body as Envelope<{ reauthToken?: string }>
      expect(reauthBody.code).toBe(20000)
      expect(typeof reauthBody.data?.reauthToken).toBe('string')

      const set = await appSession.client.signed('POST', '/auth/app/password/set', {
        password: APP_PASSWORD,
        reauthToken: reauthBody.data?.reauthToken,
      })
      expect(miniAppCodeOf(set)).toBe(20000)

      // 改密会让旧 AT 失效；用新口令重新登录拿 app 会话
      const passwordClient = await createMiniApp()
      const login = await passwordClient.anon('POST', '/auth/app/password/login', {
        type: 'email',
        identifier: appSession.identifier,
        password: APP_PASSWORD,
      })
      const loginBody = login.body as Envelope<{
        accessToken?: string
        refreshToken?: string
        sessionKey?: string
      }>
      expect(loginBody.code).toBe(20000)
      expect(typeof loginBody.data?.accessToken).toBe('string')
      expect(typeof loginBody.data?.refreshToken).toBe('string')
      expect(typeof loginBody.data?.sessionKey).toBe('string')

      passwordClient.setSession({
        accessToken: loginBody.data?.accessToken ?? '',
        refreshToken: loginBody.data?.refreshToken ?? '',
        sessionKey: loginBody.data?.sessionKey ?? '',
      })
      await passwordClient.issueSignKey()

      const claims = ServerE2eApiClient.decodeAccessToken(loginBody.data?.accessToken ?? '')
      expect(claims.realm).toBe('app')
      expect(claims.ct).toBe(ClientType.MINIAPP)

      expect(miniAppCodeOf(await passwordClient.signed('GET', '/auth/permissions'))).toBe(20000)
      expect(miniAppCodeOf(await passwordClient.signed('GET', '/system/user/me/profile'))).toBe(
        20000,
      )

      passwordSession = {
        client: passwordClient,
        accessToken: loginBody.data?.accessToken ?? '',
        refreshToken: loginBody.data?.refreshToken ?? '',
        sessionKey: loginBody.data?.sessionKey ?? '',
      }
    })

    it.skipIf(!IS_ALL)('app 密码 AT 打 admin 端点 /system/user/list → 40122', async () => {
      expect(passwordSession, '前置密码登录用例必须已写入会话').not.toBeNull()
      expectCode(
        await passwordSession!.client.signed('POST', '/system/user/list', {}),
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
        'password app AT user list',
      )
    })
  })
})
