/**
 * Round19 · S09 跨端真实联动录制（Desktop 端策略 requireMfa → Mobile 40115）：
 * 左 Desktop（Electron 真窗口）developer A 在认证策略页开启 mobile-app.requireMfa（原因 + 40119 TOTP
 * → PATCH 20000），随后恢复继承；右 Android AVD app-user B（已绑 TOTP）。
 * 手机以“绑定 TOTP 前签发的 AT（mfaSetup=false）+ 服务端 live 快照 mfaSetup=true”会话：A 开启后
 * 点资料真实收到 40115 → 登录页 MFA 步骤 TOTP verify 20000 → 回首页 → 重试资料 20000；RT 不撤。
 * 前置：stage 后端 :3001、静态代理、AVD、Desktop/apps/admin dist-staging 已构建；录后策略必须恢复继承。
 * 安全边界：口令 / TOTP / token 不写入事件或日志；失败时 cleanup 经 root 真实 API 回滚测试端策略。
 * LINK: verification-artifacts/round19/recording/SCENARIO-LIST.md（S09）
 */
import type { ElectronApplication, Page } from '@playwright/test'
import type { ChildProcess } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { _electron as electron, expect } from '@playwright/test'
import { loginAs } from '../../lib/account-fixtures.ts'
import { flushTrackedDevices } from '../../lib/device-fixtures.ts'
import { withPg } from '../../lib/pg.ts'
import { rootClient } from '../../lib/protocol/root-client.ts'
import { freshTotpCode } from '../../lib/totp-step.ts'
import {
  captureEnvelopes,
  completeSensitiveVerifyWithTotp,
  loginViaUI,
  navigateInApp,
  waitForEnvelope,
} from '../../lib/ui.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s09-require-mfa')
const DESKTOP_RAW_DIR = path.join(OUT, 'desktop-raw')
const MOBILE_RAW_DIR = path.join(OUT, 'mobile-raw')
const SHOTS_DIR = path.join(OUT, 'screenshots')
const LOG_DIR = path.join(OUT, 'logs')
const ELECTRON_USER_DATA = path.join(OUT, 'electron-userdata')
const ACCOUNTS_PATH = path.join(REPO, 'verification-artifacts/round19/recording/accounts.json')

const ADB = path.join(
  process.env.ANDROID_HOME ?? 'C:/Users/tron/AppData/Local/walnut-android/sdk',
  'platform-tools',
  'adb.exe',
)
const FFMPEG = path.join(
  REPO,
  'verification-artifacts/2026-12-19-round5/video/tools/package/ffmpeg.exe',
)
const SERIAL = process.env.ANDROID_SERIAL ?? 'emulator-5554'
const CDP_PORT = 9222
const APP_ID = 'com.walnut.mobile'
const REMOTE_RECORDING = '/sdcard/r19-s09-require-mfa.mp4'
const POLICY_PATH = '/system/auth/policy/mobile-app'
const KEY = 'mobile-app'

interface StoredAccount {
  userName: string
  password: string
  userId: string
  roleId?: string
  totpSecret?: string
  [key: string]: unknown
}
const accounts = JSON.parse(readFileSync(ACCOUNTS_PATH, 'utf8')) as {
  s02: StoredAccount
  s09: StoredAccount
  [key: string]: unknown
}
const b = accounts.s02
const a = accounts.s09
function saveAccounts(): void {
  writeFileSync(ACCOUNTS_PATH, `${JSON.stringify(accounts, null, 2)}\n`, { encoding: 'utf8' })
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

interface TimelineEvent {
  at: string
  t: number
  event: string
  detail?: Record<string, unknown>
}
const timeline: TimelineEvent[] = []
const scriptStart = Date.now()
function mark(event: string, detail?: Record<string, unknown>): void {
  const t = Date.now()
  timeline.push({ at: new Date(t).toISOString(), t, event, ...(detail ? { detail } : {}) })
  writeFileSync(
    path.join(OUT, 'events.json'),
    `${JSON.stringify({ scriptStart, timeline }, null, 2)}\n`,
  )
  console.log(
    `[${((t - scriptStart) / 1000).toFixed(1).padStart(6)}s] ${event}${detail ? ` ${JSON.stringify(detail)}` : ''}`,
  )
}

function runAdb(args: string[], timeout = 60_000): string {
  const result = spawnSync(ADB, ['-s', SERIAL, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
  })
  if (result.status !== 0) {
    throw new Error(
      `adb ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').slice(0, 300)}`,
    )
  }
  return String(result.stdout ?? '')
}
function adbShell(command: string, timeout = 60_000): string {
  return runAdb(['shell', command], timeout)
}

/** WebView Chrome DevTools Protocol（adb forward + WebSocket）。 */
interface Cdp {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>
  evaluate: <T = unknown>(expression: string) => Promise<T>
  close: () => void
}
async function connectCdp(): Promise<{ cdp: Cdp; screenY: number }> {
  const targets = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()) as Array<{
    type?: string
    webSocketDebuggerUrl?: string
    description?: string
  }>
  const target = targets.find((item) => item.type === 'page')
  if (!target?.webSocketDebuggerUrl) throw new Error('no WebView page target on CDP port')
  let screenY = 128
  try {
    const desc = JSON.parse(target.description ?? '{}') as { screenY?: number }
    // 新开的 WebView 在首帧前可能把 screenY 报成 0；此时必须保留状态栏高度的回落值，
    // 否则 adb tap 会整体上移 128px、误点密码 tab 上方。
    if (typeof desc.screenY === 'number' && desc.screenY > 0) screenY = desc.screenY
  } catch {
    /* keep fallback */
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true })
    ws.addEventListener('error', () => reject(new Error('CDP websocket error')), { once: true })
  })
  let seq = 0
  const pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }
  >()
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data)) as {
      id?: number
      result?: Record<string, unknown>
      error?: unknown
    }
    if (message.id !== undefined && pending.has(message.id)) {
      const entry = pending.get(message.id)
      pending.delete(message.id)
      if (!entry) return
      if (message.error) entry.reject(new Error(JSON.stringify(message.error)))
      else entry.resolve(message.result ?? {})
    }
  })
  const send = (
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id)
          reject(new Error(`CDP timeout: ${method}`))
        }
      }, 30_000)
    })
  const evaluate = async <T = unknown>(expression: string): Promise<T> => {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    })
    if (result.exceptionDetails)
      throw new Error(`CDP evaluate exception: ${expression.slice(0, 80)}`)
    return ((result.result as { value?: unknown } | undefined)?.value ?? null) as T
  }
  return { cdp: { send, evaluate, close: () => ws.close() }, screenY }
}

interface MobileUiState {
  hash: string
  testids: string[]
  home: boolean
  profile: boolean
  login: boolean
  loginError: string
  deviceId: string
  dpr: number
}
async function mobileState(cdp: Cdp): Promise<MobileUiState> {
  return cdp.evaluate<MobileUiState>(`(() => ({
    hash: location.hash,
    testids: [...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')),
    home: !!document.querySelector('[data-testid=home-screen]'),
    profile: !!document.querySelector('[data-testid=profile-screen]'),
    login: !!document.querySelector('[data-testid=login-screen]'),
    loginError: (document.querySelector('[data-testid=login-error]')?.textContent || '').trim(),
    deviceId: localStorage.getItem('WALNUT_MOBILE_APP_DEVICE_ID') || '',
    dpr: window.devicePixelRatio,
  }))()`)
}
async function waitForMobile(
  cdp: Cdp,
  predicate: (state: MobileUiState) => boolean,
  timeoutMs: number,
  label: string,
): Promise<MobileUiState> {
  const started = Date.now()
  let last: MobileUiState | undefined
  while (Date.now() - started < timeoutMs) {
    try {
      last = await mobileState(cdp)
      if (predicate(last)) return last
    } catch {
      /* WebView 路由切换瞬间 */
    }
    await sleep(350)
  }
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last)?.slice(0, 400)}`)
}
async function tapMobile(
  cdp: Cdp,
  screenY: number,
  selector: string,
  label: string,
): Promise<void> {
  const rect = await cdp.evaluate<{
    x: number
    y: number
    w: number
    h: number
    dpr: number
  } | null>(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return null
    el.scrollIntoView({ block: 'center', inline: 'nearest' })
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height, dpr: window.devicePixelRatio }
  })()`)
  if (!rect) throw new Error(`mobile tap target missing: ${selector}`)
  await sleep(400)
  const x = Math.round((rect.x + rect.w / 2) * rect.dpr)
  const y = Math.round(screenY + (rect.y + rect.h / 2) * rect.dpr)
  mark('mobile.tap', { label, x, y })
  adbShell(`input tap ${x} ${y}`)
  await sleep(650)
}
async function typeIntoMobile(
  cdp: Cdp,
  screenY: number,
  selector: string,
  value: string,
  label: string,
): Promise<void> {
  await tapMobile(cdp, screenY, selector, label)
  await sleep(200)
  await cdp.send('Input.insertText', { text: value })
  await sleep(300)
  const length = await cdp.evaluate<number>(
    `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e ? e.value.length : -1 })()`,
  )
  if (length !== value.length) throw new Error(`mobile type mismatch for ${selector}: ${length}`)
}
function swipeMobile(x1: number, y1: number, x2: number, y2: number, durationMs = 400): void {
  adbShell(`input swipe ${x1} ${y1} ${x2} ${y2} ${durationMs}`)
}
async function screenshotMobile(name: string): Promise<number> {
  const result = spawnSync(ADB, ['-s', SERIAL, 'exec-out', 'screencap', '-p'], {
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  })
  if (result.status !== 0 || !Buffer.isBuffer(result.stdout) || result.stdout.length < 1000) {
    throw new Error(
      `mobile screencap failed: status=${result.status} bytes=${result.stdout?.length ?? 0}`,
    )
  }
  const local = path.join(SHOTS_DIR, `${name}.png`)
  writeFileSync(local, result.stdout)
  mark('mobile.screenshot', { name, bytes: result.stdout.length })
  return result.stdout.length
}
async function stopScreenrecord(child: ChildProcess): Promise<void> {
  try {
    adbShell('pkill -INT screenrecord')
  } catch {
    /* ignore */
  }
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null) return resolve()
    const timer = setTimeout(() => {
      child.kill()
      resolve()
    }, 12_000)
    child.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

interface NetEntry {
  at: number
  method: string
  url: string
  status: number
  code: number | null
  msg: string
}
/** 观测用 fetch tap：只记录 URL/业务码，不记录 token/body 内容。 */
async function installNetworkTap(cdp: Cdp): Promise<void> {
  await cdp.evaluate(`(() => {
    if (window.__s09Tap) return true
    const orig = window.fetch.bind(window)
    window.__s09Net = []
    window.fetch = async (...args) => {
      const req = args[0]
      const init = args[1] || {}
      const url = typeof req === 'string' ? req : (req && req.url) || ''
      const method = String(init.method || (typeof req !== 'string' && req && req.method) || 'GET').toUpperCase()
      const resp = await orig(...args)
      if (url.includes('/w/v1/')) {
        resp.clone().text().then((t) => {
          let j = null
          try { j = JSON.parse(t) } catch {}
          window.__s09Net.push({
            at: Date.now(), method, url, status: resp.status,
            code: j && typeof j.code === 'number' ? j.code : null,
            msg: j && typeof j.msg === 'string' ? j.msg : '',
          })
          if (window.__s09Net.length > 120) window.__s09Net.shift()
        }).catch(() => {})
      }
      return resp
    }
    window.__s09Tap = true
    return true
  })()`)
}
const resetNetworkTap = (cdp: Cdp) => cdp.evaluate('window.__s09Net = []')
const readNetworkTap = (cdp: Cdp) => cdp.evaluate<NetEntry[]>('window.__s09Net || []')
function apiPath(url: string): string {
  const i = url.indexOf('/w/v1/')
  return i >= 0 ? url.slice(i + 5) : url
}
async function waitForNetEntry(
  cdp: Cdp,
  predicate: (entry: NetEntry) => boolean,
  timeoutMs: number,
  label: string,
): Promise<NetEntry> {
  const started = Date.now()
  let last: NetEntry[] = []
  while (Date.now() - started < timeoutMs) {
    last = await readNetworkTap(cdp)
    const hit = last.find(predicate)
    if (hit !== undefined) return hit
    await sleep(250)
  }
  throw new Error(
    `timeout waiting for network entry ${label}; last=${JSON.stringify(last.slice(-8).map((e) => `${apiPath(e.url)} code=${e.code}`))}`,
  )
}

interface PolicyResponse {
  code?: number
  msg?: string
  data?: {
    clientType?: string
    requireMfa?: boolean
    requireMfaSetup?: boolean
    version?: number
    sources?: Record<string, string>
  }
}
interface DesktopHandles {
  app: ElectronApplication
  page: Page
  origin: string
  captured: ReturnType<typeof captureEnvelopes>
  responses: PolicyResponse[]
  windowBounds: { x: number; y: number; width: number; height: number } | null
}
const desktopPolicies: PolicyResponse[] = []
let desktop: DesktopHandles | null = null
let cdp: Cdp | null = null
let screenY = 128
let root: Awaited<ReturnType<typeof rootClient>> | null = null
let mobileRecording: ChildProcess | null = null
let desktopRecording: ChildProcess | null = null
let hadFailure = false

/** 重新读取 WebView 描述里的 screenY（页面稳定后值才可信）；读不到正值则保持当前值。 */
async function refreshScreenY(): Promise<void> {
  try {
    const targets = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()) as Array<{
      type?: string
      description?: string
    }>
    const page = targets.find((item) => item.type === 'page')
    const desc = JSON.parse(page?.description ?? '{}') as { screenY?: number }
    if (typeof desc.screenY === 'number' && desc.screenY > 0) {
      screenY = desc.screenY
      mark('mobile.screenY', { value: screenY })
    }
  } catch {
    /* keep current value */
  }
}

interface S09Checks {
  baselinePolicyVersion: number
  baselinePolicyRequireMfa: boolean
  baselinePolicySource: string
  baselineDbVersion: number
  baselineDbRequireMfa: boolean | null
  desktopElectron: string
  desktopUser: string
  desktopLoggedIn: boolean
  desktopPolicyPage: boolean
  desktopWindowBounds: { x: number; y: number; width: number; height: number } | null
  preEnableProfileCode: number
  enableFirstCode: number
  enableSaveCode: number
  enabledPolicyVersion: number
  enabledPolicyRequireMfa: boolean
  enabledPolicySource: string
  enabledDbVersion: number
  enabledDbRequireMfa: boolean | null
  mobileMfaStepSeen: boolean
  mobileProfile40115Code: number
  mobileMfaVerifyCode: number
  mobileHomeAfterVerify: boolean
  mobileRetryProfileCode: number
  rtActiveBeforeEnable: number
  rtActiveAfter40115: number
  rtActiveAfterVerify: number
  rtActiveAfterRetry: number
  rtNotRevoked: boolean
  restoreFirstCode: number
  restoreSaveCode: number
  restoredPolicyVersion: number
  restoredPolicyRequireMfa: boolean
  restoredPolicySource: string
  restoredDbVersion: number
  restoredDbRequireMfa: boolean | null
  policyRestored: boolean
  cleanupRestoreCode: number
  mobileDeviceId: string
  target: { id: string; deviceId: string; deviceName: string } | null
}
const checks: S09Checks = {
  baselinePolicyVersion: -1,
  baselinePolicyRequireMfa: false,
  baselinePolicySource: '',
  baselineDbVersion: -1,
  baselineDbRequireMfa: null,
  desktopElectron: '',
  desktopUser: a.userName,
  desktopLoggedIn: false,
  desktopPolicyPage: false,
  desktopWindowBounds: null,
  preEnableProfileCode: 0,
  enableFirstCode: 0,
  enableSaveCode: 0,
  enabledPolicyVersion: 0,
  enabledPolicyRequireMfa: false,
  enabledPolicySource: '',
  enabledDbVersion: -1,
  enabledDbRequireMfa: null,
  mobileMfaStepSeen: false,
  mobileProfile40115Code: 0,
  mobileMfaVerifyCode: 0,
  mobileHomeAfterVerify: false,
  mobileRetryProfileCode: 0,
  rtActiveBeforeEnable: -1,
  rtActiveAfter40115: -1,
  rtActiveAfterVerify: -1,
  rtActiveAfterRetry: -1,
  rtNotRevoked: false,
  restoreFirstCode: 0,
  restoreSaveCode: 0,
  restoredPolicyVersion: 0,
  restoredPolicyRequireMfa: false,
  restoredPolicySource: '',
  restoredDbVersion: -1,
  restoredDbRequireMfa: null,
  policyRestored: false,
  cleanupRestoreCode: 0,
  mobileDeviceId: '',
  target: null,
}

async function readAuthPolicyDb(): Promise<{
  require_mfa: boolean | null
  version: number
} | null> {
  return withPg(async (pg) => {
    const { rows } = await pg.query<{ require_mfa: boolean | null; version: number }>(
      'SELECT require_mfa, version FROM auth_client_policy WHERE client_type = $1',
      [KEY],
    )
    return rows[0] ?? null
  })
}
async function readAuthPolicy(): Promise<{
  requireMfa: boolean
  requireMfaSetup: boolean
  version: number
  sources: Record<string, string>
}> {
  if (root === null) throw new Error('root client not ready')
  return root.root<{
    requireMfa: boolean
    requireMfaSetup: boolean
    version: number
    sources: Record<string, string>
  }>('GET', POLICY_PATH)
}
async function countActiveRt(): Promise<Record<string, number>> {
  return withPg(async (pg) => {
    const r = await pg.query<{ client_type: string; n: number }>(
      'SELECT client_type, count(*)::int AS n FROM auth_refresh_token WHERE user_id=$1 AND revoked=false GROUP BY client_type',
      [b.userId],
    )
    return Object.fromEntries(r.rows.map((row) => [row.client_type, row.n]))
  })
}
const mobileRt = (counts: Record<string, number>) => counts['mobile-app'] ?? 0

async function loadTarget(deviceId: string): Promise<void> {
  const row = await withPg(async (pg) => {
    const r = await pg.query<{
      id: string
      device_id: string
      device_name: string
      locked: boolean
      banned: boolean
    }>('SELECT id, device_id, device_name, locked, banned FROM sys_device WHERE device_id=$1', [
      deviceId,
    ])
    return r.rows[0] ?? null
  })
  checks.target = row ? { id: row.id, deviceId: row.device_id, deviceName: row.device_name } : null
}

/** 清 app 数据并真实重开 App（获得全新本地会话；设备重新登记）。 */
async function launchMobileFresh(): Promise<void> {
  try {
    cdp?.close()
  } catch {
    /* ignore */
  }
  cdp = null
  adbShell(`pm clear ${APP_ID}`)
  await sleep(800)
  adbShell(`monkey -p ${APP_ID} -c android.intent.category.LAUNCHER 1`)
  let pid = ''
  for (let i = 0; i < 30; i++) {
    await sleep(500)
    try {
      pid = adbShell(`pidof ${APP_ID}`).trim()
    } catch {
      /* transient */
    }
    if (pid !== '') break
  }
  if (pid === '') throw new Error('App 启动后未取得 pid')
  await sleep(600)
  try {
    runAdb(['forward', '--remove', `tcp:${CDP_PORT}`])
  } catch {
    /* ignore */
  }
  runAdb(['forward', `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${pid}`])
  await sleep(800)
  let connected: Awaited<ReturnType<typeof connectCdp>> | null = null
  for (let i = 0; i < 25; i++) {
    try {
      connected = await connectCdp()
      break
    } catch {
      await sleep(700)
    }
  }
  if (connected === null) throw new Error('App 启动后无法连接 WebView CDP')
  cdp = connected.cdp
  screenY = connected.screenY
  mark('mobile.launched.fresh', { pid })
}

async function loginMobileB(): Promise<MobileUiState> {
  if (cdp === null) throw new Error('mobile cdp not ready')
  await waitForMobile(
    cdp,
    (s) => s.testids.includes('login-password-tab'),
    30_000,
    'login capabilities',
  )
  await refreshScreenY()
  await tapMobile(cdp, screenY, '[data-testid=login-password-tab]', 'pre-roll-password-tab')
  await waitForMobile(
    cdp,
    (s) => s.testids.includes('password-identifier'),
    10_000,
    'password form',
  )
  await typeIntoMobile(
    cdp,
    screenY,
    '[data-testid=password-identifier]',
    b.userName,
    'pre-roll-identifier',
  )
  await typeIntoMobile(
    cdp,
    screenY,
    '[data-testid=password-input]',
    b.password,
    'pre-roll-password',
  )
  await sleep(400)
  await tapMobile(cdp, screenY, '[data-testid=password-login-submit]', 'pre-roll-submit')
  return waitForMobile(
    cdp,
    (s) => s.home || s.testids.includes('mfa-step') || s.loginError !== '',
    45_000,
    'mobile home after login',
  )
}

async function setRequireMfaViaDesktop(
  enabled: boolean,
  reason: string,
): Promise<{ firstCode: number; response: PolicyResponse }> {
  if (desktop === null) throw new Error('desktop not ready')
  const { page, captured, responses } = desktop
  const row = page.locator('tbody tr').filter({ hasText: KEY }).first()
  await expect(row).toBeVisible({ timeout: 15_000 })
  await row.locator('button').filter({ hasText: '编辑' }).first().click()
  const drawer = page.locator('.w-drawer')
  await expect(drawer).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(500)
  const card = drawer.locator('div.border').filter({ hasText: '要求 MFA' }).first()
  const switches = card.locator('.w-switch')
  await expect(switches).toHaveCount(2, { timeout: 10_000 })
  const before = [
    await switches.nth(0).getAttribute('aria-checked'),
    await switches.nth(1).getAttribute('aria-checked'),
  ]
  if (enabled) {
    if (before[0] !== 'true') {
      await switches.nth(0).click()
      await page.waitForTimeout(300)
    }
    if ((await switches.nth(1).getAttribute('aria-checked')) !== 'true') {
      await switches.nth(1).click()
    }
  } else {
    if (before[0] === 'true') {
      await switches.nth(0).click()
    }
  }
  await page.waitForTimeout(350)
  const after = [
    await switches.nth(0).getAttribute('aria-checked'),
    await switches.nth(1).getAttribute('aria-checked'),
  ]
  mark('desktop.policy.edit', { enabled, before, after, reasonLength: reason.length })
  if (enabled && (after[0] !== 'true' || after[1] !== 'true')) {
    throw new Error(`requireMfa 开关未开启：${JSON.stringify(after)}`)
  }
  if (!enabled && after[0] !== 'false') {
    throw new Error(`requireMfa override 未恢复继承：${JSON.stringify(after)}`)
  }
  await drawer.locator('textarea').first().fill(reason)
  await page.waitForTimeout(500)
  const save = drawer.locator('.w-drawer-footer button').filter({ hasText: '保存' }).first()
  await expect(save).toBeEnabled({ timeout: 10_000 })
  const fromIndex = captured.entries.length
  const respFrom = responses.length
  await save.click()
  const firstEnvelope = await waitForEnvelope(
    captured.entries,
    (entry) =>
      entry.url.includes(POLICY_PATH) &&
      entry.method === 'PATCH' &&
      (entry.code === 40119 || entry.code === 20000),
    30_000,
    fromIndex,
  )
  mark('desktop.policy.first-response', { enabled, code: firstEnvelope.code })
  if (firstEnvelope.code === 40119) {
    await sleep(300)
    await completeSensitiveVerifyWithTotp(page, a.totpSecret ?? '')
    await waitForEnvelope(
      captured.entries,
      (entry) =>
        entry.url.includes(POLICY_PATH) && entry.method === 'PATCH' && entry.code === 20000,
      30_000,
      fromIndex,
    )
    mark('desktop.policy.totp.done', { enabled })
  }
  await expect(drawer).toBeHidden({ timeout: 20_000 })
  let finalResponse: PolicyResponse | undefined
  for (let i = 0; i < 80; i++) {
    finalResponse = responses
      .slice(respFrom)
      .reverse()
      .find((body) => body.code === 20000)
    if (finalResponse !== undefined) break
    await sleep(250)
  }
  if (finalResponse === undefined) throw new Error('未采集到认证策略 PATCH 20000 响应')
  const expectedRowPattern = enabled ? /MFA:是否/ : /MFA:否否/
  await expect
    .poll(
      async () =>
        (
          (await page.locator('tbody tr').filter({ hasText: KEY }).first().textContent()) ?? ''
        ).replace(/\s+/g, ' '),
      { timeout: 15_000 },
    )
    .toMatch(expectedRowPattern)
  await page.waitForTimeout(800)
  return { firstCode: firstEnvelope.code ?? 0, response: finalResponse }
}

async function openDesktopPolicyPage(): Promise<void> {
  if (desktop === null) throw new Error('desktop not ready')
  const { page } = desktop
  await page.waitForTimeout(700)
  await navigateInApp(page, '/system/auth-policy')
  await page.locator('#AuthPolicy-content').waitFor({ state: 'visible', timeout: 30_000 })
  // 兜底：若星标通知已在登录过渡期出现，点它的关闭按钮（正常路径由 dont-show-star cookie 抑制）。
  const starNotice = page.locator('.n-notification').filter({ hasText: '喜欢这个项目' })
  if ((await starNotice.count()) > 0) {
    await starNotice
      .locator('.n-base-close')
      .first()
      .click()
      .catch(() => undefined)
  }
  await page.waitForTimeout(1800)
  await expect(page.locator('tbody tr').filter({ hasText: KEY }).first()).toBeVisible({
    timeout: 15_000,
  })
  await scrollPolicyTable('start')
}

/** 认证策略表水平滚动：start=回到客户端类型/操作列，security=滚到安全要求列（MFA:是/否 所在列）。 */
async function scrollPolicyTable(position: 'start' | 'security'): Promise<void> {
  if (desktop === null) return
  const info = await desktop.page.evaluate((target) => {
    const root = document.querySelector('#AuthPolicy-content')
    if (!root) return null
    const containers = [...root.querySelectorAll('.w-scrollbar-container')]
    for (const el of containers) {
      if (el.scrollWidth <= el.clientWidth + 100) continue
      el.scrollLeft = target === 'security' ? el.scrollWidth : 0
      return {
        position: target,
        scrollLeft: el.scrollLeft,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }
    }
    return null
  }, position)
  mark('desktop.policy.table-scroll', info ?? { position, failed: true })
  await desktop.page.waitForTimeout(250)
}

async function prepareDesktop(): Promise<void> {
  rmSync(ELECTRON_USER_DATA, { recursive: true, force: true })
  mkdirSync(ELECTRON_USER_DATA, { recursive: true })
  const electronExecutable = createRequire(path.join(REPO, 'apps/desktop/package.json'))(
    'electron',
  ) as string
  const app = await electron.launch({
    executablePath: electronExecutable,
    args: [path.join(REPO, 'apps/desktop'), `--user-data-dir=${ELECTRON_USER_DATA}`],
    env: {
      ...process.env,
      DESKTOP_BACKEND_ORIGIN: 'http://127.0.0.1:3001/w/v1',
      DESKTOP_SOCKET_ORIGIN: 'http://127.0.0.1:3002/walnut-path/',
      DESKTOP_ADMIN_DIST: path.join(REPO, 'apps/admin/dist-staging'),
    },
    timeout: 60_000,
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const origin = new URL(page.url()).origin
  const desktopElectron = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win) {
      win.setBounds({ x: 320, y: 116, width: 1280, height: 800 })
      win.setAlwaysOnTop(true)
      win.show()
      win.focus()
    }
    const b = win?.getBounds()
    return {
      electron: process.versions.electron ?? '',
      bounds: b ? { x: b.x, y: b.y, width: b.width, height: b.height } : null,
    }
  })
  checks.desktopElectron = desktopElectron.electron
  checks.desktopWindowBounds = desktopElectron.bounds
  await app.evaluate(async ({ session }, targetOrigin) => {
    const ses = session.fromPartition('persist:desktop')
    for (const name of ['driver-app-intro', 'dont-show-star']) {
      await ses.cookies.set({
        url: targetOrigin,
        name,
        value: 'true',
        path: '/',
        secure: false,
        httpOnly: false,
        expirationDate: Math.floor(Date.now() / 1000) + 86400,
      })
    }
  }, origin)
  const realGoto = page.goto.bind(page)
  page.goto = ((url: string, options?: Parameters<typeof realGoto>[1]) =>
    realGoto(new URL(url, page.url()).href, options)) as typeof page.goto
  await page.waitForTimeout(700)
  mark('desktop.launch.ready', { origin, ...desktopElectron })
  await loginViaUI(page, {
    userName: a.userName,
    password: a.password,
    totpSecret: a.totpSecret ?? '',
  })
  checks.desktopLoggedIn = true
  mark('desktop.login.done', { url: page.url(), user: a.userName })
  await page.waitForTimeout(600)
  const captured = captureEnvelopes(page, { origin })
  page.on('response', (response) => {
    if (!response.url().includes(POLICY_PATH) || response.request().method() !== 'PATCH') {
      return
    }
    void response
      .json()
      .then((body: PolicyResponse) => {
        desktopPolicies.push(body)
        mark('desktop.policy.response', {
          code: body.code ?? 0,
          version: body.data?.version ?? null,
          requireMfa: body.data?.requireMfa ?? null,
        })
      })
      .catch(() => undefined)
  })
  desktop = {
    app,
    page,
    origin,
    captured,
    responses: desktopPolicies,
    windowBounds: desktopElectron.bounds,
  }
  await openDesktopPolicyPage()
  checks.desktopPolicyPage = true
  await page.screenshot({ path: path.join(SHOTS_DIR, '01-desktop-auth-policy-baseline.png') })
  mark('desktop.policy.baseline', {
    electron: checks.desktopElectron,
    bounds: checks.desktopWindowBounds,
  })
}

async function foregroundDesktopWindow(): Promise<void> {
  if (desktop === null) return
  const pid = desktop.app.process().pid
  const code = [
    'import ctypes, ctypes.wintypes as w, time, os',
    'user32 = ctypes.windll.user32',
    "target = int(os.environ['S09_ELECTRON_PID'])",
    'found = []',
    '@ctypes.WINFUNCTYPE(ctypes.c_bool, w.HWND, w.LPARAM)',
    'def cb(hwnd, lp):',
    '    if user32.IsWindowVisible(hwnd):',
    '        p = w.DWORD(); user32.GetWindowThreadProcessId(hwnd, ctypes.byref(p))',
    '        if p.value == target:',
    '            n = user32.GetWindowTextLengthW(hwnd)',
    '            if n > 0:',
    '                buf = ctypes.create_unicode_buffer(n + 1); user32.GetWindowTextW(hwnd, buf, n + 1)',
    '                found.append((hwnd, buf.value))',
    '    return True',
    'user32.EnumWindows(cb, 0)',
    'for hwnd, t in found:',
    '    user32.ShowWindow(hwnd, 9); user32.SetForegroundWindow(hwnd); time.sleep(0.6)',
    'print(found)',
  ].join('\n')
  const r = spawnSync('py', ['-3', '-c', code], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20_000,
    env: { ...process.env, S09_ELECTRON_PID: String(pid) },
  })
  mark('desktop.foreground', {
    pid,
    stdout: String(r.stdout ?? '').slice(0, 200),
    status: r.status,
  })
}

async function stopGdigrab(child: ChildProcess | null): Promise<void> {
  if (child === null) return
  try {
    child.stdin?.write('q\n')
  } catch {
    /* ignore */
  }
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null) return resolve()
    const timer = setTimeout(() => {
      child.kill()
      resolve()
    }, 12_000)
    child.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

function cleanupHandles() {
  return { desktop, cdp, root, mobileRecording, desktopRecording }
}

async function main(): Promise<void> {
  for (const dir of [DESKTOP_RAW_DIR, MOBILE_RAW_DIR, SHOTS_DIR, LOG_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  try {
    adbShell(`rm -f ${REMOTE_RECORDING}`)
  } catch {
    /* ignore */
  }
  desktopPolicies.length = 0
  mark('run.start', { scenario: 'S09-require-mfa', policy: POLICY_PATH })

  // ── 0. 基线端策略（root 真实 API 读；root 设备在 cleanup 统一清理）─────────────────────
  root = await rootClient()
  const basePolicy = await readAuthPolicy()
  const baseDb = await readAuthPolicyDb()
  checks.baselinePolicyVersion = basePolicy.version
  checks.baselinePolicyRequireMfa = basePolicy.requireMfa === true
  checks.baselinePolicySource = basePolicy.sources.requireMfa ?? ''
  checks.baselineDbVersion = baseDb?.version ?? -1
  checks.baselineDbRequireMfa = baseDb?.require_mfa ?? null
  mark('policy.baseline', {
    version: basePolicy.version,
    requireMfa: basePolicy.requireMfa,
    source: basePolicy.sources.requireMfa,
    dbVersion: checks.baselineDbVersion,
    dbRequireMfa: checks.baselineDbRequireMfa,
  })
  if (checks.baselinePolicyRequireMfa || checks.baselineDbRequireMfa === true) {
    throw new Error('前置失败：mobile-app.requireMfa 基线不是继承/false')
  }

  // ── 1. 手机前置：清 app 数据 → 重开 → 重置 B 的 TOTP → 无 TOTP 登录（AT mfaSetup=false）─────
  await launchMobileFresh()
  if (cdp === null) throw new Error('mobile cdp missing')
  let m = await waitForMobile(cdp, (s) => s.login || s.home, 20_000, 'mobile shell')
  if (m.home) throw new Error('前置失败：pm clear 后手机仍处于已登录态')
  await withPg(async (pg) => {
    await pg.query('DELETE FROM sys_user_mfa WHERE user_id = $1', [b.userId])
    await pg.query('UPDATE sys_user SET mfa_setup = false WHERE id = $1', [b.userId])
  })
  delete b.totpSecret
  saveAccounts()
  mark('mobile.pre-roll.totp-reset', { userId: b.userId })
  m = await loginMobileB()
  if (!m.home) throw new Error(`B 无 TOTP 登录未到首页：${JSON.stringify(m.testids)}`)
  checks.mobileDeviceId = m.deviceId
  await loadTarget(m.deviceId)
  await installNetworkTap(cdp)
  await resetNetworkTap(cdp)
  mark('mobile.pre-roll.logged-in', { deviceId: m.deviceId, user: b.userName })

  // ── 2. 另一设备给 B 绑定 TOTP（手机会话保持未刷新：AT mfaSetup=false）─────────────────────
  const bClient = await loginAs({ userName: b.userName, password: b.password })
  const newSecret = await bClient.bindTotp()
  b.totpSecret = newSecret
  saveAccounts()
  mark('mobile.pre-roll.totp-bound', { secretLen: newSecret.length })

  // ── 3. 策略关闭时点一次资料：服务端 live 授权快照读到 mfaSetup=true（AT 仍 mfaSetup=false）──
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'pre-roll-profile-entry')
  m = await waitForMobile(
    cdp,
    (s) => s.profile || s.testids.includes('mfa-step') || s.loginError !== '',
    20_000,
    'profile before policy enable',
  )
  if (!m.profile) throw new Error(`策略关闭时点资料未进入 profile：${JSON.stringify(m.testids)}`)
  const preProfile = await waitForNetEntry(
    cdp,
    (e) => apiPath(e.url) === '/system/user/me/profile',
    15_000,
    'profile before policy enable',
  )
  checks.preEnableProfileCode = preProfile.code ?? 0
  mark('mobile.pre-roll.profile', { code: checks.preEnableProfileCode })
  if (checks.preEnableProfileCode !== 20000) {
    throw new Error(`策略关闭时资料应 20000，实际 ${checks.preEnableProfileCode}`)
  }
  await sleep(600)
  await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'pre-roll-back-home')
  await waitForMobile(cdp, (s) => s.home, 12_000, 'home after pre-roll profile')
  await resetNetworkTap(cdp)
  const rtBefore = await countActiveRt()
  checks.rtActiveBeforeEnable = mobileRt(rtBefore)
  mark('mobile.pre-roll.ready', { rt: rtBefore })
  await sleep(600)

  // ── 4. Desktop 前置：真窗口 + developer A 真实登录 + 认证策略页 ─────────────────────────
  await prepareDesktop()
  if (desktop === null) throw new Error('desktop missing')
  const { page, windowBounds } = desktop
  writeFileSync(
    path.join(LOG_DIR, 'desktop-window.json'),
    `${JSON.stringify({ windowBounds, electron: checks.desktopElectron }, null, 2)}\n`,
  )

  // ── 5. 开始双录（Desktop 原生窗口 gdigrab 1280×800 + 手机 screenrecord）───────────────
  await foregroundDesktopWindow()
  const region = windowBounds ?? { x: 320, y: 116, width: 1280, height: 800 }
  writeFileSync(
    path.join(OUT, 'logs', 'desktop-window-bounds.txt'),
    `bounds=${JSON.stringify(region)} electron=${checks.desktopElectron}\n`,
  )
  const gdigrabOut = path.join(DESKTOP_RAW_DIR, 'desktop-window.mp4')
  desktopRecording = spawn(
    FFMPEG,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'warning',
      '-f',
      'gdigrab',
      '-framerate',
      '15',
      '-draw_mouse',
      '0',
      '-offset_x',
      String(region.x),
      '-offset_y',
      String(region.y),
      '-video_size',
      `${region.width}x${region.height}`,
      '-i',
      'desktop',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      gdigrabOut,
    ],
    { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] },
  )
  mark('desktop.record.start', {
    region: `${region.width}x${region.height}+${region.x}+${region.y}`,
  })
  mark('mobile.record.start')
  mobileRecording = spawn(
    ADB,
    [
      '-s',
      SERIAL,
      'shell',
      'screenrecord',
      '--time-limit',
      '180',
      '--bit-rate',
      '4M',
      REMOTE_RECORDING,
    ],
    { windowsHide: true, stdio: 'ignore' },
  )
  await sleep(1800)
  mark('flow.start')

  // ── 6. Desktop：开启 mobile-app.requireMfa（原因 + 40119 → TOTP → 20000）────────────────
  const enable = await setRequireMfaViaDesktop(
    true,
    'S09 多端录制：mobile-app 端策略开启 requireMfa（安全档位）',
  )
  checks.enableFirstCode = enable.firstCode
  checks.enableSaveCode = enable.response.code ?? 0
  checks.enabledPolicyVersion = enable.response.data?.version ?? 0
  checks.enabledPolicyRequireMfa = enable.response.data?.requireMfa === true
  checks.enabledPolicySource = enable.response.data?.sources?.requireMfa ?? ''
  const dbEnabled = await readAuthPolicyDb()
  checks.enabledDbVersion = dbEnabled?.version ?? -1
  checks.enabledDbRequireMfa = dbEnabled?.require_mfa ?? null
  mark('desktop.policy.enabled', {
    version: checks.enabledPolicyVersion,
    requireMfa: checks.enabledPolicyRequireMfa,
    source: checks.enabledPolicySource,
    dbVersion: checks.enabledDbVersion,
    dbRequireMfa: checks.enabledDbRequireMfa,
  })
  await scrollPolicyTable('security')
  await sleep(900)
  await page.screenshot({ path: path.join(SHOTS_DIR, '02-desktop-requiremfa-on.png') })
  // 保持在安全要求列：手机 40115 发生期间左栏一直可见 MFA:是（恢复抽屉打开时再自然显示移动 App 名称）。
  await sleep(800)

  // ── 7. Mobile：点资料 → 40115 → MFA 步骤 → TOTP verify 20000 → 回首页 → 重试资料 20000 ───
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'profile-entry-after-enable')
  m = await waitForMobile(
    cdp,
    (s) => s.testids.includes('mfa-step') || s.profile,
    20_000,
    'mfa step after 40115',
  )
  checks.mobileMfaStepSeen = m.testids.includes('mfa-step')
  await waitForMobile(cdp, (s) => s.testids.includes('mfa-code'), 20_000, 'mfa code input')
  const hit40115 = await waitForNetEntry(
    cdp,
    (e) => apiPath(e.url) === '/system/user/me/profile' && e.code === 40115,
    15_000,
    'profile 40115 after policy enable',
  )
  checks.mobileProfile40115Code = hit40115.code ?? 0
  const net40115 = await readNetworkTap(cdp)
  const rtDuring = await countActiveRt()
  checks.rtActiveAfter40115 = mobileRt(rtDuring)
  mark('mobile.40115', {
    hash: m.hash,
    code: checks.mobileProfile40115Code,
    rt: rtDuring,
    entries: net40115.slice(-8).map((e) => `${apiPath(e.url)} code=${e.code}`),
  })
  await screenshotMobile('01-mobile-mfa-step-after-40115')
  await sleep(500)
  await resetNetworkTap(cdp)
  const totp = await freshTotpCode(newSecret)
  await typeIntoMobile(cdp, screenY, '[data-testid=mfa-code]', totp, 'mfa-code')
  await tapMobile(cdp, screenY, '[data-testid=mfa-submit]', 'mfa-submit')
  m = await waitForMobile(cdp, (s) => s.home, 45_000, 'home after mfa verify')
  checks.mobileHomeAfterVerify = m.home
  const verifyHit = await waitForNetEntry(
    cdp,
    (e) => apiPath(e.url) === '/system/user/mfa/totp/verify',
    15_000,
    'totp verify',
  )
  checks.mobileMfaVerifyCode = verifyHit.code ?? 0
  const rtAfterVerify = await countActiveRt()
  checks.rtActiveAfterVerify = mobileRt(rtAfterVerify)
  mark('mobile.mfa.verified', {
    code: checks.mobileMfaVerifyCode,
    rt: rtAfterVerify,
  })
  await sleep(700)
  await resetNetworkTap(cdp)
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'profile-entry-retry')
  m = await waitForMobile(cdp, (s) => s.profile || s.login, 20_000, 'profile after retry')
  if (!m.profile) throw new Error('MFA 通过后重试资料仍未进入 profile')
  const retryHit = await waitForNetEntry(
    cdp,
    (e) => apiPath(e.url) === '/system/user/me/profile',
    15_000,
    'profile retry',
  )
  checks.mobileRetryProfileCode = retryHit.code ?? 0
  const rtAfterRetry = await countActiveRt()
  checks.rtActiveAfterRetry = mobileRt(rtAfterRetry)
  mark('mobile.profile.retry', {
    code: checks.mobileRetryProfileCode,
    rt: rtAfterRetry,
    hash: m.hash,
  })
  await screenshotMobile('02-mobile-profile-after-mfa-retry')
  // 资料页加载完成后真实滑动一次再滑回：既呈现已加载的表单，也确保 screenrecord 收到重绘帧
  //（VFR 录屏可能把加载态后面的静态帧压掉，导致原始视频停在「正在加载个人资料…」）。
  await sleep(500)
  swipeMobile(540, 1900, 540, 1250, 400)
  await sleep(900)
  mark('mobile.profile.scrolled', { direction: 'up' })
  await screenshotMobile('03-mobile-profile-loaded-scrolled')
  swipeMobile(540, 1250, 540, 1900, 400)
  await sleep(900)
  mark('mobile.profile.scrolled', { direction: 'down' })
  checks.rtNotRevoked =
    checks.rtActiveBeforeEnable === 1 &&
    checks.rtActiveAfter40115 === 1 &&
    checks.rtActiveAfterVerify === 1 &&
    checks.rtActiveAfterRetry === 1
  await sleep(700)

  // ── 8. Desktop：恢复 requireMfa 继承（再次 40119 → TOTP → 20000）─────────────────────
  const restore = await setRequireMfaViaDesktop(
    false,
    'S09 多端录制：mobile-app 端策略恢复 requireMfa 继承',
  )
  checks.restoreFirstCode = restore.firstCode
  checks.restoreSaveCode = restore.response.code ?? 0
  checks.restoredPolicyVersion = restore.response.data?.version ?? 0
  checks.restoredPolicyRequireMfa = restore.response.data?.requireMfa === true
  checks.restoredPolicySource = restore.response.data?.sources?.requireMfa ?? ''
  const dbRestored = await readAuthPolicyDb()
  checks.restoredDbVersion = dbRestored?.version ?? -1
  checks.restoredDbRequireMfa = dbRestored?.require_mfa ?? null
  checks.policyRestored =
    checks.restoredPolicyRequireMfa === false &&
    checks.restoredPolicySource === 'default' &&
    checks.restoredDbRequireMfa !== true
  await scrollPolicyTable('security')
  await sleep(900)
  await page.screenshot({ path: path.join(SHOTS_DIR, '03-desktop-requiremfa-restored.png') })
  mark('desktop.policy.restored', {
    version: checks.restoredPolicyVersion,
    requireMfa: checks.restoredPolicyRequireMfa,
    source: checks.restoredPolicySource,
    dbVersion: checks.restoredDbVersion,
    dbRequireMfa: checks.restoredDbRequireMfa,
  })
  if (!checks.policyRestored) throw new Error('恢复后 mobile-app.requireMfa 仍非继承/false')
  await sleep(1700)
  mark('run.flow.complete')
}

try {
  await main()
} catch (error) {
  hadFailure = true
  mark('run.failed', { error: error instanceof Error ? error.message : String(error) })
  console.error(error)
}

// ── 清理：策略必须恢复继承（失败时用 root 真实 API + TOTP step-up 回滚，仅测试端策略）──────
try {
  const dbNow = await readAuthPolicyDb()
  if (dbNow !== null && dbNow.require_mfa === true && !checks.policyRestored) {
    mark('cleanup.policy.restore.attempt', { dbVersion: dbNow.version })
    try {
      const handles = cleanupHandles()
      if (handles.root === null) handles.root = await rootClient()
      const restored = await handles.root.rootWithStepUp<{
        requireMfa?: boolean
        version?: number
        sources?: Record<string, string>
      }>('PATCH', POLICY_PATH, {
        requireMfa: null,
        expectedVersion: dbNow.version,
        reason: 'S09 录制失败清理：恢复 mobile-app requireMfa 继承',
      })
      checks.cleanupRestoreCode = 20000
      checks.restoredPolicyVersion = restored.version ?? checks.restoredPolicyVersion
      checks.restoredPolicyRequireMfa = restored.requireMfa === true
      checks.restoredPolicySource = restored.sources?.requireMfa ?? ''
      const dbCheck = await readAuthPolicyDb()
      checks.restoredDbVersion = dbCheck?.version ?? -1
      checks.restoredDbRequireMfa = dbCheck?.require_mfa ?? null
      checks.policyRestored = checks.restoredDbRequireMfa !== true
      mark('cleanup.policy.restore.done', {
        version: restored.version ?? null,
        requireMfa: restored.requireMfa ?? null,
        dbRequireMfa: checks.restoredDbRequireMfa,
      })
    } catch (error) {
      mark('cleanup.policy.restore.failed', {
        error: error instanceof Error ? error.message : String(error),
      })
      console.error('POLICY RESTORE FAILED', error)
    }
  }
} catch (error) {
  console.error('cleanup policy check failed', error)
}
try {
  const handles = cleanupHandles()
  if (handles.mobileRecording !== null) {
    mark('mobile.record.stop')
    await stopScreenrecord(handles.mobileRecording)
    const local = path.join(MOBILE_RAW_DIR, 'screenrecord.mp4')
    try {
      runAdb(['pull', REMOTE_RECORDING, local], 60_000)
      mark('mobile.record.pulled', { bytes: existsSync(local) ? statSync(local).size : 0 })
    } catch (error) {
      mark('mobile.record.pull.failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
    try {
      adbShell(`rm -f ${REMOTE_RECORDING}`)
    } catch {
      /* ignore */
    }
  }
  if (handles.desktopRecording !== null) {
    mark('desktop.record.stop')
    await stopGdigrab(handles.desktopRecording)
    const local = path.join(DESKTOP_RAW_DIR, 'desktop-window.mp4')
    mark('desktop.record.done', { bytes: existsSync(local) ? statSync(local).size : 0 })
  }
  handles.cdp?.close()
  if (handles.desktop !== null) await handles.desktop.app.close().catch(() => undefined)
  await flushTrackedDevices()
} catch (error) {
  console.error('cleanup failed', error)
  hadFailure = true
}
try {
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
  const desktopRaw = existsSync(DESKTOP_RAW_DIR)
    ? readdirSync(DESKTOP_RAW_DIR).filter((name) => name.endsWith('.mp4'))
    : []
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        ok: !hadFailure && checks.policyRestored,
        scenario: 'S09-require-mfa',
        startedAt: new Date(scriptStart).toISOString(),
        finishedAt: new Date().toISOString(),
        desktop: {
          runtime: 'Electron 真窗口（Playwright _electron）· 窗口外框 1280×800 · gdigrab 录屏',
          electron: checks.desktopElectron,
          raw: desktopRaw.map((name) => `desktop-raw/${name}`),
        },
        mobile: {
          runtime: 'Android AVD（模拟器，非真机）· 1080×2400',
          serial: SERIAL,
          raw: 'mobile-raw/screenrecord.mp4',
        },
        policy: {
          key: POLICY_PATH,
          baselineVersion: checks.baselinePolicyVersion,
          enabledVersion: checks.enabledPolicyVersion,
          restoredVersion: checks.restoredPolicyVersion,
          restored: checks.policyRestored,
          cleanupRestoreCode: checks.cleanupRestoreCode,
        },
        target: checks.target,
        events: 'events.json',
        checks: 'checks.json',
      },
      null,
      2,
    )}\n`,
  )
  mark('run.end', { ok: !hadFailure && checks.policyRestored })
} catch (error) {
  console.error('meta write failed', error)
  hadFailure = true
}
if (hadFailure) process.exitCode = 1
