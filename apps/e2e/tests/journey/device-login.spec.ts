import type { Browser, Dialog, Page, Request, Response } from '@playwright/test'
import type { KeyObject } from 'node:crypto'
import type { LoginableUser } from '../../lib/account-fixtures.ts'
import type { DeviceSession } from '../../lib/device-fixtures.ts'
import { Buffer } from 'node:buffer'
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import { createLoginableUser, deleteLoginableUser } from '../../lib/account-fixtures.ts'
import { openDevice, trackDevice, uniqueLocalIp } from '../../lib/device-fixtures.ts'
import {
  deleteAuthDeviceKeysForDevice,
  findRoleIdByName,
  readAppSettingValue,
  updateAppSettingValue,
  withPg,
} from '../../lib/pg.ts'
import { WalnutProtocolClient } from '../../lib/protocol/client.ts'
import {
  AppRoutes,
  AuthRoutes,
  ClientType,
  DESKTOP_APPROVE_SIGN_CONTEXT,
  DESKTOP_DEVICE_KEY_ALG,
  DESKTOP_SUMMARY_SIGN_CONTEXT,
  DESKTOP_SUMMARY_VERSION,
  Role,
  WalnutAdminConstAppResponseCode,
} from '../../lib/protocol/contract.ts'
import { rootClient } from '../../lib/protocol/root-client.ts'
import { SIGN_USER_AGENT } from '../../lib/protocol/sign.ts'
import { ServerSettingKey } from '../../lib/server-consts.ts'
import {
  CAP_WIDGET_SELECTOR,
  captureEnvelopes,
  expectSidebarRendered,
  markAppIntroSeen,
  solveCapWidget,
  verifyMfaIfPresent,
  waitForEnvelope,
} from '../../lib/ui.ts'
import {
  BACKEND_API_BASE,
  ensureDesktopSummaryKeyPair,
  RT_JTI_COOKIE_NAME,
  WEB_ORIGIN,
} from '../../scripts/env.ts'
import { expect, test } from '../fixtures.ts'

/**
 * D4a 本机桌面端一键登录 · 真实浏览器 e2e（Web 点击 → create → 轮询 claim → 登录成功）。
 *
 * 覆盖：登录页 `DesktopLoginButton` → 捕获 create（verifier 只在内存，不进日志 / 存储）→
 * 测试侧真实 admin-desktop 会话 + 临时 Ed25519 设备密钥走 detail / summary / attach / 签名
 * approve → Web claim 登录成功且不拿桌面 token；负向：deny → claim 40062 → 留在登录页并
 * 给出重试 / 降级入口。深链自定义协议在 Chromium 只看请求事件（不依赖 OS handler），
 * Electron 唤起与焦点留给人工。LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

interface Envelope<T = unknown> {
  code: number
  data?: T
  msg?: string
  meta?: Record<string, unknown>
}

interface DeviceIntentData {
  intentId: string | null
  challenge: string
  verifier: string | null
  expiresAt: number
  matchCode: string
  pollAfterMs: number
  reused: boolean
  version: number
}

interface DeviceDetailData {
  intentId: string
  state: string
  version: number
  expiresAt: number
  matchCode: string
  web: { origin: string; uaLabel: string; region: string | null }
  account: { userNameMasked: string }
}

interface DeviceAttachData {
  state: string
  version: number
  expiresAt: number
}

interface DeviceDecisionData {
  state: string
  version: number
}

interface DeviceSummaryData {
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

interface DeviceClaimData {
  state: string
  pollAfterMs?: number
  expiresAt?: number
  accessToken?: string
  sessionKey?: string
  clientType?: string
  refreshToken?: string
}

interface DeviceKeyMetadataData {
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

interface DeviceKeyMaterial {
  privateKey: KeyObject
  publicKey: string
  keyId: string
}

interface CapturedJsonResponse {
  status: number
  body: Envelope<unknown>
}

interface DesktopConfirmer {
  user: LoginableUser
  client: WalnutProtocolClient
  key: DeviceKeyMaterial
  totpSecret: string
}

const SUCCESS = WalnutAdminConstAppResponseCode.SUCCESS

/** 登录页「使用本机桌面端登录」按钮（zh-CN / en-US 文案兜底；locale 未加载时是 i18n key） */
const DESKTOP_LOGIN_BUTTON_TEXT =
  /使用本机桌面端登录|Sign in with this desktop app|device\.login\.button/
const ATTACHED_TEXT = /桌面端已收到请求|desktop app received|device\.login\.attached/i
const DENIED_TEXT = /桌面端已拒绝|no longer valid|device\.login\.stateConflict/i
const RETRY_BUTTON_TEXT = /重新发起|Try again|device\.login\.retry/i
const FALLBACK_BUTTON_TEXT = /改用密码|Use password or verification code|device\.login\.fallback/i

// verifier / token 只在测试内存：关闭 trace 避免失败报告夹带 create / claim 响应体
// （e2e 日志另有 redact.ts 的 `verifier` 规则兜底）
test.use({ trace: 'off' })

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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 只记录同源业务响应（POST 指定路径后缀）的 JSON 壳；不打印、不落盘 */
function collectJsonResponses(
  page: Page,
  pathSuffix: string,
): { entries: CapturedJsonResponse[]; stop: () => void } {
  const entries: CapturedJsonResponse[] = []

  const handler = (response: Response): void => {
    if (response.request().method() !== 'POST') {
      return
    }
    let pathname: string
    try {
      pathname = new URL(response.url()).pathname
    } catch {
      return
    }
    if (!pathname.endsWith(pathSuffix)) {
      return
    }

    void response
      .json()
      .then((body) => {
        entries.push({ status: response.status(), body: body as Envelope<unknown> })
      })
      .catch(() => {
        // 40116 等异常壳同样按 JSON 返回；解析失败只忽略本条，不掩盖真实断言
      })
  }

  page.on('response', handler)
  return { entries, stop: () => page.off('response', handler) }
}

function findCaptured<T>(
  entries: readonly CapturedJsonResponse[],
  predicate: (body: Envelope<T>) => boolean,
): Envelope<T> | undefined {
  for (const entry of entries) {
    const body = entry.body as Envelope<T>
    if (predicate(body)) {
      return body
    }
  }
  return undefined
}

async function waitForCaptured<T>(
  entries: readonly CapturedJsonResponse[],
  predicate: (body: Envelope<T>) => boolean,
  label: string,
  timeoutMs = 30_000,
): Promise<Envelope<T>> {
  const started = Date.now()
  for (;;) {
    const hit = findCaptured(entries, predicate)
    if (hit !== undefined) {
      return hit
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error(`[e2e/device-login] ${Math.round(timeoutMs / 1000)}s 内没等到 ${label} 响应`)
    }
    await delay(100)
  }
}

/**
 * 等 `POST /auth/device/intent` 成功壳；期间若浏览器弹出交互式 CAP（新设备 critical），
 * 点击 cap-widget 后拦截器会自动重放原请求。失败壳（非 40116/40117）立即返回由调用方断言。
 */
async function waitForDeviceIntentCreate(
  page: Page,
  entries: readonly CapturedJsonResponse[],
  timeoutMs = 60_000,
): Promise<Envelope<DeviceIntentData>> {
  const started = Date.now()
  let lastCapCheck = 0

  for (;;) {
    for (const entry of entries) {
      const body = entry.body as Envelope<DeviceIntentData>
      if (
        body.code === SUCCESS ||
        (body.code !== WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED &&
          body.code !== WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED)
      ) {
        return body
      }
    }

    if (Date.now() - lastCapCheck > 400) {
      lastCapCheck = Date.now()
      const widget = page.locator(CAP_WIDGET_SELECTOR).first()
      const visible = await widget.isVisible().catch(() => false)
      if (visible) {
        await solveCapWidget(page, { timeoutMs: 60_000 })
      }
    }

    if (Date.now() - started > timeoutMs) {
      throw new Error(
        `[e2e/device-login] POST /auth/device/intent 在 ${Math.round(timeoutMs / 1000)}s 内没有成功响应`,
      )
    }
    await delay(150)
  }
}

function expectNoSessionMaterial(data: unknown, label: string): void {
  const record = (data ?? {}) as Record<string, unknown>
  for (const key of ['accessToken', 'refreshToken', 'sessionKey', 'token']) {
    expect(record[key] == null, `${label} 不得返回 ${key}`).toBe(true)
  }
}

function maskOf(userName: string): string {
  if (userName.length <= 2) {
    return `${userName[0]}*`
  }
  return `${userName[0]}${'*'.repeat(userName.length - 2)}${userName[userName.length - 1]}`
}

function newDeviceKeyMaterial(): DeviceKeyMaterial {
  const pair = generateKeyPairSync('ed25519')
  const jwk = pair.publicKey.export({ format: 'jwk' }) as { x?: string }
  const publicKey = jwk.x ?? ''
  if (publicKey === '') {
    throw new Error('[e2e/device-login] 生成 Ed25519 设备密钥失败：JWK 缺 x')
  }
  const keyId = createHash('sha256')
    .update(Buffer.from(publicKey, 'base64url'))
    .digest('base64url')
    .slice(0, 16)
  return { privateKey: pair.privateKey, publicKey, keyId }
}

function signDecision(
  privateKey: KeyObject,
  input: {
    intentId: string
    challenge: string
    decision: 'approve' | 'deny'
    issuedAt: number
  },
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

function verifySummarySignature(data: DeviceSummaryData, publicKeyBase64Url: string): void {
  const payload = {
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
  const publicKey = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: publicKeyBase64Url },
    format: 'jwk',
  })
  expect(
    verify(null, Buffer.from(text, 'utf8'), publicKey, Buffer.from(data.sig, 'base64url')),
    'summary 的 Ed25519 签名应能被本轮测试栈公钥验证',
  ).toBe(true)
}

/** 桌面主进程形态的摘要请求：无 cookie / 无 AT / 不签名，只声明 admin-desktop */
async function fetchDeviceSummary(
  intentId: string,
  challenge: string,
): Promise<Envelope<DeviceSummaryData>> {
  const response = await fetch(`${BACKEND_API_BASE}${AuthRoutes.DEVICE_INTENT_SUMMARY}`, {
    method: 'POST',
    headers: {
      'user-agent': SIGN_USER_AGENT,
      'content-type': 'application/json',
      'x-client-type': ClientType.ADMIN_DESKTOP,
    },
    body: JSON.stringify({ intentId, challenge }),
  })
  return (await response.json()) as Envelope<DeviceSummaryData>
}

function decodeJwtPayload(accessToken: string): Record<string, unknown> {
  const segment = accessToken.split('.')[1]
  if (segment === undefined || segment === '') {
    throw new Error('[e2e/device-login] accessToken 不是三段 JWT')
  }
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as Record<string, unknown>
}

/** 开启 `app.auth.deviceLogin=1` 并刷新服务端缓存；restore 幂等（失败不掩盖断言） */
async function enableDeviceLoginSetting(
  root: WalnutProtocolClient,
): Promise<{ restore: () => Promise<void> }> {
  const settingKey = ServerSettingKey.APP_AUTH_DEVICE_LOGIN
  const original = await withPg((pg) => readAppSettingValue(pg, settingKey))
  if (original === null) {
    throw new Error(`[e2e/device-login] app_setting 缺 ${settingKey} 行（seed 应包含）`)
  }

  let restored = false
  const restore = async (): Promise<void> => {
    if (restored) {
      return
    }
    restored = true
    await withPg((pg) => updateAppSettingValue(pg, settingKey, original))
    await root.root('POST', AppRoutes.SETTING_CACHE_REFRESH)
  }

  try {
    const updated = await withPg((pg) => updateAppSettingValue(pg, settingKey, '1'))
    expect(updated, `更新 ${settingKey} 应命中 1 行`).toBe(1)
    await root.root('POST', AppRoutes.SETTING_CACHE_REFRESH)
  } catch (error) {
    await restore().catch(() => {})
    throw error
  }

  return { restore }
}

/**
 * 真实桌面确认端：root 建一次性 admin 账号 → admin-desktop 会话 → 真实 TOTP 绑定
 * （mfa_setup / trusted / MFA verified 都走真实端点）→ 注册临时 Ed25519 设备密钥。
 */
async function createDesktopConfirmer(root: WalnutProtocolClient): Promise<DesktopConfirmer> {
  const roleId = await withPg((pg) => findRoleIdByName(pg, Role.ADMIN))
  const user = await createLoginableUser(root, { userNamePrefix: 'e2e-device-login', roleId })
  const client = new WalnutProtocolClient({ realIp: uniqueLocalIp() })

  try {
    await client.bootstrap()
    trackDevice(client.deviceId)
    await client.login(user.userName, user.password, { clientType: ClientType.ADMIN_DESKTOP })
    const totpSecret = await client.bindTotp()

    const key = newDeviceKeyMaterial()
    const metadata = await client.root<DeviceKeyMetadataData>('POST', AuthRoutes.DEVICE_KEY, {
      keyId: key.keyId,
      publicKey: key.publicKey,
      alg: DESKTOP_DEVICE_KEY_ALG,
      deviceLabel: 'e2e-device-login',
    })
    expect(metadata.keyId).toBe(key.keyId)
    expect(metadata.deviceId).toBe(client.deviceId)
    expect(metadata.alg).toBe(DESKTOP_DEVICE_KEY_ALG)
    expect(metadata.status).toBe('active')

    return { user, client, key, totpSecret }
  } catch (error) {
    await cleanupDesktopConfirmer({ user, client }).catch(() => {})
    throw error
  }
}

/** 清理确认端：`auth_device_key` 无 FK 必须先删；用户硬删（设备行由 auto fixture 收） */
async function cleanupDesktopConfirmer(confirmer: {
  user: LoginableUser
  client: WalnutProtocolClient
}): Promise<void> {
  const deviceId = confirmer.client.deviceId
  if (deviceId !== '') {
    await withPg((pg) => deleteAuthDeviceKeysForDevice(pg, deviceId))
  }
  await deleteLoginableUser(confirmer.user)
}

async function openAuthPage(browser: Browser): Promise<DeviceSession> {
  const session = await openDevice(browser, '/auth')
  await markAppIntroSeen(session.page)

  const button = session.page.getByRole('button', { name: DESKTOP_LOGIN_BUTTON_TEXT })
  await expect(button, 'DesktopLoginButton 应在登录页可见').toBeVisible({ timeout: 30_000 })

  // 新设备的启动请求可能先弹出交互式 CAP；先解掉再点一键登录
  await solveCapWidget(session.page, { appearTimeoutMs: 4_000 })
  return session
}

/** 监听自定义协议深链请求 + 任何可能出现的浏览器弹窗（不依赖 OS 协议处理器） */
function watchDeepLinks(page: Page): { links: string[]; stop: () => void } {
  const links: string[] = []

  const onRequest = (request: Request): void => {
    if (request.url().startsWith('walnut-admin://')) {
      links.push(request.url())
    }
  }
  const onDialog = (dialog: Dialog): void => {
    void dialog.dismiss()
  }

  page.on('request', onRequest)
  page.on('dialog', onDialog)
  return {
    links,
    stop: () => {
      page.off('request', onRequest)
      page.off('dialog', onDialog)
    },
  }
}

async function clickAndReadIntent(
  page: Page,
  createCapture: { entries: CapturedJsonResponse[] },
): Promise<{
  intentId: string
  challenge: string
  verifier: string
  matchCode: string
}> {
  const button = page.getByRole('button', { name: DESKTOP_LOGIN_BUTTON_TEXT })
  await button.click()

  const envelope = await waitForDeviceIntentCreate(page, createCapture.entries)
  expect(envelope.code, `POST /auth/device/intent 应成功（code=${envelope.code}）`).toBe(SUCCESS)

  const data = envelope.data
  const intentId = data?.intentId
  const verifier = data?.verifier
  const challenge = data?.challenge
  if (
    data === undefined ||
    typeof intentId !== 'string' ||
    intentId === '' ||
    typeof verifier !== 'string' ||
    verifier === '' ||
    typeof challenge !== 'string' ||
    challenge === ''
  ) {
    throw new Error('[e2e/device-login] create 响应缺少 intentId / challenge / verifier')
  }

  expect(challenge.length).toBeGreaterThan(30)
  expect(verifier.length).toBeGreaterThan(30)
  expect(data.matchCode).toMatch(/^\d{6}$/)
  expect(data.reused).toBe(false)
  expect(data.pollAfterMs).toBeGreaterThan(0)
  expect(data.expiresAt).toBeGreaterThan(Date.now())
  expectNoSessionMaterial(data, 'device intent create')

  return {
    intentId,
    challenge,
    verifier,
    matchCode: data.matchCode,
  }
}

test.describe('本机桌面端一键登录（D4a 真实 e2e）', { tag: '@journey' }, () => {
  test('Web 点击一键登录 → 桌面确认端 detail/summary/attach/approve → 轮询 claim 登录成功，Web 不拿桌面 token', async ({
    browser,
  }) => {
    const root = await rootClient()
    const setting = await enableDeviceLoginSetting(root)
    let confirmer: DesktopConfirmer | null = null
    let session: DeviceSession | null = null
    let cleanupWatchers: (() => void) | null = null

    try {
      confirmer = await createDesktopConfirmer(root)
      const desktopAtBeforeApprove = confirmer.client.tokens?.accessToken ?? ''
      expect(desktopAtBeforeApprove, '桌面确认端应已拿到 admin-desktop 会话').not.toBe('')

      session = await openAuthPage(browser)
      const { page, context } = session
      const captured = captureEnvelopes(page)
      const createCapture = collectJsonResponses(page, AuthRoutes.DEVICE_INTENT)
      const claimCapture = collectJsonResponses(page, AuthRoutes.DEVICE_INTENT_CLAIM)
      const deepLinks = watchDeepLinks(page)
      cleanupWatchers = () => {
        captured.stop()
        createCapture.stop()
        claimCapture.stop()
        deepLinks.stop()
      }

      const intent = await clickAndReadIntent(page, createCapture)
      const { intentId, challenge, verifier, matchCode } = intent

      // UI 进入等待确认态（短码展示），且深链只带公开参数、不触发页面导航
      await expect(page.getByText(matchCode, { exact: true }).first()).toBeVisible({
        timeout: 15_000,
      })
      await expect.poll(() => deepLinks.links.length, { timeout: 10_000 }).toBeGreaterThan(0)
      const deepLink = deepLinks.links[0] ?? ''
      const deepLinkUrl = new URL(deepLink)
      expect(deepLinkUrl.protocol).toBe('walnut-admin:')
      expect(deepLinkUrl.host).toBe('auth')
      expect(deepLinkUrl.pathname).toBe('/device')
      expect(deepLinkUrl.searchParams.get('intent')).toBe(intentId)
      expect(deepLinkUrl.searchParams.get('challenge')).toBe(challenge)
      expect(deepLink.includes(verifier), '深链不得携带 verifier').toBe(false)
      expect(
        deepLink.includes(encodeURIComponent(verifier)),
        '深链不得携带 encodeURIComponent(verifier)',
      ).toBe(false)
      expect(new URL(page.url()).pathname, '深链不应把页面导航离开 /auth').toBe('/auth')

      // 浏览器轮询已开始（approved 前只能看到 PENDING / ATTACHED）
      const pendingClaim = await waitForCaptured<DeviceClaimData>(
        claimCapture.entries,
        (body) =>
          body.code === SUCCESS &&
          (body.data?.state === 'PENDING' || body.data?.state === 'ATTACHED'),
        'device claim 轮询 PENDING/ATTACHED',
        20_000,
      )
      expect(pendingClaim.data?.state).toMatch(/^(PENDING|ATTACHED)$/)
      expectNoSessionMaterial(pendingClaim.data, 'device claim pending')

      // 确认端 detail：展示服务器事实（站点 / UA / 短码 / 掩码账号），无会话材料
      const detail = await confirmer.client.root<DeviceDetailData>(
        'POST',
        AuthRoutes.DEVICE_INTENT_DETAIL,
        { intentId },
      )
      expect(detail.state).toBe('PENDING')
      expect(detail.matchCode).toBe(matchCode)
      expect(detail.web.origin).toMatch(/^https?:\/\//)
      expect(detail.web.uaLabel.length).toBeGreaterThan(0)
      expect(detail.account.userNameMasked).toBe(maskOf(confirmer.user.userName))
      expectNoSessionMaterial(detail, 'device detail')

      // 主进程直连摘要：服务端签名可被本轮测试公钥验签；不含账号 / verifier / token
      const summaryEnvelope = await fetchDeviceSummary(intentId, challenge)
      expect(summaryEnvelope.code).toBe(SUCCESS)
      const summary = summaryEnvelope.data
      if (summary === undefined) {
        throw new Error('[e2e/device-login] summary 响应缺少 data')
      }
      expect(summary.v).toBe(DESKTOP_SUMMARY_VERSION)
      expect(summary.intentId).toBe(intentId)
      expect(summary.challenge).toBe(challenge)
      expect(summary.matchCode).toBe(matchCode)
      expect(Object.keys(summary).sort()).toEqual([...SUMMARY_PAYLOAD_KEYS].sort())
      expect(summary).not.toHaveProperty('userNameMasked')
      expect(JSON.stringify(summary).includes(verifier), 'summary 不得包含 verifier').toBe(false)
      expectNoSessionMaterial(summary, 'device summary')
      verifySummarySignature(summary, ensureDesktopSummaryKeyPair().publicKey)

      // attach：绑定桌面会话；Web 端下一次 claim 看到 ATTACHED 并切到「请在桌面端确认」
      const attached = await confirmer.client.root<DeviceAttachData>(
        'POST',
        AuthRoutes.DEVICE_INTENT_ATTACH,
        { intentId, challenge },
      )
      expect(attached.state).toBe('ATTACHED')
      expectNoSessionMaterial(attached, 'device attach')

      const attachedClaim = await waitForCaptured<DeviceClaimData>(
        claimCapture.entries,
        (body) => body.code === SUCCESS && body.data?.state === 'ATTACHED',
        'device claim ATTACHED',
        20_000,
      )
      expect(attachedClaim.data?.state).toBe('ATTACHED')
      await expect(page.getByText(ATTACHED_TEXT).first()).toBeVisible({ timeout: 15_000 })

      // approve：Ed25519 设备私钥签名批准；确认端不拿 token、AT 不变
      const issuedAt = Date.now()
      const decision = await confirmer.client.root<DeviceDecisionData>(
        'POST',
        AuthRoutes.DEVICE_INTENT_APPROVE,
        {
          intentId,
          challenge,
          decision: 'approve',
          keyId: confirmer.key.keyId,
          signature: signDecision(confirmer.key.privateKey, {
            intentId,
            challenge,
            decision: 'approve',
            issuedAt,
          }),
          issuedAt,
        },
      )
      expect(decision.state).toBe('APPROVED')
      expectNoSessionMaterial(decision, 'device approve')
      expect(
        confirmer.client.tokens?.accessToken === desktopAtBeforeApprove,
        'approve 不应轮换桌面端 AT',
      ).toBe(true)

      // Web 轮询 claim 到 CLAIMED；随后应进入首页 / 权限接口
      const claimedEnvelope = await waitForCaptured<DeviceClaimData>(
        claimCapture.entries,
        (body) => body.code === SUCCESS && body.data?.state === 'CLAIMED',
        'device claim CLAIMED',
        30_000,
      )
      const claimed = claimedEnvelope.data
      if (claimed === undefined) {
        throw new Error('[e2e/device-login] claim CLAIMED 响应缺少 data')
      }
      expect(claimed.state).toBe('CLAIMED')
      expect(typeof claimed.accessToken).toBe('string')
      expect(typeof claimed.sessionKey).toBe('string')
      expect(claimed.clientType).toBe(ClientType.ADMIN_WEB)
      // 浏览器端 RT 只走 HttpOnly cookie，不在 body
      expect(claimed.refreshToken).toBeUndefined()

      await page.waitForURL((url) => url.pathname !== '/auth', { timeout: 30_000 })
      // 一次性 admin 账号已绑定 TOTP：新 Web 设备首次登录会走真实 MFA 验证页
      if (new URL(page.url()).pathname === '/mfa-verified') {
        const mfaVerified = await verifyMfaIfPresent(page, confirmer.totpSecret)
        expect(mfaVerified, '新设备用同一 TOTP 完成 Web 端 MFA 验证').toBe(true)
      }
      await page.waitForURL((url) => url.pathname !== '/auth' && url.pathname !== '/mfa-verified', {
        timeout: 40_000,
      })
      await expectSidebarRendered(page)
      await waitForEnvelope(
        captured.entries,
        (entry) => entry.url.includes(AuthRoutes.PERMISSIONS) && entry.code === SUCCESS,
        40_000,
      )
      expect(new URL(page.url()).pathname).not.toBe('/auth')

      // Web 只拿到自己的 admin-web 会话，不拿到桌面端 token / sessionKey
      const webAt = claimed.accessToken ?? ''
      const webSessionKey = claimed.sessionKey ?? ''
      const desktopTokens = confirmer.client.tokens
      if (desktopTokens === null) {
        throw new Error('[e2e/device-login] 桌面确认端 tokens 丢失')
      }
      const webClaims = decodeJwtPayload(webAt)
      const desktopClaims = decodeJwtPayload(desktopTokens.accessToken)
      expect(webClaims.realm).toBe('admin')
      expect(webClaims.ct).toBe(ClientType.ADMIN_WEB)
      expect(webClaims.userId).toBe(confirmer.user.userId)
      expect(desktopClaims.ct).toBe(ClientType.ADMIN_DESKTOP)
      expect(desktopClaims.userId).toBe(confirmer.user.userId)
      expect(webClaims.sid).not.toBe(desktopClaims.sid)
      expect(webAt !== desktopTokens.accessToken, 'Web AT 不得复用桌面端 AT').toBe(true)
      expect(webSessionKey !== desktopTokens.sessionKey, 'Web sessionKey 不得复用桌面端').toBe(true)
      const claimedJson = JSON.stringify(claimed)
      expect(claimedJson.includes(desktopTokens.accessToken), 'claim 响应不得含桌面端 AT').toBe(
        false,
      )
      expect(
        claimedJson.includes(desktopTokens.sessionKey),
        'claim 响应不得含桌面端 sessionKey',
      ).toBe(false)

      const cookies = await context.cookies(WEB_ORIGIN)
      const rtCookie = cookies.find((cookie) => cookie.name === RT_JTI_COOKIE_NAME)
      expect(rtCookie, 'claim 后 Web 端应有 RT_JTI HttpOnly cookie').toBeDefined()
      expect(rtCookie?.httpOnly).toBe(true)

      // verifier 只在测试内存 / create 响应里；页面 URL、DOM、history、storage 都不应出现
      const leaked = await page.evaluate((secret) => {
        const values: string[] = [window.location.href, document.documentElement.innerHTML]
        try {
          values.push(JSON.stringify(window.history.state))
        } catch {
          // history.state 读失败忽略（无状态）
        }
        for (let index = 0; index < window.localStorage.length; index += 1) {
          const key = window.localStorage.key(index)
          if (key !== null) {
            values.push(key, window.localStorage.getItem(key) ?? '')
          }
        }
        for (let index = 0; index < window.sessionStorage.length; index += 1) {
          const key = window.sessionStorage.key(index)
          if (key !== null) {
            values.push(key, window.sessionStorage.getItem(key) ?? '')
          }
        }
        return values.some((value) => value.includes(secret))
      }, verifier)
      expect(leaked, 'Web 端 URL / DOM / 存储不应出现 verifier').toBe(false)
    } finally {
      cleanupWatchers?.()
      await setting.restore().catch((error: unknown) => {
        console.warn(
          `[e2e/device-login] 恢复 deviceLogin 设置失败：${error instanceof Error ? error.message : String(error)}`,
        )
      })
      if (confirmer !== null) {
        await cleanupDesktopConfirmer(confirmer).catch((error: unknown) => {
          console.warn(
            `[e2e/device-login] 清理桌面确认端失败：${error instanceof Error ? error.message : String(error)}`,
          )
        })
      }
      if (session !== null) {
        await session.context.close().catch(() => {})
      }
    }
  })

  test('桌面端签名拒绝（deny）→ Web claim 40062 → 停在登录页并给出重试 / 降级入口，不签发会话', async ({
    browser,
  }) => {
    const root = await rootClient()
    const setting = await enableDeviceLoginSetting(root)
    let confirmer: DesktopConfirmer | null = null
    let session: DeviceSession | null = null
    let cleanupWatchers: (() => void) | null = null

    try {
      confirmer = await createDesktopConfirmer(root)
      session = await openAuthPage(browser)
      const { page, context } = session
      const captured = captureEnvelopes(page)
      const createCapture = collectJsonResponses(page, AuthRoutes.DEVICE_INTENT)
      const claimCapture = collectJsonResponses(page, AuthRoutes.DEVICE_INTENT_CLAIM)
      const deepLinks = watchDeepLinks(page)
      cleanupWatchers = () => {
        captured.stop()
        createCapture.stop()
        claimCapture.stop()
        deepLinks.stop()
      }

      const { intentId, challenge, verifier } = await clickAndReadIntent(page, createCapture)

      await waitForCaptured<DeviceClaimData>(
        claimCapture.entries,
        (body) =>
          body.code === SUCCESS &&
          (body.data?.state === 'PENDING' || body.data?.state === 'ATTACHED'),
        'device claim 轮询',
        20_000,
      )

      const detail = await confirmer.client.root<DeviceDetailData>(
        'POST',
        AuthRoutes.DEVICE_INTENT_DETAIL,
        { intentId },
      )
      expect(detail.state).toBe('PENDING')

      const attached = await confirmer.client.root<DeviceAttachData>(
        'POST',
        AuthRoutes.DEVICE_INTENT_ATTACH,
        { intentId, challenge },
      )
      expect(attached.state).toBe('ATTACHED')

      const issuedAt = Date.now()
      const denied = await confirmer.client.root<DeviceDecisionData>(
        'POST',
        AuthRoutes.DEVICE_INTENT_DENY,
        {
          intentId,
          challenge,
          decision: 'deny',
          keyId: confirmer.key.keyId,
          signature: signDecision(confirmer.key.privateKey, {
            intentId,
            challenge,
            decision: 'deny',
            issuedAt,
          }),
          issuedAt,
        },
      )
      expect(denied.state).toBe('DENIED')
      expectNoSessionMaterial(denied, 'device deny')

      const deniedClaim = await waitForCaptured<DeviceClaimData>(
        claimCapture.entries,
        (body) => body.code === WalnutAdminConstAppResponseCode.DEVICE_INTENT_STATE_CONFLICT,
        'device claim 40062（已拒绝）',
        30_000,
      )
      expect(deniedClaim.code).toBe(WalnutAdminConstAppResponseCode.DEVICE_INTENT_STATE_CONFLICT)
      expectNoSessionMaterial(deniedClaim.data, 'device claim denied')

      // UI 终态：警告提示 + 重新发起 / 改用密码降级入口；页面留在登录页
      await expect(page.getByText(DENIED_TEXT).first()).toBeVisible({ timeout: 15_000 })
      await expect(
        page.getByRole('button', { name: RETRY_BUTTON_TEXT }).first(),
        '拒绝后应提供重新发起入口',
      ).toBeVisible()
      await expect(
        page.getByRole('button', { name: FALLBACK_BUTTON_TEXT }).first(),
        '拒绝后应提供改用密码 / 验证码降级入口',
      ).toBeVisible()
      expect(new URL(page.url()).pathname).toBe('/auth')

      // 未签发会话：无 CLAIMED 响应、无 RT cookie、没有权限接口成功响应
      expect(
        findCaptured<DeviceClaimData>(
          claimCapture.entries,
          (body) => body.code === SUCCESS && body.data?.state === 'CLAIMED',
        ),
        '拒绝后不应出现 CLAIMED',
      ).toBeUndefined()
      const cookies = await context.cookies(WEB_ORIGIN)
      expect(cookies.some((cookie) => cookie.name === RT_JTI_COOKIE_NAME)).toBe(false)
      expect(
        captured.entries.some(
          (entry) => entry.url.includes(AuthRoutes.PERMISSIONS) && entry.code === SUCCESS,
        ),
        '拒绝后不应发出成功的 /auth/permissions',
      ).toBe(false)
      // 深链仍只带公开参数
      await expect.poll(() => deepLinks.links.length, { timeout: 10_000 }).toBeGreaterThan(0)
      expect(
        deepLinks.links.every((link) => !link.includes(verifier)),
        '拒绝路径的深链也不得携带 verifier',
      ).toBe(true)
    } finally {
      cleanupWatchers?.()
      await setting.restore().catch((error: unknown) => {
        console.warn(
          `[e2e/device-login] 恢复 deviceLogin 设置失败：${error instanceof Error ? error.message : String(error)}`,
        )
      })
      if (confirmer !== null) {
        await cleanupDesktopConfirmer(confirmer).catch((error: unknown) => {
          console.warn(
            `[e2e/device-login] 清理桌面确认端失败：${error instanceof Error ? error.message : String(error)}`,
          )
        })
      }
      if (session !== null) {
        await session.context.close().catch(() => {})
      }
    }
  })
})
