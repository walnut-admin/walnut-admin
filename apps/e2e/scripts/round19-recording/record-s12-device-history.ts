/**
 * Round19 · S12 跨端真实联动录制：同设备切账号 B1→B2，Web 设备历史出现两账号。
 * 左 Web（Playwright Chromium 1440×900, recordVideo）root：设备管理搜索 → 详情 → 历史登录用户（1 行→2 行）
 * → 可选锁定设备（40119→TOTP→20000）→ 解锁（再次 40119→TOTP→20000）。
 * 右 Android AVD：清一次数据得到全新设备 → 密码登录 B1 → 应用内退出 → 密码登录 B2（不清数据、同 deviceId）。
 * 可选锁定：Web 锁定后 B2 点资料 40606 → 设备锁定页退出 → B1 在同一锁定设备登录/操作也无法绕过 → 解锁恢复。
 * 前置：stage 后端 :3001、静态代理 4173、AVD、`.auth/credentials.json` 与 accounts.json 的 s12b1/s12b2。
 * 安全边界：凭据不入日志；设备详情由录制脱敏覆盖层处理；失败时 cleanup 解除锁定并删除 Web 设备与缓存。
 * LINK: verification-artifacts/round19/recording/SCENARIO-LIST.md（S12）
 */
import type { BrowserContext, Page } from '@playwright/test'
import type { ChildProcess } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { newBrowserContext, resolveDeviceId, uniqueLocalIp } from '../../lib/device-fixtures.ts'
import { deleteDeviceRow, withPg } from '../../lib/pg.ts'
import { SIGN_USER_AGENT } from '../../lib/protocol/sign.ts'
import { deleteDeviceScopedKeys, deleteRiskDeviceState, withRedis } from '../../lib/redis.ts'
import {
  captureEnvelopes,
  completeSensitiveVerifyWithTotp,
  loginViaUI,
  navigateInApp,
  SIDEBAR_MENU_SELECTOR,
  waitForEnvelope,
} from '../../lib/ui.ts'
import { readCredentials, WEB_ORIGIN } from '../../scripts/env.ts'
import { installRecordingRedaction } from './redaction.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s12-device-history')
const WEB_RAW_DIR = path.join(OUT, 'web-raw')
const MOBILE_RAW_DIR = path.join(OUT, 'mobile-raw')
const SHOTS_DIR = path.join(OUT, 'screenshots')
const LOG_DIR = path.join(OUT, 'logs')
for (const dir of [OUT, WEB_RAW_DIR, MOBILE_RAW_DIR, SHOTS_DIR, LOG_DIR]) {
  mkdirSync(dir, { recursive: true })
}
rmSync(SHOTS_DIR, { recursive: true, force: true })
mkdirSync(SHOTS_DIR, { recursive: true })
for (const name of ['web-raw']) {
  rmSync(path.join(OUT, name), { recursive: true, force: true })
  mkdirSync(path.join(OUT, name), { recursive: true })
}
rmSync(MOBILE_RAW_DIR, { recursive: true, force: true })
mkdirSync(MOBILE_RAW_DIR, { recursive: true })

const ADB = path.join(
  process.env.ANDROID_HOME ?? 'C:/Users/tron/AppData/Local/walnut-android/sdk',
  'platform-tools',
  'adb.exe',
)
const SERIAL = process.env.ANDROID_SERIAL ?? 'emulator-5554'
const CDP_PORT = 9222
const APP_ID = 'com.walnut.mobile'
const REMOTE_RECORDING = '/sdcard/r19-s12-device-history.mp4'
const ACCOUNTS_PATH = path.join(REPO, 'verification-artifacts/round19/recording/accounts.json')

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

async function screenshot(name: string): Promise<void> {
  const result = spawnSync(ADB, ['-s', SERIAL, 'exec-out', 'screencap', '-p'], {
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  })
  if (result.status !== 0 || !Buffer.isBuffer(result.stdout) || result.stdout.length < 1000) {
    throw new Error(`screencap failed: status=${result.status} bytes=${result.stdout?.length ?? 0}`)
  }
  const local = path.join(SHOTS_DIR, `${name}.png`)
  writeFileSync(local, result.stdout)
  mark('mobile.screenshot', { name, bytes: result.stdout.length })
}

interface Cdp {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>
  evaluate: <T = unknown>(expression: string) => Promise<T>
  close: () => void
}
let screenY = 128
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

interface MobileUiState {
  hash: string
  testids: string[]
  home: boolean
  profile: boolean
  lockedPage: boolean
  blockedPage: boolean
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
    lockedPage: !!document.querySelector('[data-testid=device-locked-page]'),
    blockedPage: !!document.querySelector('[data-testid=device-blocked-page]'),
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
      /* WebView route transition */
    }
    await sleep(350)
  }
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last)?.slice(0, 500)}`)
}
async function tapMobile(
  cdp: Cdp,
  screenYValue: number,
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
  const y = Math.round(screenYValue + (rect.y + rect.h / 2) * rect.dpr)
  mark('mobile.tap', { label, x, y })
  adbShell(`input tap ${x} ${y}`)
  await sleep(700)
}
async function typeIntoMobile(
  cdp: Cdp,
  screenYValue: number,
  selector: string,
  value: string,
  label: string,
): Promise<void> {
  await tapMobile(cdp, screenYValue, selector, label)
  await sleep(200)
  await cdp.send('Input.insertText', { text: value })
  await sleep(300)
  const length = await cdp.evaluate<number>(
    `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e ? e.value.length : -1 })()`,
  )
  if (length !== value.length) throw new Error(`mobile type mismatch for ${selector}: ${length}`)
}
async function tapMobileByText(
  cdp: Cdp,
  screenYValue: number,
  containerSelector: string,
  text: string,
  label: string,
): Promise<void> {
  const rect = await cdp.evaluate<{
    x: number
    y: number
    w: number
    h: number
    dpr: number
  } | null>(`(() => {
    const els = [...document.querySelectorAll(${JSON.stringify(containerSelector)})]
    const el = els.find((e) => (e.textContent || '').includes(${JSON.stringify(text)}))
    if (!el) return null
    el.scrollIntoView({ block: 'center', inline: 'nearest' })
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height, dpr: window.devicePixelRatio }
  })()`)
  if (!rect) throw new Error(`mobile text tap target missing: ${text}`)
  await sleep(400)
  const x = Math.round((rect.x + rect.w / 2) * rect.dpr)
  const y = Math.round(screenYValue + (rect.y + rect.h / 2) * rect.dpr)
  mark('mobile.tap', { label, x, y })
  adbShell(`input tap ${x} ${y}`)
  await sleep(700)
}

interface MobileAccount {
  userName: string
  password: string
  userId: string
}
async function submitMobilePassword(
  cdp: Cdp,
  screenYValue: number,
  account: MobileAccount,
  tag: string,
): Promise<void> {
  await waitForMobile(
    cdp,
    (s) => s.testids.includes('login-password-tab'),
    15_000,
    `${tag}: password tab`,
  )
  await tapMobile(cdp, screenYValue, '[data-testid=login-password-tab]', `${tag}-password-tab`)
  await waitForMobile(
    cdp,
    (s) => s.testids.includes('password-identifier'),
    8_000,
    `${tag}: password form`,
  )
  await typeIntoMobile(
    cdp,
    screenYValue,
    '[data-testid=password-identifier]',
    account.userName,
    `${tag}-identifier`,
  )
  await typeIntoMobile(
    cdp,
    screenYValue,
    '[data-testid=password-input]',
    account.password,
    `${tag}-password`,
  )
  await sleep(400)
  await tapMobile(cdp, screenYValue, '[data-testid=password-login-submit]', `${tag}-submit`)
}
async function loginMobileWithPassword(
  cdp: Cdp,
  screenYValue: number,
  account: MobileAccount,
  tag: string,
): Promise<MobileUiState> {
  await submitMobilePassword(cdp, screenYValue, account, tag)
  const result = await waitForMobile(
    cdp,
    (s) => s.home || s.loginError !== '',
    45_000,
    `${tag}: home after login`,
  )
  if (!result.home)
    throw new Error(`${tag}: mobile login failed: ${result.loginError.slice(0, 200)}`)
  await waitForMobile(cdp, (s) => s.home, 15_000, `${tag}: home settled`)
  return result
}
async function mobileSessionUser(cdp: Cdp): Promise<string> {
  return cdp.evaluate<string>(
    `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
  )
}

interface TargetDeviceRow {
  id: string
  device_id: string
  device_name: string
  locked: boolean
  banned: boolean
  active: boolean
}
async function loadDeviceRow(deviceId: string): Promise<TargetDeviceRow | null> {
  return withPg(async (pg) => {
    const { rows } = await pg.query<TargetDeviceRow>(
      'SELECT id, device_id, device_name, locked, banned, active FROM sys_device WHERE device_id = $1',
      [deviceId],
    )
    return rows[0] ?? null
  })
}
async function loadUserDeviceUsers(
  deviceId: string,
): Promise<{ userId: string; userName: string }[]> {
  return withPg(async (pg) => {
    const { rows } = await pg.query<{ user_id: string; user_name: string }>(
      `SELECT ud.user_id, u.user_name FROM sys_user_device ud JOIN sys_user u ON u.id = ud.user_id
       WHERE ud.device_id = $1 ORDER BY u.user_name`,
      [deviceId],
    )
    return rows.map((row) => ({ userId: row.user_id, userName: row.user_name }))
  })
}

interface S12Checks {
  b1UserName: string
  b2UserName: string
  b1UserId: string
  b2UserId: string
  mobileDeviceIdAfterB1Login: string
  mobileDeviceIdAfterLogout: string
  mobileDeviceIdAfterB2Login: string
  deviceIdStable: boolean
  target: { id: string; deviceId: string; deviceName: string } | null
  mobileUserAfterB1Login: string
  mobileUserAfterB2Login: string
  dbUserDeviceUsersAfterB1: string[]
  dbUserDeviceUsersAfterB2: string[]
  dbHistoryHasB1B2: boolean
  historyApiCodeAfterB1: number
  historyApiRowsAfterB1: number
  historyApiUsernamesAfterB1: string[]
  historyApiCodeAfterB2: number
  historyApiRowsAfterB2: number
  historyApiUsernamesAfterB2: string[]
  historyModalSeenAfterB2: boolean
  historyModalHasBoth: boolean
  optionalWebLocked: boolean
  optionalMobileB2LockedPageSeen: boolean
  optionalB1AttemptOutcome: string
  optionalB1BlockedWhileLocked: boolean
  optionalWebUnlocked: boolean
  optionalMobileB1HomeAfterUnlock: boolean
}
const checks: S12Checks = {
  b1UserName: '',
  b2UserName: '',
  b1UserId: '',
  b2UserId: '',
  mobileDeviceIdAfterB1Login: '',
  mobileDeviceIdAfterLogout: '',
  mobileDeviceIdAfterB2Login: '',
  deviceIdStable: false,
  target: null,
  mobileUserAfterB1Login: '',
  mobileUserAfterB2Login: '',
  dbUserDeviceUsersAfterB1: [],
  dbUserDeviceUsersAfterB2: [],
  dbHistoryHasB1B2: false,
  historyApiCodeAfterB1: 0,
  historyApiRowsAfterB1: 0,
  historyApiUsernamesAfterB1: [],
  historyApiCodeAfterB2: 0,
  historyApiRowsAfterB2: 0,
  historyApiUsernamesAfterB2: [],
  historyModalSeenAfterB2: false,
  historyModalHasBoth: false,
  optionalWebLocked: false,
  optionalMobileB2LockedPageSeen: false,
  optionalB1AttemptOutcome: '',
  optionalB1BlockedWhileLocked: false,
  optionalWebUnlocked: false,
  optionalMobileB1HomeAfterUnlock: false,
}

let hadFailure = false
let webDeviceId = ''
let target: TargetDeviceRow | null = null
let mobileRecording: ChildProcess | null = null
let cdp: Cdp | null = null
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null
let context: BrowserContext | null = null
let webPage: Page | null = null

async function cleanupWebDevice(deviceId: string): Promise<void> {
  try {
    await withRedis(async (client) => {
      await deleteDeviceScopedKeys(client, deviceId)
      await deleteRiskDeviceState(client, deviceId)
    })
    await withPg(async (pg) => deleteDeviceRow(pg, deviceId))
    mark('web.device.cleanup', { deviceId })
  } catch (error) {
    mark('web.device.cleanup.failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

async function stopScreenrecord(child: ChildProcess): Promise<void> {
  try {
    adbShell('pkill -INT screenrecord')
  } catch {
    /* ignore */
  }
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null) {
      resolve()
      return
    }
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

interface HistoryApiResult {
  code: number
  users: Array<{ id?: string; userName?: string }>
}

async function readHistoryFromUi(
  page: Page,
  targetId: string,
  trigger: () => Promise<void>,
): Promise<HistoryApiResult> {
  const historyResponse = page.waitForResponse(
    (response) =>
      response.url().includes(`/system/device/${targetId}/history-users`) &&
      response.request().method() === 'GET',
    { timeout: 30_000 },
  )
  await trigger()
  const response = await historyResponse
  const body = (await response.json()) as {
    code?: number
    data?: Array<{ id?: string; userName?: string }>
  }
  return { code: body.code ?? 0, users: body.data ?? [] }
}

async function closeVisibleHistoryModal(page: Page): Promise<void> {
  const modal = page.locator('.w-modal').filter({ hasText: '历史登录' }).first()
  if (await modal.isVisible().catch(() => false)) {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    if (await modal.isVisible().catch(() => false)) {
      await modal
        .locator('.w-base-close')
        .first()
        .click()
        .catch(() => undefined)
      await page.waitForTimeout(500)
    }
  }
}

async function main(): Promise<void> {
  const credentials = readCredentials()
  const accounts = JSON.parse(readFileSync(ACCOUNTS_PATH, 'utf8')) as {
    s12b1: MobileAccount
    s12b2: MobileAccount
  }
  const b1 = accounts.s12b1
  const b2 = accounts.s12b2
  checks.b1UserName = b1.userName
  checks.b2UserName = b2.userName
  checks.b1UserId = b1.userId
  checks.b2UserId = b2.userId
  mark('run.start', { webOrigin: WEB_ORIGIN, scenario: 'S12-device-history' })

  // ── 0. 手机清一次数据（新设备）→ 停在登录页；之后 B1→退出→B2 全程不再清数据 ─────────────
  await launchMobileFresh()
  if (cdp === null) throw new Error('mobile cdp missing')
  await waitForMobile(
    cdp,
    (s) => s.testids.includes('login-password-tab'),
    30_000,
    'fresh login capabilities',
  )
  await refreshScreenY()
  // 若设备遗留封禁/锁定异常，先在此提示（前置失败）
  mark('mobile.pre-roll.login.ready')

  // ── 1. Web：真实 UI 登录 → 应用内路由到设备管理（录屏从此刻开始）──────────────────────
  browser = await chromium.launch({ headless: true, args: [`--user-agent=${SIGN_USER_AGENT}`] })
  mark('web.browser.launched')
  context = await newBrowserContext(browser, {
    realIp: uniqueLocalIp(),
    viewport: { width: 1440, height: 900 },
    video: { dir: WEB_RAW_DIR, size: { width: 1440, height: 900 } },
  })
  const page = await context.newPage()
  webPage = page
  await installRecordingRedaction(context)
  const webContextStartedAt = Date.now()
  mark('web.record.start', { wall: new Date(webContextStartedAt).toISOString() })
  await loginViaUI(page)
  webDeviceId = await resolveDeviceId(page)
  mark('web.login.done', { deviceId: webDeviceId })
  const captured = captureEnvelopes(page)
  const listResponse = page
    .waitForResponse(
      (response) =>
        response.url().includes('/system/device/list') && response.request().method() === 'POST',
      { timeout: 45_000 },
    )
    .catch(() => null)
  await navigateInApp(page, '/system/device')
  const listResp = await listResponse
  if (listResp === null) throw new Error('应用内导航后未见 /system/device/list 响应')
  const listBody = (await listResp.json()) as { code?: number }
  await page.locator(SIDEBAR_MENU_SELECTOR).first().waitFor({ state: 'visible', timeout: 30_000 })
  mark('web.device.list', { code: listBody.code })
  await page.waitForTimeout(1000)
  const queryForm = page.locator('form').first()
  const nameInput = queryForm.locator('input').first()
  await nameInput.waitFor({ state: 'visible', timeout: 15_000 })

  // ── 2. 开始手机录屏；B1 首次登录（新设备）────────────────────────────────────────────
  mark('mobile.record.start')
  mobileRecording = spawn(
    ADB,
    [
      '-s',
      SERIAL,
      'shell',
      'screenrecord',
      '--time-limit',
      '240',
      '--bit-rate',
      '4M',
      REMOTE_RECORDING,
    ],
    { windowsHide: true, stdio: 'ignore' },
  )
  await sleep(1400)
  mark('flow.start')

  await loginMobileWithPassword(cdp, screenY, b1, 'b1-login')
  const b1State = await mobileState(cdp)
  checks.mobileDeviceIdAfterB1Login = b1State.deviceId
  checks.mobileUserAfterB1Login = await mobileSessionUser(cdp)
  if (!b1State.deviceId) throw new Error('B1 登录后 localStorage 无设备 id')
  mark('mobile.b1.home', {
    deviceId: b1State.deviceId,
    user: checks.mobileUserAfterB1Login,
  })
  let deviceRow: TargetDeviceRow | null = null
  for (let i = 0; i < 40; i++) {
    deviceRow = await loadDeviceRow(b1State.deviceId)
    if (deviceRow !== null) break
    await sleep(250)
  }
  if (deviceRow === null) throw new Error(`sys_device 无新设备行：${b1State.deviceId}`)
  if (deviceRow.locked || deviceRow.banned) throw new Error('前置失败：新设备处于锁定/封禁态')
  target = deviceRow
  checks.target = {
    id: deviceRow.id,
    deviceId: deviceRow.device_id,
    deviceName: deviceRow.device_name,
  }
  mark('target.device', {
    id: deviceRow.id,
    deviceId: deviceRow.device_id,
    deviceName: deviceRow.device_name,
  })
  for (let i = 0; i < 40; i++) {
    const users = await loadUserDeviceUsers(b1State.deviceId)
    checks.dbUserDeviceUsersAfterB1 = users.map((u) => u.userName)
    if (users.some((u) => u.userId === b1.userId)) break
    await sleep(250)
  }
  await sleep(1200)
  await screenshot('01-mobile-b1-home')

  // ── 3. Web：搜索目标设备 → 详情抽屉 → 历史登录用户（此时仅 B1 一行）──────────────────
  await nameInput.fill(deviceRow.device_name)
  const searchedList = page.waitForResponse(
    (response) =>
      response.url().includes('/system/device/list') && response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await nameInput.press('Enter')
  await searchedList
  mark('web.device.search', { deviceName: deviceRow.device_name })
  const card = page.locator('.w-card').filter({ hasText: deviceRow.device_name }).first()
  await expect(card, '搜索后设备卡片不可见').toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(1400)
  const readResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/system/device/${deviceRow!.id}`) &&
      response.request().method() === 'GET',
    { timeout: 30_000 },
  )
  await card.locator('button').first().click()
  await readResponse
  const drawer = page.locator('.w-drawer')
  const footerButtons = drawer.locator('.w-drawer-footer button')
  await expect(footerButtons.first(), '详情抽屉 footer 按钮未出现').toBeVisible({ timeout: 20_000 })
  await expect(drawer.getByText(deviceRow.device_id, { exact: true }).first()).toBeVisible({
    timeout: 15_000,
  })
  const footerTexts = (await footerButtons.allTextContents()).map((text) => text.trim())
  mark('web.device.drawer', { footerTexts })
  const historyButton = footerButtons.filter({ hasText: '历史登录人' }).first()
  await expect(historyButton, '详情抽屉缺少「查看历史登录人」按钮').toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(1200)

  const history1 = await readHistoryFromUi(page, deviceRow.id, async () => {
    await historyButton.click()
  })
  checks.historyApiCodeAfterB1 = history1.code
  checks.historyApiRowsAfterB1 = history1.users.length
  checks.historyApiUsernamesAfterB1 = history1.users
    .map((u) => u.userName ?? '')
    .filter((n) => n !== '')
  mark('web.history.afterB1', {
    code: history1.code,
    rows: history1.users.length,
    users: checks.historyApiUsernamesAfterB1,
  })
  if (history1.code !== 20000 || history1.users.length !== 1)
    throw new Error(`B1 后历史行数应为 1：code=${history1.code} rows=${history1.users.length}`)
  const historyModal1 = page.locator('.w-modal').filter({ hasText: '历史登录' }).first()
  await expect(historyModal1, '历史登录人弹层未出现').toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(1600)
  await page.screenshot({ path: path.join(SHOTS_DIR, '01-web-history-after-b1.png') })
  await closeVisibleHistoryModal(page)
  await page.waitForTimeout(500)

  // ── 4. 手机：应用内退出 B1（不清数据）→ 登录 B2 → 设备 id 不变 ─────────────────────────
  await tapMobileByText(cdp, screenY, '.actions button', '退出登录', 'b1-logout')
  let mobile = await waitForMobile(cdp, (s) => s.login, 15_000, 'login after b1 logout')
  checks.mobileDeviceIdAfterLogout = mobile.deviceId
  mark('mobile.b1.logged-out', { deviceId: mobile.deviceId, hash: mobile.hash })
  await sleep(1200)
  await screenshot('02-mobile-b1-logged-out')
  if (mobile.deviceId !== checks.mobileDeviceIdAfterB1Login)
    throw new Error('B1 退出后设备 id 发生变化（应用内退出不应换设备）')

  await loginMobileWithPassword(cdp, screenY, b2, 'b2-login')
  mobile = await waitForMobile(cdp, (s) => s.home, 12_000, 'b2 home settled')
  checks.mobileDeviceIdAfterB2Login = mobile.deviceId
  checks.mobileUserAfterB2Login = await mobileSessionUser(cdp)
  checks.deviceIdStable =
    checks.mobileDeviceIdAfterB1Login !== '' &&
    checks.mobileDeviceIdAfterB1Login === checks.mobileDeviceIdAfterLogout &&
    checks.mobileDeviceIdAfterLogout === checks.mobileDeviceIdAfterB2Login
  mark('mobile.b2.home', {
    deviceId: mobile.deviceId,
    user: checks.mobileUserAfterB2Login,
    deviceIdStable: checks.deviceIdStable,
  })
  if (!checks.deviceIdStable) throw new Error('B1→B2 同设备 deviceId 不一致')
  if (checks.mobileUserAfterB2Login !== b2.userName) throw new Error('B2 登录后首页用户不匹配')
  for (let i = 0; i < 40; i++) {
    const users = await loadUserDeviceUsers(mobile.deviceId)
    checks.dbUserDeviceUsersAfterB2 = users.map((u) => u.userName)
    if (users.some((u) => u.userId === b1.userId) && users.some((u) => u.userId === b2.userId)) {
      break
    }
    await sleep(250)
  }
  checks.dbHistoryHasB1B2 =
    checks.dbUserDeviceUsersAfterB2.includes(b1.userName) &&
    checks.dbUserDeviceUsersAfterB2.includes(b2.userName)
  mark('db.user.device.history', {
    users: checks.dbUserDeviceUsersAfterB2,
    hasBoth: checks.dbHistoryHasB1B2,
  })
  if (!checks.dbHistoryHasB1B2) throw new Error('sys_user_device 未同时出现 B1/B2')
  await sleep(1200)
  await screenshot('03-mobile-b2-home')

  // ── 5. Web：再次读取历史登录用户（2 行 B1+B2）──────────────────────────────────────────
  const history2 = await readHistoryFromUi(page, deviceRow.id, async () => {
    await historyButton.click()
  })
  checks.historyApiCodeAfterB2 = history2.code
  checks.historyApiRowsAfterB2 = history2.users.length
  checks.historyApiUsernamesAfterB2 = history2.users
    .map((u) => u.userName ?? '')
    .filter((n) => n !== '')
  checks.historyModalSeenAfterB2 = await page
    .locator('.w-modal')
    .filter({ hasText: '历史登录' })
    .first()
    .isVisible()
    .catch(() => false)
  const modalText = (
    (await page
      .locator('.w-modal')
      .filter({ hasText: '历史登录' })
      .first()
      .textContent()
      .catch(() => '')) ?? ''
  ).replace(/\s+/g, ' ')
  checks.historyModalHasBoth = modalText.includes(b1.userName) && modalText.includes(b2.userName)
  mark('web.history.afterB2', {
    code: history2.code,
    rows: history2.users.length,
    users: checks.historyApiUsernamesAfterB2,
    modalSeen: checks.historyModalSeenAfterB2,
    modalHasBoth: checks.historyModalHasBoth,
  })
  if (history2.code !== 20000 || history2.users.length !== 2)
    throw new Error(`B1+B2 后历史行数应为 2：code=${history2.code} rows=${history2.users.length}`)
  const wantUsers = [b1.userName, b2.userName].sort()
  if (JSON.stringify([...checks.historyApiUsernamesAfterB2].sort()) !== JSON.stringify(wantUsers))
    throw new Error(`历史用户不匹配：${checks.historyApiUsernamesAfterB2.join(',')}`)
  await page.waitForTimeout(2200)
  await page.screenshot({ path: path.join(SHOTS_DIR, '02-web-history-two-accounts.png') })

  // ── 6. 可选：Web 锁定设备 → B2 立即 40606 → 退出后 B1 同设备仍无法绕过 → 解锁恢复 ────
  await closeVisibleHistoryModal(page)
  await page.waitForTimeout(700)
  const lockPath = `/system/device/${deviceRow.id}/lock`
  const lockButton = drawer
    .locator('.w-drawer-footer button')
    .filter({ hasText: '锁定设备' })
    .first()
  await expect(lockButton, '详情抽屉缺少「锁定设备」按钮').toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(800)
  await lockButton.click()
  const confirmLock = page.locator('.w-dialog__action button:visible').last()
  await expect(confirmLock, '锁定确认框未出现').toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(800)
  await confirmLock.click()
  mark('web.lock.confirm.clicked')
  await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(lockPath) && entry.code === 40119,
    30_000,
  )
  mark('web.lock.40119')
  await completeSensitiveVerifyWithTotp(page, credentials.totpSecret)
  mark('web.lock.stepup.done')
  await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(lockPath) && entry.code === 20000,
    45_000,
  )
  mark('web.lock.success')
  await page.waitForTimeout(1300)
  const lockedRow = await loadDeviceRow(deviceRow.device_id)
  checks.optionalWebLocked = lockedRow?.locked === true
  mark('db.locked.verified', { locked: lockedRow?.locked ?? null })
  if (!checks.optionalWebLocked) throw new Error('Web 锁定后 DB sys_device.locked 仍为 false')

  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'b2-profile-entry')
  mobile = await waitForMobile(cdp, (s) => s.lockedPage, 25_000, 'device-locked page (b2)')
  checks.optionalMobileB2LockedPageSeen = true
  mark('mobile.b2.device-locked', { hash: mobile.hash })
  await sleep(2200)
  await screenshot('04-mobile-b2-device-locked')

  await tapMobile(cdp, screenY, '[data-testid=device-locked-logout]', 'device-locked-logout-b2')
  mobile = await waitForMobile(cdp, (s) => s.login, 15_000, 'login after locked-logout b2')
  mark('mobile.b2.locked.logout', { deviceId: mobile.deviceId })
  if (mobile.deviceId !== checks.mobileDeviceIdAfterB1Login)
    throw new Error('设备锁定页退出后 deviceId 变化')
  await sleep(900)
  await submitMobilePassword(cdp, screenY, b1, 'b1-while-locked')
  let b1LockedOutcome: string
  try {
    const outcome = await waitForMobile(
      cdp,
      (s) => s.home || s.lockedPage || s.loginError !== '',
      25_000,
      'b1 outcome while locked',
    )
    if (outcome.lockedPage) {
      b1LockedOutcome = 'login→device-locked(40606)'
      checks.optionalB1BlockedWhileLocked = true
    } else if (outcome.home) {
      b1LockedOutcome = 'login→home; 随后点资料→40606'
      await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'b1-profile-while-locked')
      mobile = await waitForMobile(cdp, (s) => s.lockedPage, 25_000, 'device-locked page (b1)')
      checks.optionalB1BlockedWhileLocked = true
    } else {
      b1LockedOutcome = `loginError:${outcome.loginError.slice(0, 80)}`
      checks.optionalB1BlockedWhileLocked = true
    }
  } catch (error) {
    const state = await mobileState(cdp)
    b1LockedOutcome = `timeout:${error instanceof Error ? error.message : String(error)}`
    checks.optionalB1BlockedWhileLocked = state.lockedPage || state.loginError !== ''
  }
  checks.optionalB1AttemptOutcome = b1LockedOutcome
  mark('mobile.b1.while-locked', { outcome: b1LockedOutcome })
  await sleep(1800)
  await screenshot('05-mobile-b1-blocked-while-locked')
  mobile = await mobileState(cdp)
  if (mobile.login) {
    // 若登录端点直接拒绝且停留在登录页，也说明无法绕过；截屏后继续解锁。
    await sleep(600)
  }

  // Web 解锁：锁定后列表刷新 / 抽屉关闭，按详情重新打开 → 解锁设备（40119→TOTP→20000）
  await page.waitForTimeout(600)
  let cardAfterLock = page.locator('.w-card').filter({ hasText: deviceRow.device_name }).first()
  const cardVisible = await cardAfterLock
    .waitFor({ state: 'visible', timeout: 8_000 })
    .then(() => true)
    .catch(() => false)
  if (!cardVisible) {
    await nameInput.fill(deviceRow.device_name)
    const again = page.waitForResponse(
      (response) =>
        response.url().includes('/system/device/list') && response.request().method() === 'POST',
      { timeout: 30_000 },
    )
    await nameInput.press('Enter')
    await again
    cardAfterLock = page.locator('.w-card').filter({ hasText: deviceRow.device_name }).first()
    await expect(cardAfterLock, '锁定后重新搜索不到设备卡片').toBeVisible({ timeout: 20_000 })
  }
  await page.waitForTimeout(700)
  const readAgain = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/system/device/${deviceRow!.id}`) &&
      response.request().method() === 'GET',
    { timeout: 30_000 },
  )
  await cardAfterLock.locator('button').first().click()
  await readAgain
  const drawer2 = page.locator('.w-drawer')
  const footerButtons2 = drawer2.locator('.w-drawer-footer button')
  await expect(footerButtons2.first(), '解锁抽屉 footer 按钮未出现').toBeVisible({
    timeout: 20_000,
  })
  const unlockText = ((await footerButtons2.first().textContent()) ?? '').trim()
  mark('web.unlock.drawer', { firstFooterText: unlockText })
  if (!unlockText.includes('解锁'))
    throw new Error(`已锁定设备的详情首按钮不是「解锁」：${unlockText}`)
  await page.waitForTimeout(1200)
  const unlockPath = `/system/device/${deviceRow.id}/unlock`
  await footerButtons2.first().click()
  const confirmUnlock = page.locator('.w-dialog__action button:visible').last()
  await expect(confirmUnlock, '解锁确认框未出现').toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(900)
  await confirmUnlock.click()
  mark('web.unlock.confirm.clicked')
  await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(unlockPath) && entry.code === 40119,
    30_000,
  )
  mark('web.unlock.40119')
  await completeSensitiveVerifyWithTotp(page, credentials.totpSecret)
  mark('web.unlock.stepup.done')
  await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(unlockPath) && entry.code === 20000,
    45_000,
  )
  mark('web.unlock.success')
  await page.waitForTimeout(1200)
  const unlockedRow = await loadDeviceRow(deviceRow.device_id)
  checks.optionalWebUnlocked = unlockedRow?.locked === false
  mark('db.unlocked.verified', { locked: unlockedRow?.locked ?? null })
  if (!checks.optionalWebUnlocked) throw new Error('Web 解锁后 DB sys_device.locked 仍为 true')

  // 手机恢复：锁定页「重新检测」；若之前停留在登录页则重新登录 B1
  mobile = await mobileState(cdp)
  if (mobile.lockedPage) {
    if (checks.optionalB1AttemptOutcome.startsWith('login→device-locked')) {
      // B1 的登录在锁定期间被 40606 拒绝，没有有效会话：解锁后先在锁定页退出，再登录 B1。
      await tapMobile(
        cdp,
        screenY,
        '[data-testid=device-locked-logout]',
        'device-locked-logout-b1-after-unlock',
      )
      await waitForMobile(cdp, (s) => s.login, 15_000, 'login after locked logout (b1)')
      await sleep(900)
      await loginMobileWithPassword(cdp, screenY, b1, 'b1-after-unlock')
      mobile = await waitForMobile(cdp, (s) => s.home, 12_000, 'b1 home after relogin')
    } else {
      await tapMobile(cdp, screenY, '[data-testid=device-locked-recheck]', 'device-locked-recheck')
      mobile = await waitForMobile(cdp, (s) => s.home, 25_000, 'b1 home after recheck')
    }
  } else if (mobile.login || mobile.loginError !== '') {
    await loginMobileWithPassword(cdp, screenY, b1, 'b1-after-unlock')
    mobile = await waitForMobile(cdp, (s) => s.home, 12_000, 'b1 home after relogin')
  }
  if (mobile.home) {
    const user = await mobileSessionUser(cdp)
    checks.optionalMobileB1HomeAfterUnlock = user === b1.userName
    mark('mobile.b1.home.after.unlock', { user })
    if (!checks.optionalMobileB1HomeAfterUnlock) throw new Error('解锁恢复后首页用户不是 B1')
  } else {
    throw new Error(`解锁后手机未回首页：${JSON.stringify(mobile).slice(0, 300)}`)
  }
  await sleep(1800)
  await screenshot('06-mobile-b1-home-after-unlock')

  mark('run.flow.complete')
}

function cleanupHandles(): {
  target: TargetDeviceRow | null
  browser: Awaited<ReturnType<typeof chromium.launch>> | null
  context: BrowserContext | null
  webPage: Page | null
  mobileRecording: ChildProcess | null
  cdp: Cdp | null
} {
  return { target, browser, context, webPage, mobileRecording, cdp }
}

try {
  await main()
} catch (error) {
  hadFailure = true
  mark('run.failed', { error: error instanceof Error ? error.message : String(error) })
  console.error(error)
}

try {
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
} catch (error) {
  console.error('checks write failed', error)
  hadFailure = true
}
try {
  const handles = cleanupHandles()
  let webVideoOut = ''
  if (handles.mobileRecording) {
    mark('mobile.record.stop')
    await stopScreenrecord(handles.mobileRecording)
    try {
      const pulled = spawnSync(
        ADB,
        ['-s', SERIAL, 'pull', REMOTE_RECORDING, path.join(MOBILE_RAW_DIR, 'screenrecord.mp4')],
        { encoding: 'utf8', windowsHide: true, timeout: 60_000 },
      )
      if (pulled.status !== 0) throw new Error(String(pulled.stderr || pulled.stdout).slice(0, 200))
      adbShell(`rm -f ${REMOTE_RECORDING}`)
      mark('mobile.record.pulled', {
        bytes: statSync(path.join(MOBILE_RAW_DIR, 'screenrecord.mp4')).size,
      })
    } catch (error) {
      mark('mobile.record.pull.failed', {
        error: error instanceof Error ? error.message : String(error),
      })
      hadFailure = true
    }
  }
  if (handles.webPage) {
    const video = handles.webPage.video()
    if (handles.context) await handles.context.close().catch(() => undefined)
    if (video) {
      const rawPath = await video.path().catch(() => '')
      if (
        rawPath &&
        existsSync(rawPath) &&
        rawPath !== path.join(WEB_RAW_DIR, 'web-1440x900.webm')
      ) {
        try {
          renameSync(rawPath, path.join(WEB_RAW_DIR, 'web-1440x900.webm'))
        } catch {
          /* keep existing */
        }
      }
      webVideoOut = path.join(WEB_RAW_DIR, 'web-1440x900.webm')
    }
    mark('web.record.stop', { bytes: existsSync(webVideoOut) ? statSync(webVideoOut).size : 0 })
  }
  if (handles.browser) await handles.browser.close().catch(() => undefined)
  const targetDevice = handles.target
  if (targetDevice) {
    const row = await loadDeviceRow(targetDevice.device_id).catch(() => null)
    if (row?.locked) {
      await withPg(async (pg) => {
        await pg.query('UPDATE sys_device SET locked = false WHERE device_id = $1', [
          targetDevice.device_id,
        ])
      })
      await withRedis(async (client) => {
        await client.del([`SYSTEM:DEVICE:${targetDevice.device_id}`])
      })
      mark('recovery.db-unlock', { deviceName: targetDevice.device_name })
    }
  }
  if (webDeviceId) await cleanupWebDevice(webDeviceId)
  const cleanupCdp = handles.cdp
  if (cleanupCdp) {
    try {
      const state = await mobileState(cleanupCdp)
      if (state.lockedPage) {
        await tapMobile(
          cleanupCdp,
          screenY,
          '[data-testid=device-locked-recheck]',
          'recovery-recheck',
        )
        await sleep(2000)
        mark('recovery.mobile-recheck', { testids: (await mobileState(cleanupCdp)).testids })
      } else if (state.login) {
        await tapMobile(
          cleanupCdp,
          screenY,
          '[data-testid=login-password-tab]',
          'recovery-password-tab',
        )
      }
    } catch {
      /* ignore cleanup read errors */
    }
    cleanupCdp.close()
  }
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        ok: !hadFailure,
        scenario: 'S12-device-history',
        startedAt: new Date(scriptStart).toISOString(),
        finishedAt: new Date().toISOString(),
        web: {
          origin: WEB_ORIGIN,
          viewport: '1440x900',
          raw: 'web-raw/web-1440x900.webm',
          bytes: existsSync(webVideoOut) ? statSync(webVideoOut).size : 0,
        },
        mobile: {
          serial: SERIAL,
          raw: 'mobile-raw/screenrecord.mp4',
          bytes: existsSync(path.join(MOBILE_RAW_DIR, 'screenrecord.mp4'))
            ? statSync(path.join(MOBILE_RAW_DIR, 'screenrecord.mp4')).size
            : 0,
        },
        target: targetDevice
          ? {
              id: targetDevice.id,
              deviceId: targetDevice.device_id,
              deviceName: targetDevice.device_name,
            }
          : null,
        events: 'events.json',
        checks: existsSync(path.join(OUT, 'checks.json'))
          ? JSON.parse(readFileSync(path.join(OUT, 'checks.json'), 'utf8'))
          : null,
      },
      null,
      2,
    )}\n`,
  )
  mark('run.end', { ok: !hadFailure })
} catch (cleanupError) {
  console.error('cleanup failed', cleanupError)
  hadFailure = true
}
if (hadFailure) process.exitCode = 1
