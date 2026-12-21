import type { Browser, Page, Route } from '@playwright/test'
/**
 * Round13 后续③ · 剩余 21 个 UI 码：QR / 设备一键登录 inline、会话终态 banner、40605 自愈失败。
 * 真实 Policy Center PATCH 临时打开 QR / deviceLogin 后恢复；`injected-response` 只替换响应壳，
 * request → error-presentation → 页面状态机 / 路由全为应用自身；40605 走真实 deviceReset 自愈回落。
 * 运行：cd apps\e2e; $env:E2E_MEDIA_CAPTURE='1'; node scripts/run.ts --project=media tests/media/round13-media-final.spec.ts
 * 输出：`verification-artifacts/.../media/raw/web/capture-log-final.json` + 新 PNG。
 * LINK: apps/docs/src/zh-CN/content/errors/evidence.md
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  openDevice,
  resolveDeviceId,
  trackDevice,
  uniqueLocalIp,
} from '../../lib/device-fixtures.ts'
import { WalnutProtocolClient } from '../../lib/protocol/client.ts'
import { loginViaUI, navigateInApp, solveCapWidget } from '../../lib/ui.ts'
import { E2E_ROOT, readCredentials, REPO_ROOT } from '../../scripts/env.ts'
import { expect, test } from '../fixtures.ts'
import { overridePolicyFamily } from '../journey/journey-support.ts'

const OUT_DIR = path.resolve(
  E2E_ROOT,
  '../../verification-artifacts/2026-12-22-round13/media/raw/web',
)
const LOG_FILE = path.join(OUT_DIR, 'capture-log-final.json')

interface CaptureEvent {
  step: string
  kind: 'screenshot' | 'envelope' | 'ui-text' | 'note' | 'socket'
  file?: string
  code?: number
  msg?: string
  meta?: Record<string, unknown>
  source?: 'real' | 'injected-response' | 'page-render'
  text?: string
  note?: string
}

const events: CaptureEvent[] = []
let currentLogFile = LOG_FILE
/** 每个用例写自己的 capture-log（失败会重启 worker，模块级 events 会丢；分开写避免互相覆盖） */
function useLog(name: string): void {
  currentLogFile = path.join(OUT_DIR, `capture-log-final-${name}.json`)
  events.length = 0
  flushLog()
}
function flushLog(): void {
  mkdirSync(OUT_DIR, { recursive: true })
  writeFileSync(
    currentLogFile,
    `${JSON.stringify({ schema: 'round13-media-capture-v2', events }, null, 2)}\n`,
  )
}

async function shot(page: Page, name: string): Promise<void> {
  const file = path.join(OUT_DIR, `${name}.png`)
  mkdirSync(path.dirname(file), { recursive: true })
  await page.screenshot({ path: file, animations: 'disabled' })
  events.push({ step: name, kind: 'screenshot', file: `${name}.png` })
  flushLog()
}

function note(step: string, text: string): void {
  events.push({ step, kind: 'note', note: text })
  flushLog()
}

/** 服务端 zh_CN canonical 文案（注入响应用的 msg 与服务端真实返回同源） */
const RESPONSE_MSG = JSON.parse(
  readFileSync(path.join(REPO_ROOT, 'apps/server/apps/api/src/i18n/zh_CN/response.json'), 'utf8'),
) as Record<string, string>

interface Injection {
  code: number
  msg: string
  meta?: Record<string, unknown>
}

/** `page.route` 注入的 canonical 错误壳：只替换响应，UI 链路（request/error-presentation/页面）全是应用自身。 */
function errorEnvelope(injection: Injection): string {
  return JSON.stringify({
    data: null,
    code: injection.code,
    msg: injection.msg,
    ...(injection.meta === undefined ? {} : { meta: injection.meta }),
    requestId: 'round13-media-final',
  })
}

async function routeEnvelope(
  page: Page,
  suffix: string,
  get: () => Injection | null,
): Promise<void> {
  await page.route(
    (url) => url.pathname.endsWith(suffix),
    async (route: Route) => {
      const injection = get()
      if (injection === null) {
        await route.continue()
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: errorEnvelope(injection),
      })
    },
  )
}

/** `root`（凭据文件的 admin/root 账号）+ 真实 TOTP；用于 Policy Center 的 ADMIN_CRITICAL step-up 写。 */
async function createRootClient(): Promise<WalnutProtocolClient> {
  const credentials = readCredentials()
  const client = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
  await client.bootstrap()
  trackDevice(client.deviceId)
  await client.login(credentials.userName, credentials.password)
  await client.verifyTotpForDevice(credentials.totpSecret)
  return client
}

async function waitBootSignSettled(page: Page): Promise<void> {
  const input = page.locator('[data-testid="login-username"]').first()
  // 启动 sign 步骤偶发 40012 RSA pub key race（历史日志 web-run-2 亦出现）→ 应用显示「应用启动失败」；
  // 此时重新加载即可恢复，不是产品逻辑失败。最多重试 2 次，仍失败才抛错。
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const failed = page.getByText('应用启动失败').first()
    await Promise.race([
      input.waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {}),
      failed.waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {}),
    ])
    if (await input.isVisible().catch(() => false)) break
    events.push({
      step: 'auth-boot-retry',
      kind: 'note',
      note: `应用启动失败（第 ${attempt + 1} 次）→ 重新加载 /auth（启动 sign 步骤 40012 时序抖动）`,
    })
    flushLog()
    await page.reload()
    await page.waitForTimeout(1500)
    if (attempt === 2) {
      throw new Error('[round13-media-final] /auth 启动失败：sign 步骤连续 3 次超时')
    }
  }
  for (let i = 0; i < 14; i += 1) {
    if (
      await page
        .locator('cap-widget')
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      await solveCapWidget(page, { timeoutMs: 60_000 })
      await page.waitForTimeout(1500)
      return
    }
    await page.waitForTimeout(500)
    if (i >= 4) return
  }
}

interface SocketCaptureState {
  connected: boolean
  forceQuit: boolean
  forceQuitPayload: string | null
  errors: string[]
}

/**
 * 监听**真实** socket.io 连接（无 stub / 无阻断）：控制台生命周期日志 + `force:quit` 帧。
 * 帧只保留事件名与 strategy（不落 token / 认证载荷 / 其他事件）。
 */
function watchRealSocket(page: Page): SocketCaptureState {
  const state: SocketCaptureState = {
    connected: false,
    forceQuit: false,
    forceQuitPayload: null,
    errors: [],
  }
  page.on('console', (message) => {
    const text = message.text()
    if (text.includes('[Socket] Connected')) state.connected = true
    if (text.includes('[Socket] Connection error')) state.errors.push(text.slice(0, 200))
  })
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/socket')) return
    ws.on('framereceived', (frame) => {
      const payload =
        typeof frame.payload === 'string' ? frame.payload : frame.payload.toString('utf8')
      if (!payload.includes('force:quit')) return
      const strategy = /"strategy"\s*:\s*"([\w-]+)"/.exec(payload)?.[1] ?? 'unknown'
      state.forceQuit = true
      state.forceQuitPayload = `force:quit strategy=${strategy}`
    })
  })
  return state
}

/** 新设备 + 真实 UI 登录（boot 失败自动重载一次；登录后登记设备给清理 fixture）。 */
async function loginRootSession(browser: Browser, options: { onPage?: (page: Page) => void } = {}) {
  const session = await openDevice(browser, '/auth')
  options.onPage?.(session.page)
  await waitBootSignSettled(session.page)
  await loginViaUI(session.page)
  session.deviceId = await resolveDeviceId(session.page)
  trackDevice(session.deviceId)
  return session
}

/** 当前可见页面文案（脱敏白名单：只截 UI 文案，不含 URL 参数 / token） */
async function visibleText(page: Page): Promise<string> {
  return (
    (await page
      .locator('#app')
      .textContent()
      .catch(() => '')) ?? ''
  )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600)
}

/**
 * 等某个真实请求的「最终」统一壳。首访某些请求会先发 v3 签名 → 服务端 `40129 v3_disabled`
 * → 客户端自动回退 v2 重试；只取第一响应会把 40129 当成结果（旧 capture-log 即如此，报告已注明）。
 */
async function waitForFinalEnvelope(
  page: Page,
  suffix: string,
  method: string,
): Promise<{ code?: number }> {
  const predicate = (response: {
    url: () => string
    request: () => { method: () => string }
  }): boolean => response.url().endsWith(suffix) && response.request().method() === method
  let response = await page.waitForResponse(predicate, { timeout: 20_000 })
  let body = (await response.json()) as { code?: number }
  if (body.code === 40129) {
    response = await page.waitForResponse(predicate, { timeout: 20_000 })
    body = (await response.json()) as { code?: number }
  }
  return body
}

/** QR 登录（发起端）轮询错误：只有 40050/40051/40052 会渲染为页面错误态；其余由确认页承接。 */
const QR_LOGIN_STATUS_CASES: Array<{ code: number; expected: string | null; file: string }> = [
  { code: 40050, expected: '二维码无效，请刷新', file: 'errors/40050-qr-login-invalid' },
  { code: 40051, expected: null, file: 'errors/40051-qr-login-expired' },
  {
    code: 40052,
    expected: '二维码状态已变化，请刷新',
    file: 'errors/40052-qr-login-state-conflict',
  },
]

/** QR 确认页（Web 已登录确认端）scan 错误：40050–40057 全部映射成页内 error alert。 */
const QR_CONFIRM_CASES: Array<{ code: number; expected: string; file: string }> = [
  {
    code: 40050,
    expected: '票据无效或已过期，请重新扫码',
    file: 'errors/40050-qr-confirm-invalid',
  },
  { code: 40051, expected: '票据已过期，请重新扫码', file: 'errors/40051-qr-confirm-expired' },
  {
    code: 40052,
    expected: '票据状态已变化，请重新扫码',
    file: 'errors/40052-qr-confirm-state-conflict',
  },
  {
    code: 40053,
    expected: '票据状态已变化，请重新扫码',
    file: 'errors/40053-qr-confirm-already-scanned',
  },
  {
    code: 40054,
    expected: '当前账号与扫码账号不一致，请重新扫码',
    file: 'errors/40054-qr-confirm-scanner-mismatch',
  },
  {
    code: 40055,
    expected: '票据无效或已过期，请重新扫码',
    file: 'errors/40055-qr-confirm-exchange-invalid',
  },
  {
    code: 40056,
    expected: '票据无效或已过期，请重新扫码',
    file: 'errors/40056-qr-confirm-device-mismatch',
  },
  {
    code: 40057,
    expected: '操作过于频繁，请稍后再试',
    file: 'errors/40057-qr-confirm-rate-limited',
  },
]

/** 设备一键登录（claim 终态）：40060–40063 + 40109 走真实 create 票据后的 claim 错误 → 页面内联错误态。 */
const DEVICE_CLAIM_CASES: Array<{ code: number; expected: string; file: string }> = [
  { code: 40060, expected: '登录请求无效，请重新发起', file: 'errors/40060-device-login-invalid' },
  {
    code: 40061,
    expected: '登录请求已过期，请重新发起',
    file: 'errors/40061-device-login-expired',
  },
  {
    code: 40062,
    expected: '桌面端已拒绝，或登录请求已失效，请重新发起',
    file: 'errors/40062-device-login-state-conflict',
  },
  {
    code: 40063,
    expected: '该请求已被其它桌面端处理',
    file: 'errors/40063-device-login-already-attached',
  },
  {
    code: 40109,
    expected: '该设备已有登录会话，请先退出或换账号',
    file: 'errors/40109-device-login-duplicate-auth',
  },
]

/**
 * 40064–40066 自然产生于桌面端设备密钥登记 / 确认签名（Electron 主进程），Web 发起端 `create` 的错误分支
 * 也走同一 `getDeviceLoginErrorMessageKey` → 页内 alert。这里对真实 `POST /auth/device/intent` 注入
 * canonical 错误壳（`injected-response`），采集 Web 端真实呈现；不声称是自然触发。
 */
const DEVICE_CREATE_CASES: Array<{ code: number; expected: string; file: string; label: string }> =
  [
    {
      code: 40064,
      expected: '桌面端确认签名无效，请重新确认',
      file: 'errors/40064-device-login-signature-invalid',
      label: '设备确认签名无效',
    },
    {
      code: 40065,
      expected: '桌面端设备密钥无效，请重新登录桌面端',
      file: 'errors/40065-device-login-key-invalid',
      label: '设备密钥无效',
    },
    {
      code: 40066,
      expected: '桌面端设备密钥需要重新登记',
      file: 'errors/40066-device-login-key-conflict',
      label: '设备密钥需重新登记（40066 对账）',
    },
  ]

/** 会话终态 5 码：已登录会话下一次受保护请求被注入 canonical 终态码 → 清态 → 登录页一次性 banner。 */
const SESSION_END_CASES: Array<{
  code: number
  meta?: Record<string, unknown>
  title: string
  body: string
  file: string
  label: string
}> = [
  {
    code: 40109,
    title: '会话已结束',
    body: '已结束本设备旧会话，请重新登录。',
    file: 'errors/40109-duplicate-auth-login-notice',
    label: 'duplicateAuth',
  },
  {
    code: 40121,
    title: '会话已结束',
    body: '登录端与会话不匹配，请使用正确的客户端重新登录。',
    file: 'errors/40121-client-mismatch-login-notice',
    label: 'clientMismatch',
  },
  {
    code: 40123,
    title: '会话已结束',
    body: '会话已达到最长有效期，请重新登录。',
    file: 'errors/40123-absolute-expired-login-notice',
    label: 'absoluteExpired',
  },
  {
    code: 40124,
    title: '会话已结束',
    body: '检测到旧令牌重放，本会话已失效，请重新登录。',
    file: 'errors/40124-rt-reuse-login-notice',
    label: 'rtReuse',
  },
  {
    code: 40127,
    meta: { reason: 'key_state_revoked' },
    title: '会话已结束',
    body: '会话签名密钥已失效，请重新登录。',
    file: 'errors/40127-sign-key-revoked-login-notice',
    label: 'signKeyRevoked (reason=key_state_revoked)',
  },
]

test.describe('Round13 media final · 剩余 21 个 UI 码', { tag: '@media' }, () => {
  test('QR 扫码登录：真实开启 app.auth.qrcode → 二维码 tab + 轮询注入 40050/40051/40052', async ({
    browser,
  }) => {
    test.setTimeout(300_000)
    useLog('qr-login')
    const root = await createRootClient()
    const override = await overridePolicyFamily(
      root,
      'app.auth.qrcode',
      1,
      'round13 media: enable QR login for error-state capture',
    )
    const session = await openDevice(browser, '/auth')
    const page = session.page
    let statusInjection: Injection | null = null
    const failures: string[] = []
    try {
      await waitBootSignSettled(page)
      const tab = page.locator('.w-tabs-tab[data-name="QR"]')
      await expect(tab, '启用 app.auth.qrcode=1 后登录页应出现扫码登录 tab').toBeVisible({
        timeout: 20_000,
      })
      await routeEnvelope(page, '/auth/qr/status', () => statusInjection)
      const ticketResponse = waitForFinalEnvelope(page, '/auth/qr/ticket', 'POST')
      await tab.click()
      const ticketEnvelope = await ticketResponse
      await page
        .getByText('请使用 Walnut App 扫描二维码')
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      await page.waitForTimeout(800)
      events.push({
        step: 'qr-ticket-created',
        kind: 'envelope',
        code: ticketEnvelope.code,
        msg: RESPONSE_MSG['20000'],
        source: 'real',
      })
      flushLog()
      await shot(page, 'flows/qr-login/01-qr-tab-ready')
      note(
        'qr-login',
        `真实开启 app.auth.qrcode=1 → /auth 出现 QR tab；真实 POST /auth/qr/ticket 响应 code=${String(ticketEnvelope.code)}；二维码内容含一次性 ticket，不入 capture-log。`,
      )

      for (const [index, item] of QR_LOGIN_STATUS_CASES.entries()) {
        statusInjection = { code: item.code, msg: RESPONSE_MSG[String(item.code)] ?? '' }
        try {
          if (index > 0) {
            await page
              .locator('button')
              .filter({ hasText: '刷新二维码' })
              .first()
              .click({ timeout: 10_000 })
          }
          await page
            .getByText('二维码已过期')
            .first()
            .waitFor({ state: 'visible', timeout: 20_000 })
          if (item.expected !== null) {
            await page
              .getByText(item.expected)
              .first()
              .waitFor({ state: 'visible', timeout: 10_000 })
          }
          const text = await visibleText(page)
          events.push({
            step: `qr-login-${item.code}`,
            kind: 'ui-text',
            code: item.code,
            msg: RESPONSE_MSG[String(item.code)] ?? '',
            source: 'injected-response',
            text,
          })
          flushLog()
          await shot(page, item.file)
        } catch (error) {
          failures.push(
            `${item.code}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
          )
          events.push({
            step: `qr-login-${item.code}-FAILED`,
            kind: 'note',
            code: item.code,
            source: 'injected-response',
            note: error instanceof Error ? error.message.slice(0, 400) : String(error),
          })
          flushLog()
          await shot(page, `errors/qr-login-${item.code}-FAILED`).catch(() => {})
        }
      }
      note(
        'qr-login-status',
        `injected-response：真实 QR tab + 真实 ticket 后，对 POST /auth/qr/status 注入 canonical 错误壳；40050/40051/40052 映射为终端态 + inline 文案（${QR_LOGIN_STATUS_CASES.length - failures.length}/${QR_LOGIN_STATUS_CASES.length} 成功）。40053–40057 在发起端只是退避重试（无可见错误态），由 QR 确认页承接。失败：${failures.join(' | ') || '无'}`,
      )
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {})
      await session.context.close()
      await override.restore().catch((error: unknown) => {
        note(
          'qr-restore-failed',
          error instanceof Error ? error.message.slice(0, 300) : String(error),
        )
      })
    }
    expect(failures, `QR 登录错误态失败：${failures.join(' ; ')}`).toEqual([])
  })

  test('QR 确认页（Web 已登录）：scan 注入 40050–40057 → 页内 error alert', async ({ browser }) => {
    test.setTimeout(300_000)
    useLog('qr-confirm')
    const session = await loginRootSession(browser)
    const page = session.page
    let scanInjection: Injection | null = null
    const failures: string[] = []
    try {
      await routeEnvelope(page, '/auth/qr/scan', () => scanInjection)
      for (const item of QR_CONFIRM_CASES) {
        scanInjection = { code: item.code, msg: RESPONSE_MSG[String(item.code)] ?? '' }
        try {
          await page.goto(`/qr/confirm#t=round13-injected-ticket-${item.code}`)
          await page.reload()
          const alertText = page.getByText(item.expected).first()
          await alertText.waitFor({ state: 'visible', timeout: 30_000 })
          await page.waitForTimeout(400)
          const text = await visibleText(page)
          events.push({
            step: `qr-confirm-${item.code}`,
            kind: 'ui-text',
            code: item.code,
            msg: RESPONSE_MSG[String(item.code)] ?? '',
            source: 'injected-response',
            text,
          })
          flushLog()
          await shot(page, item.file)
        } catch (error) {
          failures.push(
            `${item.code}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
          )
          events.push({
            step: `qr-confirm-${item.code}-FAILED`,
            kind: 'note',
            code: item.code,
            source: 'injected-response',
            note: error instanceof Error ? error.message.slice(0, 400) : String(error),
          })
          flushLog()
          await shot(page, `errors/qr-confirm-${item.code}-FAILED`).catch(() => {})
        }
      }
      note(
        'qr-confirm',
        `injected-response：已登录 Web 会话直达 /qr/confirm#t=<ticket>，拦截真实 POST /auth/qr/scan 返回 canonical 错误壳；确认页 error alert 文案来自 qr.confirm.* i18n。${QR_CONFIRM_CASES.length - failures.length}/${QR_CONFIRM_CASES.length} 成功；失败：${failures.join(' | ') || '无'}`,
      )
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {})
      await session.context.close()
    }
    expect(failures, `QR 确认页错误态失败：${failures.join(' ; ')}`).toEqual([])
  })

  test('桌面一键登录：真实开启 app.auth.deviceLogin → 入口/等待态 + 注入 40060–40066/40109', async ({
    browser,
  }) => {
    test.setTimeout(420_000)
    useLog('device-login')
    const root = await createRootClient()
    const override = await overridePolicyFamily(
      root,
      'app.auth.deviceLogin',
      1,
      'round13 media: enable desktop one-click login for error-state capture',
    )
    const session = await openDevice(browser, '/auth')
    const page = session.page
    page.on('dialog', (dialog) => void dialog.dismiss())
    let claimInjection: Injection | null = null
    let createInjection: Injection | null = null
    const failures: string[] = []
    try {
      await waitBootSignSettled(page)
      const button = page.getByTestId('desktop-login-button')
      await expect(
        button,
        '启用 app.auth.deviceLogin=1 后登录页应出现本机桌面端登录入口',
      ).toBeVisible({
        timeout: 20_000,
      })
      await shot(page, 'flows/desktop-login/01-entry')
      await routeEnvelope(page, '/auth/device/intent/claim', () => claimInjection)
      await routeEnvelope(page, '/auth/device/intent', () => createInjection)

      const intentResponse = waitForFinalEnvelope(page, '/auth/device/intent', 'POST')
      await button.click()
      const intentEnvelopeBody = await intentResponse
      await page
        .locator('[data-testid="desktop-login-delivery"]')
        .first()
        .waitFor({ state: 'visible', timeout: 40_000 })
      await page.waitForTimeout(600)
      events.push({
        step: 'device-intent-created',
        kind: 'envelope',
        code: intentEnvelopeBody.code,
        msg: RESPONSE_MSG['20000'],
        source: 'real',
      })
      flushLog()
      await shot(page, 'flows/desktop-login/02-waiting')
      note(
        'device-login',
        `真实开启 app.auth.deviceLogin=1 → /auth 出现「使用本机桌面端登录」入口；点击后真实 POST /auth/device/intent code=${String(intentEnvelopeBody.code)}，页面进入等待确认态（matchCode/倒计时；深链 walnut-admin:// 由浏览器尝试唤起，不记 intent/verifier）。`,
      )

      // 40060–40063 + 40109：真实 create 成功 → 真实 claim 请求注入终态错误 → 页面内联错误态
      for (const [index, item] of DEVICE_CLAIM_CASES.entries()) {
        claimInjection = { code: item.code, msg: RESPONSE_MSG[String(item.code)] ?? '' }
        try {
          if (index === 0) {
            // 当前流程已进入 WAITING：等下一次真实 claim 轮询拿注入结果
          } else {
            await page
              .locator('button')
              .filter({ hasText: '重新发起' })
              .first()
              .click({ timeout: 10_000 })
          }
          await page.getByText(item.expected).first().waitFor({ state: 'visible', timeout: 40_000 })
          await page.waitForTimeout(400)
          const text = await visibleText(page)
          events.push({
            step: `device-login-${item.code}`,
            kind: 'ui-text',
            code: item.code,
            msg: RESPONSE_MSG[String(item.code)] ?? '',
            source: 'injected-response',
            text,
          })
          flushLog()
          await shot(page, item.file)
          if (item.code === 40109) {
            await expect(
              page.locator('button').filter({ hasText: '退出当前会话并重试' }).first(),
            ).toBeVisible({ timeout: 5_000 })
          }
        } catch (error) {
          failures.push(
            `${item.code}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
          )
          events.push({
            step: `device-login-${item.code}-FAILED`,
            kind: 'note',
            code: item.code,
            source: 'injected-response',
            note: error instanceof Error ? error.message.slice(0, 400) : String(error),
          })
          flushLog()
          await shot(page, `errors/device-login-${item.code}-FAILED`).catch(() => {})
        }
      }
      claimInjection = null

      // 40064–40066：对真实 create 请求注入 canonical 错误壳（Web 端同一 getDeviceLoginErrorMessageKey 呈现）
      for (const item of DEVICE_CREATE_CASES) {
        createInjection = { code: item.code, msg: RESPONSE_MSG[String(item.code)] ?? '' }
        try {
          await page
            .locator('button')
            .filter({ hasText: '重新发起' })
            .first()
            .click({ timeout: 10_000 })
          await page.getByText(item.expected).first().waitFor({ state: 'visible', timeout: 30_000 })
          await page.waitForTimeout(400)
          const text = await visibleText(page)
          events.push({
            step: `device-login-${item.code}`,
            kind: 'ui-text',
            code: item.code,
            msg: RESPONSE_MSG[String(item.code)] ?? '',
            source: 'injected-response',
            text,
          })
          flushLog()
          await shot(page, item.file)
        } catch (error) {
          failures.push(
            `${item.code}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
          )
          events.push({
            step: `device-login-${item.code}-FAILED`,
            kind: 'note',
            code: item.code,
            source: 'injected-response',
            note: error instanceof Error ? error.message.slice(0, 400) : String(error),
          })
          flushLog()
          await shot(page, `errors/device-login-${item.code}-FAILED`).catch(() => {})
        }
      }
      createInjection = null
      note(
        'device-login-errors',
        `injected-response：40060–40063/40109 在真实 create 后的真实 claim 请求上注入 canonical 错误壳 → 页面内联 alert（40109 另有退出当前会话出口）；40064–40066 对真实 POST /auth/device/intent 注入 canonical 错误壳 → 同一映射的页面内联 alert（自然产生方是桌面端密钥登记/确认签名；不声称自然触发）。失败：${failures.join(' | ') || '无'}`,
      )
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {})
      await session.context.close()
      await override.restore().catch((error: unknown) => {
        note(
          'device-restore-failed',
          error instanceof Error ? error.message.slice(0, 300) : String(error),
        )
      })
    }
    expect(failures, `桌面一键登录错误态失败：${failures.join(' ; ')}`).toEqual([])
  })

  test('会话终态 5 码（真实 socket，无 stub）：40109/40121 终态 revoke 后 FORCE_QUIT 不覆盖 code-specific banner', async ({
    browser,
  }) => {
    test.setTimeout(480_000)
    useLog('session-end')
    note(
      'socket-real',
      'F5 修复（57c853cb）后去 stub 重采：不 addInitScript 覆盖 WebSocket、不阻断 /socket/**。登录后等真实 socket.io 连接（[Socket] Connected）；40109/40121 终态 revoke 后由真实 socket 通道收到 FORCE_QUIT（记录 websocket force:quit 帧 + strategy），断言其不覆盖 code-specific 登录页 banner；40123/40124/40127 revoke=false，同真实 socket 口径复核。',
    )
    const failures: string[] = []
    for (const item of SESSION_END_CASES) {
      let socket: SocketCaptureState = {
        connected: false,
        forceQuit: false,
        forceQuitPayload: null,
        errors: [],
      }
      const session = await loginRootSession(browser, {
        onPage: (page) => {
          socket = watchRealSocket(page)
        },
      })
      const page = session.page
      const injection: Injection = {
        code: item.code,
        msg: RESPONSE_MSG[String(item.code)] ?? '',
        ...(item.meta === undefined ? {} : { meta: item.meta }),
      }
      try {
        await expect
          .poll(() => socket.connected, {
            timeout: 25_000,
            message: `${item.code}: 真实 socket 未连接（[Socket] Connected 未出现）`,
          })
          .toBe(true)
        await routeEnvelope(page, '/system/user/list', () => injection)
        await navigateInApp(page, '/system/user')
        await page.waitForURL((url) => url.pathname === '/auth', { timeout: 50_000 })
        const notice = page.getByTestId('login-notice')
        await expect(notice, `${item.code} 登录页应出现 login-notice`).toBeVisible({
          timeout: 25_000,
        })
        if (item.code === 40109 || item.code === 40121) {
          // 真实 socket 在线：revoke 触发服务端 kick → FORCE_QUIT 必达（旧 F5 症状的充要条件）
          await expect
            .poll(() => socket.forceQuit, {
              timeout: 25_000,
              message: `${item.code}: 真实 socket 未收到 force:quit 帧`,
            })
            .toBe(true)
          // 给 FORCE_QUIT 的 Signout(false) / notice 消费留出落定窗口；若仍被覆盖，banner 会变「已被强制下线」
          await page.waitForTimeout(1200)
        } else {
          await page.waitForTimeout(400)
        }
        const text = ((await notice.textContent()) ?? '').replace(/\s+/g, ' ').trim()
        await expect(notice, `${item.code} banner 标题`).toContainText(item.title, {
          timeout: 10_000,
        })
        await expect(notice, `${item.code} banner 正文`).toContainText(item.body, {
          timeout: 10_000,
        })
        if (item.code === 40109 || item.code === 40121) {
          await expect(
            notice,
            `${item.code} 不应被通用 forceQuitOnline 文案覆盖`,
          ).not.toContainText('已被强制下线')
        }
        await page.waitForTimeout(400)
        events.push({
          step: `session-end-${item.code}`,
          kind: 'ui-text',
          code: item.code,
          msg: injection.msg,
          meta: injection.meta,
          source: 'injected-response',
          text,
        })
        events.push({
          step: `socket-${item.code}`,
          kind: 'socket',
          code: item.code,
          source: 'injected-response',
          text: `url=${page.url()} | socket.connected=${String(socket.connected)} | forceQuit=${String(socket.forceQuit)} | frame=${socket.forceQuitPayload ?? 'none'} | errors=${socket.errors.join(' ; ') || 'none'} | notice=${text}`,
        })
        flushLog()
        await shot(page, item.file)
        note(
          `session-end-${item.code}`,
          `injected-response（socket 真实、无 stub）：已登录会话导航 /system/user，POST /system/user/list 返回 canonical ${item.code}${item.meta === undefined ? '' : ` + meta.reason=${String(item.meta.reason)}`} → 应用 request 终态清态 → onSessionExpired(${item.label}) → 登录页一次性 login-notice banner（${item.title} / ${item.body}）。真实 socket 连接=${String(socket.connected)}，force:quit=${String(socket.forceQuit)}（${socket.forceQuitPayload ?? 'none'}）。`,
        )
      } catch (error) {
        failures.push(
          `${item.code}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
        )
        events.push({
          step: `session-end-${item.code}-FAILED`,
          kind: 'note',
          code: item.code,
          source: 'injected-response',
          note: error instanceof Error ? error.message.slice(0, 500) : String(error),
        })
        flushLog()
        await shot(page, `errors/session-end-${item.code}-FAILED`).catch(() => {})
      } finally {
        await session.context.close()
      }
    }
    note(
      'session-end',
      `injected-response + 真实 socket.io（无 stub / 不阻断 /socket）：40109/40121/40123/40124/40127（40127 带 meta.reason=key_state_revoked 终态；rotation_in_progress 非终态由单测覆盖）→ 登录页 login-notice 原因 banner。40109/40121 的 force:quit 帧真实到达且未覆盖具体原因。成功 ${SESSION_END_CASES.length - failures.length}/${SESSION_END_CASES.length}；失败：${failures.join(' | ') || '无'}`,
    )
    expect(failures, `会话终态 banner 失败：${failures.join(' ; ')}`).toEqual([])
  })

  test('40605 自愈失败：列表 40605 + initial 失败 → 自愈回落 /not-allowed?type=device', async ({
    browser,
  }) => {
    test.setTimeout(240_000)
    useLog('40605')
    const session = await loginRootSession(browser)
    const page = session.page
    const listInjection: Injection = { code: 40605, msg: RESPONSE_MSG['40605'] ?? '' }
    const initialInjection: Injection = { code: 50301, msg: RESPONSE_MSG['50301'] ?? '' }
    try {
      await routeEnvelope(page, '/system/user/list', () => listInjection)
      await routeEnvelope(page, '/system/device/initial', () => initialInjection)
      await navigateInApp(page, '/system/user')
      await page.waitForURL(
        (url) => url.pathname === '/not-allowed' && url.searchParams.get('type') === 'device',
        { timeout: 50_000 },
      )
      const result = page.getByTestId('not-allowed-result')
      await expect(result).toBeVisible({ timeout: 20_000 })
      const text = ((await result.textContent()) ?? '').replace(/\s+/g, ' ').trim()
      await page.waitForTimeout(400)
      events.push({
        step: '40605-self-heal-fallback',
        kind: 'ui-text',
        code: 40605,
        msg: RESPONSE_MSG['40605'] ?? '',
        source: 'injected-response',
        text: `url=${page.url()} | ${text}`,
      })
      flushLog()
      await shot(page, 'errors/40605-not-allowed-device-self-heal-failed')
      note(
        '40605',
        'injected-response：POST /system/user/list 返回 canonical 40605 → 应用自己的 deviceReset 自愈重打 POST /system/device/initial（同注入 50301 使其失败）→ 自愈失败回落 onForbidden → 真实路由 /not-allowed?type=device。',
      )
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {})
      await session.context.close()
    }
  })
})

test.afterAll(() => {
  flushLog()
})
