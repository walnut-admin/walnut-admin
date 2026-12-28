import type { BrowserContext, Page } from '@playwright/test'
/**
 * Round19 · S02 跨端分栏真实联动录制（Web 真实 UI × Android AVD 已登录账号 B）：
 * Web 设备管理封禁设备 A → 手机 B 受保护请求 40607 进入封禁页 → Web 解禁 → 手机退出登录并用 B 重新登录。
 * 前置：AVD 已登录首页；default E2E 后端 3001、静态代理 4173 在跑；`.auth/credentials.json` 就绪。
 * 运行：`node apps/e2e/scripts/round19-recording/record-s02-ban.ts`（前置：accounts.json 的 s02 账号）
 * 输出：`verification-artifacts/round19/recording/s02-ban/`。
 * 安全边界：只走本机 E2E 隔离栈；凭据只读入内存，事件日志只记设备标识 / 名称 / 响应码。
 * LINK: apps/docs/src/zh-CN/content/monorepo/cross-end-video-playbook.md
 */
import type { ChildProcess } from 'node:child_process'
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
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s02-ban')
const WEB_RAW_DIR = path.join(OUT, 'web-raw')
const MOBILE_RAW_DIR = path.join(OUT, 'mobile-raw')
const SHOTS_DIR = path.join(OUT, 'screenshots')
const LOG_DIR = path.join(OUT, 'logs')
for (const dir of [OUT, WEB_RAW_DIR, MOBILE_RAW_DIR, SHOTS_DIR, LOG_DIR])
  mkdirSync(dir, { recursive: true })

const ADB = path.join(
  process.env.ANDROID_HOME ?? 'C:/Users/tron/AppData/Local/walnut-android/sdk',
  'platform-tools',
  'adb.exe',
)
const SERIAL = process.env.ANDROID_SERIAL ?? 'emulator-5554'
const CDP_PORT = 9222
const APP_ID = 'com.walnut.mobile'
const REMOTE_RECORDING = '/sdcard/r19-s02-device-ban.mp4'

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
  const remote = `/sdcard/r17c-${Date.now()}.png`
  adbShell(`screencap -p ${remote}`)
  const local = path.join(SHOTS_DIR, `${name}.png`)
  runAdb(['pull', remote, local], 30_000)
  adbShell(`rm -f ${remote}`)
  mark('mobile.screenshot', { name, bytes: existsSync(local) ? statSync(local).size : 0 })
}

/** WebView Chrome DevTools Protocol（与 round13-media mobile 采集同一套：adb forward + WebSocket）。 */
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
    if (typeof desc.screenY === 'number') screenY = desc.screenY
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
      /* WebView 路由切换瞬间 */
    }
    await sleep(350)
  }
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last)?.slice(0, 400)}`)
}
/** 真实 adb input tap（不是 JS click）：先滚到视口内取 rect，再换算物理坐标。 */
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
  await sleep(700)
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

async function stopScreenrecord(child: ChildProcess): Promise<void> {
  try {
    adbShell('pkill -INT screenrecord')
  } catch {
    /* screenrecord 可能已自行结束（time-limit） */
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

let hadFailure = false
let webDeviceId = ''
let target: TargetDeviceRow | null = null
let mobileRecording: ChildProcess | null = null
let cdp: Cdp | null = null
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null
let context: BrowserContext | null = null
let webPage: Page | null = null

async function typeIntoMobile(
  cdp: Cdp,
  screenY: number,
  selector: string,
  value: string,
  label: string,
): Promise<void> {
  await tapMobile(cdp, screenY, selector, label)
  await sleep(250)
  await cdp.send('Input.insertText', { text: value })
  await sleep(300)
  const length = await cdp.evaluate<number>(
    `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e ? e.value.length : -1 })()`,
  )
  if (length !== value.length) throw new Error(`mobile type mismatch for ${selector}: ${length}`)
}

async function tapMobileByText(
  cdp: Cdp,
  screenY: number,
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
  const y = Math.round(screenY + (rect.y + rect.h / 2) * rect.dpr)
  mark('mobile.tap', { label, x, y })
  adbShell(`input tap ${x} ${y}`)
  await sleep(700)
}

async function loginMobileWithPassword(
  cdp: Cdp,
  screenY: number,
  account: { userName: string; password: string },
  tag: string,
): Promise<MobileUiState> {
  await waitForMobile(
    cdp,
    (s) => s.testids.includes('login-password-tab'),
    15_000,
    `${tag}: password tab`,
  )
  await tapMobile(cdp, screenY, '[data-testid=login-password-tab]', `${tag}-password-tab`)
  await waitForMobile(
    cdp,
    (s) => s.testids.includes('password-identifier'),
    8_000,
    `${tag}: password form`,
  )
  await typeIntoMobile(
    cdp,
    screenY,
    '[data-testid=password-identifier]',
    account.userName,
    `${tag}-identifier`,
  )
  await typeIntoMobile(
    cdp,
    screenY,
    '[data-testid=password-input]',
    account.password,
    `${tag}-password`,
  )
  await tapMobile(cdp, screenY, '[data-testid=password-login-submit]', `${tag}-submit`)
  const result = await waitForMobile(
    cdp,
    (s) => s.home || s.loginError !== '',
    45_000,
    `${tag}: home after login`,
  )
  if (!result.home)
    throw new Error(`${tag}: mobile login failed: ${result.loginError.slice(0, 120)}`)
  await waitForMobile(cdp, (s) => s.home, 15_000, `${tag}: home settled`)
  return result
}

interface S02Account {
  userName: string
  password: string
  userId: string
}

interface S02Checks {
  bannedAfterWebBan: boolean
  unbannedAfterWebUnban: boolean
  mobileBlockedPageSeen: boolean
  mobileLoggedOut: boolean
  mobileReloginHome: boolean
  mobileProfileAfterRelogin: boolean
  target: { id: string; deviceId: string; deviceName: string } | null
}

async function main(): Promise<void> {
  for (const dir of [WEB_RAW_DIR, MOBILE_RAW_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  rmSync(REMOTE_RECORDING, { force: true })

  const credentials = readCredentials()
  const accounts = JSON.parse(
    readFileSync(path.join(REPO, 'verification-artifacts/round19/recording/accounts.json'), 'utf8'),
  ) as { s02: S02Account }
  const account = accounts.s02
  const checks: S02Checks = {
    bannedAfterWebBan: false,
    unbannedAfterWebUnban: false,
    mobileBlockedPageSeen: false,
    mobileLoggedOut: false,
    mobileReloginHome: false,
    mobileProfileAfterRelogin: false,
    target: null,
  }
  mark('run.start', { webOrigin: WEB_ORIGIN, scenario: 'S02-device-ban' })

  // ── 0. 手机 CDP：确保已登录账号 B（app-user）并停在首页 ───────────────────────────
  const appPid = adbShell(`pidof ${APP_ID}`).trim()
  if (!appPid) throw new Error(`${APP_ID} 未在前台运行`)
  try {
    runAdb(['forward', '--remove', `tcp:${CDP_PORT}`])
  } catch {
    /* no existing forward */
  }
  runAdb(['forward', `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${appPid}`])
  await sleep(600)
  const connected = await connectCdp()
  cdp = connected.cdp
  const screenY = connected.screenY
  let mobile = await waitForMobile(
    cdp,
    (state) => state.home || state.profile || state.blockedPage || state.login,
    20_000,
    'mobile app shell',
  )
  if (!mobile.deviceId) throw new Error('WebView localStorage 没有 WALNUT_MOBILE_APP_DEVICE_ID')
  target = await loadDeviceRow(mobile.deviceId)
  if (!target) throw new Error(`sys_device 没有 AVD 设备行：${mobile.deviceId}`)
  if (target.banned) throw new Error(`前置失败：AVD 设备 ${target.device_name} 仍处于封禁态`)
  mark('target.device', {
    id: target.id,
    deviceId: target.device_id,
    deviceName: target.device_name,
    banned: target.banned,
  })
  checks.target = { id: target.id, deviceId: target.device_id, deviceName: target.device_name }

  if (mobile.profile) {
    await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'pre-roll-profile-back')
    mobile = await waitForMobile(cdp, (state) => state.home, 12_000, 'home before pre-roll')
  }
  if (mobile.blockedPage) throw new Error('前置失败：手机停在设备封禁页，先解禁并登录账号 B')
  let currentUser = ''
  if (mobile.home) {
    currentUser = await cdp.evaluate<string>(
      `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
    )
  }
  if (!mobile.home || currentUser !== account.userName) {
    if (mobile.home) {
      mark('pre-roll.logout-current', { currentUser })
      await tapMobileByText(cdp, screenY, '.actions button', '退出登录', 'pre-roll-logout')
      mobile = await waitForMobile(cdp, (state) => state.login, 15_000, 'login after logout')
      await sleep(1000)
    }
    await loginMobileWithPassword(cdp, screenY, account, 'pre-roll')
    mark('pre-roll.login.ready', { userName: account.userName })
    await sleep(800)
  } else {
    mark('pre-roll.already-logged-in', { userName: currentUser })
  }
  mobile = await waitForMobile(cdp, (state) => state.home, 12_000, 'home for preflight')
  const sessionUser = await cdp.evaluate<string>(
    `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
  )
  if (sessionUser !== account.userName)
    throw new Error(`前置失败：AVD 当前登录用户 ${sessionUser} ≠ 目标账号 B ${account.userName}`)

  // 前置探针：首页 → 个人资料 → 返回
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'preflight-profile-entry')
  mobile = await waitForMobile(
    cdp,
    (state) => state.profile || state.login,
    20_000,
    'preflight profile',
  )
  if (!mobile.profile) throw new Error('前置失败：账号 B 手机会话已失效（点个人资料落到登录页）')
  await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'preflight-profile-back')
  await waitForMobile(cdp, (state) => state.home, 12_000, 'home after preflight')
  mark('mobile.session.preflight.ok')
  await sleep(400)

  // ── 1. 开始手机录屏 ──────────────────────────────────────────────────────────────
  await sleep(800)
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
  await sleep(1500)

  // ── 2. Web：真实 UI 登录 → 应用内侧边栏进入设备管理 → 搜索 → 详情 ────────────────
  browser = await chromium.launch({
    headless: true,
    args: [`--user-agent=${SIGN_USER_AGENT}`],
  })
  const webStartedAt = Date.now()
  mark('web.record.start', { wall: new Date(webStartedAt).toISOString() })
  context = await newBrowserContext(browser, {
    realIp: uniqueLocalIp(),
    viewport: { width: 1440, height: 900 },
    video: { dir: WEB_RAW_DIR, size: { width: 1440, height: 900 } },
  })
  const page = await context.newPage()
  webPage = page
  await installRecordingRedaction(context)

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
  // 应用内路由导航（不做整页 reload，避免 bootstrap 窗口的公共语言请求边界）。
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
  await nameInput.fill(target.device_name)
  const searchedList = page.waitForResponse(
    (response) =>
      response.url().includes('/system/device/list') && response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await nameInput.press('Enter')
  await searchedList
  mark('web.device.search', { deviceName: target.device_name })
  const card = page.locator('.w-card').filter({ hasText: target.device_name }).first()
  await expect(card, '搜索后设备卡片不可见').toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(1400)

  const readResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/system/device/${target!.id}`) &&
      response.request().method() === 'GET',
    { timeout: 30_000 },
  )
  await card.locator('button').first().click()
  await readResponse
  const drawer = page.locator('.w-drawer')
  const footerButtons = drawer.locator('.w-drawer-footer button')
  await expect(footerButtons.first(), '详情抽屉 footer 按钮未出现').toBeVisible({ timeout: 20_000 })
  const footerTexts = (await footerButtons.allTextContents()).map((text) => text.trim())
  mark('web.device.drawer', { footerTexts })
  const banButton = footerButtons.filter({ hasText: '封禁设备' }).first()
  await expect(banButton, '详情抽屉缺少「封禁设备」按钮').toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(1400)

  // ── 3. Web 封禁（40119 → TOTP → 20000）──────────────────────────────────────────
  const banPath = `/system/device/${target.id}/ban`
  await banButton.click()
  const confirmButton = page.locator('.w-dialog__action button:visible').last()
  await expect(confirmButton, '封禁确认框未出现').toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(900)
  await confirmButton.click()
  mark('web.ban.confirm.clicked')
  await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(banPath) && entry.code === 40119,
    30_000,
  )
  mark('web.ban.40119')
  await completeSensitiveVerifyWithTotp(page, credentials.totpSecret)
  mark('web.ban.stepup.done')
  await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(banPath) && entry.code === 20000,
    45_000,
  )
  mark('web.ban.success')
  await page.waitForTimeout(1400)

  const bannedRow = await loadDeviceRow(target.device_id)
  if (!bannedRow?.banned) throw new Error('UI 封禁后 DB sys_device.banned 仍为 false')
  checks.bannedAfterWebBan = true
  mark('db.banned.verified', { banned: bannedRow.banned, locked: bannedRow.locked })

  // ── 4. 手机：点个人资料 → 40607 / 40102+deviceBanned → 设备封禁页 ──────────────────
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'profile-entry')
  mobile = await waitForMobile(cdp, (state) => state.blockedPage, 25_000, 'device-blocked page')
  checks.mobileBlockedPageSeen = true
  mark('mobile.device-blocked.visible', { hash: mobile.hash })
  await sleep(2600)
  await screenshot('01-mobile-device-blocked')

  // ── 5. Web：重新打开详情 → 解禁（40119 → TOTP → 20000）───────────────────────────
  await page.waitForTimeout(600)
  const cardAfterBan = page.locator('.w-card').filter({ hasText: target.device_name }).first()
  const cardVisible = await cardAfterBan
    .waitFor({ state: 'visible', timeout: 8_000 })
    .then(() => true)
    .catch(() => false)
  if (!cardVisible) {
    await nameInput.fill(target.device_name)
    const again = page.waitForResponse(
      (response) =>
        response.url().includes('/system/device/list') && response.request().method() === 'POST',
      { timeout: 30_000 },
    )
    await nameInput.press('Enter')
    await again
  }
  const readAgain = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/system/device/${target!.id}`) &&
      response.request().method() === 'GET',
    { timeout: 30_000 },
  )
  await cardAfterBan.locator('button').first().click()
  await readAgain
  const drawer2 = page.locator('.w-drawer')
  const footerButtons2 = drawer2.locator('.w-drawer-footer button')
  await expect(footerButtons2.first(), '重新打开的详情抽屉未出现').toBeVisible({ timeout: 20_000 })
  const unbanButton = footerButtons2.filter({ hasText: '解禁设备' }).first()
  await expect(unbanButton, '封禁后详情抽屉缺少「解禁设备」按钮').toBeVisible({ timeout: 15_000 })
  mark('web.unban.drawer')
  await page.waitForTimeout(1000)

  const unbanPath = `/system/device/${target.id}/unban`
  await unbanButton.click()
  const confirmUnban = page.locator('.w-dialog__action button:visible').last()
  await expect(confirmUnban, '解禁确认框未出现').toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(900)
  await confirmUnban.click()
  mark('web.unban.confirm.clicked')
  await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(unbanPath) && entry.code === 40119,
    30_000,
  )
  mark('web.unban.40119')
  await completeSensitiveVerifyWithTotp(page, credentials.totpSecret)
  mark('web.unban.stepup.done')
  await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(unbanPath) && entry.code === 20000,
    45_000,
  )
  mark('web.unban.success')
  await page.waitForTimeout(1200)

  const unbannedRow = await loadDeviceRow(target.device_id)
  if (unbannedRow?.banned !== false) throw new Error('UI 解禁后 DB sys_device.banned 仍为 true')
  checks.unbannedAfterWebUnban = true
  mark('db.unbanned.verified', { banned: unbannedRow.banned })

  // ── 6. 手机：封禁页退出登录 → 用账号 B 重新登录 → 首页 → 资料 ──────────────────────
  await tapMobile(cdp, screenY, '[data-testid=device-blocked-logout]', 'device-blocked-logout')
  mobile = await waitForMobile(
    cdp,
    (state) => state.login,
    15_000,
    'login screen after blocked logout',
  )
  checks.mobileLoggedOut = true
  mark('mobile.logged.out', { hash: mobile.hash })
  await sleep(1400)
  await screenshot('02-mobile-login-after-logout')

  await loginMobileWithPassword(cdp, screenY, account, 'relogin')
  checks.mobileReloginHome = true
  mark('mobile.relogin.home', { userName: account.userName })
  await sleep(1200)
  await screenshot('03-mobile-home-after-relogin')

  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'profile-entry-after-relogin')
  mobile = await waitForMobile(cdp, (state) => state.profile, 15_000, 'profile after relogin')
  checks.mobileProfileAfterRelogin = true
  mark('mobile.profile.after.relogin', { hash: mobile.hash })
  await sleep(1600)
  await screenshot('04-mobile-profile-after-relogin')

  mark('run.flow.complete')
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
}

function cleanupHandles() {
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
          /* 同目录下已有同名文件时不覆盖 */
        }
      }
      webVideoOut = path.join(WEB_RAW_DIR, 'web-1440x900.webm')
    }
    mark('web.record.stop', { bytes: existsSync(webVideoOut) ? statSync(webVideoOut).size : 0 })
  }
  if (handles.browser) await handles.browser.close().catch(() => undefined)
  // 失败补偿：若流程中断时设备仍处于封禁态，恢复 banned=false 并清设备缓存（非演示路径，只做清理）。
  const targetDevice = handles.target
  if (targetDevice) {
    const row = await loadDeviceRow(targetDevice.device_id).catch(() => null)
    if (row?.banned) {
      await withPg(async (pg) => {
        await pg.query('UPDATE sys_device SET banned = false WHERE device_id = $1', [
          targetDevice.device_id,
        ])
      })
      await withRedis(async (client) => {
        await client.del([`SYSTEM:DEVICE:${targetDevice.device_id}`])
      })
      mark('recovery.db-unban', { deviceName: targetDevice.device_name })
    }
  }
  if (webDeviceId) await cleanupWebDevice(webDeviceId)
  const cleanupCdp = handles.cdp
  if (cleanupCdp) {
    try {
      const state = await mobileState(cleanupCdp)
      if (state.blockedPage) {
        await tapMobile(
          cleanupCdp,
          128,
          '[data-testid=device-blocked-logout]',
          'recovery-blocked-logout',
        )
        await sleep(1500)
        mark('recovery.mobile-logout', { testids: (await mobileState(cleanupCdp)).testids })
      }
      if (state.login) {
        await tapMobile(
          cleanupCdp,
          128,
          '[data-testid=login-password-tab]',
          'recovery-password-tab',
        )
      }
    } catch {
      /* 忽略收尾读取错误 */
    }
    cleanupCdp.close()
  }
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        ok: !hadFailure,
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
        target: targetDevice,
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
