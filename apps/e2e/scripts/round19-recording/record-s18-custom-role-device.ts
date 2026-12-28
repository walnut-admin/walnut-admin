/**
 * Round19 S18：自定义角色只凭显式权限管理设备（真实联动）。
 * 左 Web 自定义角色 A（仅 system:device:list/read/lock/unlock + data_scope=ALL，TOTP 登录）：
 *   设备列表 20000 → 搜索 B 设备 → 详情 → 锁定（40119 → TOTP → 20000）→ 解锁（40119 → TOTP → 20000）。
 * 右 Android AVD 模拟器（非真机）账号 B（app-user，无 TOTP）：B 点资料 → 40606 锁定页；
 *   A 解锁后 B「重新检测」→ 首页 → 资料恢复。跨账号、异设备、同一隔离栈同一次运行。
 * 改动前证据：同角色 A 权限串含 list/lock 仍被 @HasRole(root/developer/admin) 拒为 40106
 *   （before-change.json）；移除角色门后 after-change.json 记录 list/read 20000、lock/unlock 经 step-up 20000。
 * 凭据（accounts.json s18a/s18b）只读入内存；事件只记响应码/设备标识（deviceId 在 UI 上由脱敏 CSS 模糊）。
 */
import type { Browser, BrowserContext, Page } from '@playwright/test'
import type { ChildProcess } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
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
import { WEB_ORIGIN } from '../../scripts/env.ts'
import { installRecordingRedaction } from './redaction.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s18-custom-role-device')
const WEB_RAW_DIR = path.join(OUT, 'web-raw')
const MOBILE_RAW_DIR = path.join(OUT, 'mobile-raw')
const SHOTS_DIR = path.join(OUT, 'screenshots')
const LOG_DIR = path.join(OUT, 'logs')
for (const dir of [OUT, WEB_RAW_DIR, MOBILE_RAW_DIR, SHOTS_DIR, LOG_DIR]) {
  mkdirSync(dir, { recursive: true })
}

const ADB = path.join(
  process.env.ANDROID_HOME ?? 'C:/Users/tron/AppData/Local/walnut-android/sdk',
  'platform-tools',
  'adb.exe',
)
const SERIAL = process.env.ANDROID_SERIAL ?? 'emulator-5554'
const CDP_PORT = 9222
const APP_ID = 'com.walnut.mobile'
const REMOTE_RECORDING = '/sdcard/r19-s18-custom-role-device.mp4'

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
    `[${((t - scriptStart) / 1000).toFixed(1).padStart(6)}s] ${event}${detail ? ` ${JSON.stringify(detail).slice(0, 260)}` : ''}`,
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
async function shotMobile(name: string): Promise<void> {
  const result = spawnSync(ADB, ['-s', SERIAL, 'exec-out', 'screencap', '-p'], {
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  })
  if (result.status !== 0 || !Buffer.isBuffer(result.stdout) || result.stdout.length < 1000) {
    throw new Error(`screencap failed: status=${result.status} bytes=${result.stdout?.length ?? 0}`)
  }
  writeFileSync(path.join(SHOTS_DIR, `${name}.png`), result.stdout)
  mark('mobile.screenshot', { name, bytes: result.stdout.length })
}
async function shotWeb(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) })
  mark('web.screenshot', { name })
}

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
  let detectedScreenY = 128
  try {
    const desc = JSON.parse(target.description ?? '{}') as { screenY?: number }
    if (typeof desc.screenY === 'number' && desc.screenY > 0) detectedScreenY = desc.screenY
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
    if (result.exceptionDetails) {
      throw new Error(`CDP evaluate exception: ${expression.slice(0, 80)}`)
    }
    return ((result.result as { value?: unknown } | undefined)?.value ?? null) as T
  }
  return { cdp: { send, evaluate, close: () => ws.close() }, screenY: detectedScreenY }
}

interface MobileUiState {
  hash: string
  testids: string[]
  home: boolean
  profile: boolean
  lockedPage: boolean
  login: boolean
  loginError: string
  deviceId: string
  dpr: number
}
let cdp: Cdp | null = null
let screenY = 128
async function mobileState(): Promise<MobileUiState> {
  if (cdp === null) throw new Error('mobile cdp not ready')
  return cdp.evaluate<MobileUiState>(`(() => ({
    hash: location.hash,
    testids: [...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')),
    home: !!document.querySelector('[data-testid=home-screen]'),
    profile: !!document.querySelector('[data-testid=profile-screen]'),
    lockedPage: !!document.querySelector('[data-testid=device-locked-page]'),
    login: !!document.querySelector('[data-testid=login-screen]'),
    loginError: (document.querySelector('[data-testid=login-error]')?.textContent || '').trim(),
    deviceId: localStorage.getItem('WALNUT_MOBILE_APP_DEVICE_ID') || '',
    dpr: window.devicePixelRatio,
  }))()`)
}
async function waitForMobile(
  predicate: (state: MobileUiState) => boolean,
  timeoutMs: number,
  label: string,
): Promise<MobileUiState> {
  const started = Date.now()
  let last: MobileUiState | undefined
  while (Date.now() - started < timeoutMs) {
    try {
      last = await mobileState()
      if (predicate(last)) return last
    } catch {
      /* WebView 路由切换瞬间 */
    }
    await sleep(300)
  }
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last)?.slice(0, 400)}`)
}
async function refreshScreenY(): Promise<void> {
  try {
    const targets = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()) as Array<{
      type?: string
      description?: string
    }>
    const target = targets.find((item) => item.type === 'page')
    if (!target) return
    try {
      const desc = JSON.parse(target.description ?? '{}') as { screenY?: number }
      if (typeof desc.screenY === 'number' && desc.screenY > 0) screenY = desc.screenY
    } catch {
      /* keep */
    }
  } catch {
    /* keep */
  }
}
async function tapMobile(selector: string, label: string): Promise<void> {
  if (cdp === null) throw new Error('mobile cdp not ready')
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
  await sleep(350)
  const x = Math.round((rect.x + rect.w / 2) * rect.dpr)
  const y = Math.round(screenY + (rect.y + rect.h / 2) * rect.dpr)
  mark('mobile.tap', { label, x, y })
  adbShell(`input tap ${x} ${y}`)
  await sleep(650)
}
async function typeIntoMobile(selector: string, value: string, label: string): Promise<void> {
  if (cdp === null) throw new Error('mobile cdp not ready')
  await tapMobile(selector, label)
  await sleep(200)
  await cdp.send('Input.insertText', { text: value })
  await sleep(300)
  const length = await cdp.evaluate<number>(
    `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e ? e.value.length : -1 })()`,
  )
  if (length !== value.length) throw new Error(`mobile type mismatch for ${selector}: ${length}`)
}
async function mobileHasSelector(selector: string): Promise<boolean> {
  if (cdp === null) throw new Error('mobile cdp not ready')
  return cdp.evaluate<boolean>(`!!document.querySelector(${JSON.stringify(selector)})`)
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
  for (let i = 0; i < 30; i += 1) {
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
  for (let i = 0; i < 25; i += 1) {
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

interface StoredAccount {
  userName: string
  password: string
  userId: string
  roleId: string
  roleName?: string
  totpSecret?: string
  dataScope?: number
  grantedPermissions?: string[]
}
const accounts = JSON.parse(
  readFileSync(path.join(REPO, 'verification-artifacts/round19/recording/accounts.json'), 'utf8'),
) as { s18a: StoredAccount; s18b: StoredAccount }
const acctA = accounts.s18a
const acctB = accounts.s18b
const beforeChange = (() => {
  try {
    return JSON.parse(readFileSync(path.join(OUT, 'before-change.json'), 'utf8')) as {
      calls?: { deviceList?: { code?: number }; deviceLock?: { code?: number } }
      permissions?: { devicePermissions?: string[] }
    }
  } catch {
    return null
  }
})()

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
async function cleanupDevice(deviceId: string): Promise<void> {
  if (deviceId === '') return
  await withRedis(async (client) => {
    await deleteDeviceScopedKeys(client, deviceId)
    await deleteRiskDeviceState(client, deviceId)
  })
  await withPg(async (pg) => {
    await pg.query('DELETE FROM sys_user_device WHERE device_id = $1', [deviceId])
    await deleteDeviceRow(pg, deviceId)
  })
}

interface S18Checks {
  customRoleName: string
  customRoleId: string
  customRoleDataScope: number
  roleGrantedDevicePermissions: string[]
  beforeChangeListCode: number
  beforeChangeLockCode: number
  webLoginUser: string
  webLoginMfaVerified: boolean
  webDeviceId: string
  webDeviceListCode: number
  webDeviceSearchCode: number
  webTargetCardVisible: boolean
  webReadCode: number
  webLockChallengeCode: number
  webLockStepUpDone: boolean
  webLockCode: number
  dbLockedAfterWebLock: boolean
  dbBannedAfterWebLock: boolean
  mobileUserName: string
  mobileDeviceId: string
  mobileLockedPageSeen: boolean
  webUnlockChallengeCode: number
  webUnlockStepUpDone: boolean
  webUnlockCode: number
  dbLockedAfterWebUnlock: boolean
  dbBannedAfterWebUnlock: boolean
  mobileHomeAfterUnlock: boolean
  mobileProfileRecovered: boolean
  webRawBytes: number
  mobileRawBytes: number
}
const checks: S18Checks = {
  customRoleName: acctA.roleName ?? '',
  customRoleId: acctA.roleId,
  customRoleDataScope: acctA.dataScope ?? 0,
  roleGrantedDevicePermissions: acctA.grantedPermissions ?? [],
  beforeChangeListCode: beforeChange?.calls?.deviceList?.code ?? 0,
  beforeChangeLockCode: beforeChange?.calls?.deviceLock?.code ?? 0,
  webLoginUser: acctA.userName,
  webLoginMfaVerified: false,
  webDeviceId: '',
  webDeviceListCode: 0,
  webDeviceSearchCode: 0,
  webTargetCardVisible: false,
  webReadCode: 0,
  webLockChallengeCode: 0,
  webLockStepUpDone: false,
  webLockCode: 0,
  dbLockedAfterWebLock: false,
  dbBannedAfterWebLock: false,
  mobileUserName: '',
  mobileDeviceId: '',
  mobileLockedPageSeen: false,
  webUnlockChallengeCode: 0,
  webUnlockStepUpDone: false,
  webUnlockCode: 0,
  dbLockedAfterWebUnlock: true,
  dbBannedAfterWebUnlock: false,
  mobileHomeAfterUnlock: false,
  mobileProfileRecovered: false,
  webRawBytes: 0,
  mobileRawBytes: 0,
}

let browser: Browser | null = null
let context: BrowserContext | null = null
let page: Page | null = null
let webDeviceId = ''
let target: TargetDeviceRow | null = null
let mobileRecording: ChildProcess | null = null
let hadFailure = false

async function main(): Promise<void> {
  for (const dir of [WEB_RAW_DIR, MOBILE_RAW_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  mark('run.start', { scenario: 'S18-custom-role-device', adb: ADB, serial: SERIAL })

  // ── 1. 手机 B：清数据重开，真实 OPAQUE 密码登录（app-user、无 TOTP）───────────────────
  await launchMobileFresh()
  await waitForMobile(
    (state) =>
      state.testids.includes('login-password-tab') || state.testids.includes('password-identifier'),
    30_000,
    'mobile login screen',
  )
  await refreshScreenY()
  if (await mobileHasSelector('[data-testid=login-password-tab]')) {
    await tapMobile('[data-testid=login-password-tab]', 'login-password-tab')
  }
  await waitForMobile(
    (state) => state.testids.includes('password-identifier'),
    10_000,
    'password form',
  )
  await typeIntoMobile('[data-testid=password-identifier]', acctB.userName, 'password-identifier')
  await typeIntoMobile('[data-testid=password-input]', acctB.password, 'password-input')
  await sleep(350)
  await tapMobile('[data-testid=password-login-submit]', 'password-login-submit')
  let m = await waitForMobile(
    (state) => state.home || state.loginError !== '',
    45_000,
    'mobile home after B login',
  )
  if (!m.home) throw new Error(`手机 B 登录失败：${m.loginError}`)
  if (!m.deviceId) throw new Error('WebView localStorage 没有 WALNUT_MOBILE_APP_DEVICE_ID')
  checks.mobileDeviceId = m.deviceId
  checks.mobileUserName = await (cdp as Cdp).evaluate<string>(
    `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
  )
  target = await loadDeviceRow(m.deviceId)
  if (target === null) throw new Error(`sys_device 没有 AVD 设备行：${m.deviceId}`)
  if (target.locked) throw new Error(`前置失败：AVD 设备 ${target.device_name} 已处于锁定态`)
  mark('target.device', {
    id: target.id,
    deviceIdMasked: `${target.device_id.slice(0, 10)}…`,
    deviceName: target.device_name,
    locked: target.locked,
  })
  // 前置探针：B 点资料再返回，确认手机会话可用
  await tapMobile('[data-testid=profile-entry]', 'preflight-profile-entry')
  m = await waitForMobile((state) => state.profile || state.login, 20_000, 'preflight profile')
  if (!m.profile) throw new Error('前置失败：手机 B 资料页不可用')
  await tapMobile('[aria-label="返回首页"]', 'preflight-profile-back')
  await waitForMobile((state) => state.home, 12_000, 'home after preflight')
  mark('mobile.session.preflight.ok', { userName: checks.mobileUserName })
  await sleep(400)

  // ── 2. Web 自定义角色 A 登录（OPAQUE + TOTP）→ 设备管理列表 / 搜索 B 设备 ─────────────
  browser = await chromium.launch({ headless: true, args: [`--user-agent=${SIGN_USER_AGENT}`] })
  const webContextWall = Date.now()
  context = await newBrowserContext(browser, {
    realIp: uniqueLocalIp(),
    viewport: { width: 1440, height: 900 },
    video: { dir: WEB_RAW_DIR, size: { width: 1440, height: 900 } },
  })
  page = await context.newPage()
  const web = page
  await installRecordingRedaction(context)
  const login = await loginViaUI(web, {
    userName: acctA.userName,
    password: acctA.password,
    totpSecret: acctA.totpSecret ?? '',
  })
  checks.webLoginMfaVerified = login.mfaVerified
  webDeviceId = await resolveDeviceId(web)
  checks.webDeviceId = webDeviceId
  mark('web.login.done', {
    user: acctA.userName,
    role: acctA.roleName,
    mfaVerified: login.mfaVerified,
    capSolved: login.capSolved,
    deviceIdMasked: `${webDeviceId.slice(0, 6)}…`,
  })

  const captured = captureEnvelopes(web)
  const listResponse = web
    .waitForResponse(
      (response) =>
        response.url().includes('/system/device/list') && response.request().method() === 'POST',
      { timeout: 45_000 },
    )
    .catch(() => null)
  await navigateInApp(web, '/system/device')
  const listResp = await listResponse
  if (listResp === null) throw new Error('应用内导航后未见 /system/device/list 响应')
  const listBody = (await listResp.json()) as { code?: number }
  checks.webDeviceListCode = listBody.code ?? 0
  await web.locator(SIDEBAR_MENU_SELECTOR).first().waitFor({ state: 'visible', timeout: 30_000 })
  mark('web.device.list', { code: checks.webDeviceListCode })
  if (checks.webDeviceListCode !== 20000) {
    throw new Error(`自定义角色 A 设备列表未放行：${checks.webDeviceListCode}`)
  }
  await web.waitForTimeout(900)

  const queryForm = web.locator('form').first()
  const nameInput = queryForm.locator('input').first()
  await nameInput.waitFor({ state: 'visible', timeout: 15_000 })
  await nameInput.fill(target.device_name)
  const searchedList = web.waitForResponse(
    (response) =>
      response.url().includes('/system/device/list') && response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await nameInput.press('Enter')
  const searchedResp = await searchedList
  checks.webDeviceSearchCode = ((await searchedResp.json()) as { code?: number }).code ?? 0
  mark('web.device.search', {
    deviceName: target.device_name,
    code: checks.webDeviceSearchCode,
  })
  const card = web.locator('.w-card').filter({ hasText: target.device_name }).first()
  await expect(card, '搜索后设备卡片不可见').toBeVisible({ timeout: 20_000 })
  checks.webTargetCardVisible = true

  // 等下一个 TOTP 时间步（Web 登录刚用掉当前步），避免锁定 step-up 在录制中等待
  const nextWindow = (Math.floor(Date.now() / 30_000) + 1) * 30_000 + 1_500
  const waitMs = nextWindow - Date.now()
  mark('preflow.totp.wait', { waitMs: Math.max(0, waitMs) })
  if (waitMs > 0) await sleep(waitMs)

  // ── 3. 开始双录：手机 screenrecord + Web 录制 → flow.start ───────────────────────────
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
  const mobileRecordStartWall = Date.now()
  await sleep(1300)
  const flowStartWall = Date.now()
  mark('flow.start', { webContextWall, mobileRecordStartWall, flowStartWall })
  await sleep(600)

  await shotWeb(web, '01-web-device-list-custom-role')
  await sleep(700)

  // ── 4. 打开详情抽屉（GET /system/device/:id 20000）→ 锁定 → 40119 → TOTP → 20000 ─────
  const readResponse = web.waitForResponse(
    (response) =>
      response.url().endsWith(`/system/device/${target!.id}`) &&
      response.request().method() === 'GET',
    { timeout: 30_000 },
  )
  await card.locator('button').first().click()
  const readResp = await readResponse
  checks.webReadCode = ((await readResp.json()) as { code?: number }).code ?? 0
  const drawer = web.locator('.w-drawer')
  const footerButtons = drawer.locator('.w-drawer-footer button')
  await expect(footerButtons.first(), '详情抽屉 footer 按钮未出现').toBeVisible({ timeout: 20_000 })
  await expect(drawer.getByText(target.device_id, { exact: true }).first()).toBeVisible({
    timeout: 15_000,
  })
  const firstFooterText = ((await footerButtons.first().textContent()) ?? '').trim()
  mark('web.device.drawer', { firstFooterText, readCode: checks.webReadCode })
  if (!firstFooterText.includes('锁定')) {
    throw new Error(`详情抽屉首按钮不是「锁定」：${firstFooterText}`)
  }
  await web.waitForTimeout(1400)
  await shotWeb(web, '02-web-device-drawer-lock')
  await sleep(700)

  const lockPath = `/system/device/${target.id}/lock`
  await footerButtons.first().click()
  const confirmButton = web.locator('.w-dialog__action button:visible').last()
  await expect(confirmButton, '锁定确认框未出现').toBeVisible({ timeout: 15_000 })
  await web.waitForTimeout(900)
  await confirmButton.click()
  mark('web.lock.confirm.clicked')
  const lock40119 = await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(lockPath) && entry.code === 40119,
    30_000,
  )
  checks.webLockChallengeCode = lock40119.code ?? 0
  mark('web.lock.40119')
  await completeSensitiveVerifyWithTotp(web, acctA.totpSecret ?? '')
  checks.webLockStepUpDone = true
  mark('web.lock.stepup.done')
  const lockOk = await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(lockPath) && entry.code === 20000,
    45_000,
  )
  checks.webLockCode = lockOk.code ?? 0
  mark('web.lock.success', { code: checks.webLockCode })
  await web.waitForTimeout(1200)
  await shotWeb(web, '03-web-lock-success')
  await sleep(600)

  const lockedRow = await loadDeviceRow(target.device_id)
  if (!lockedRow?.locked) throw new Error('UI 锁定后 DB sys_device.locked 仍为 false')
  checks.dbLockedAfterWebLock = lockedRow.locked
  checks.dbBannedAfterWebLock = lockedRow.banned
  mark('db.locked.verified', { locked: lockedRow.locked, banned: lockedRow.banned })

  // ── 5. 手机 B：点个人资料 → 真 40606 → 设备锁定页 ─────────────────────────────────────
  await tapMobile('[data-testid=profile-entry]', 'profile-entry')
  m = await waitForMobile((state) => state.lockedPage, 25_000, 'device-locked page')
  checks.mobileLockedPageSeen = m.lockedPage
  mark('mobile.device-locked.visible', { hash: m.hash })
  await sleep(2200)
  await shotMobile('01-mobile-device-locked')
  await sleep(500)

  // ── 6. Web 重新打开详情 → 解锁（再次 40119 → TOTP → 20000）────────────────────────────
  await web.waitForTimeout(500)
  let cardAfterLock = web.locator('.w-card').filter({ hasText: target.device_name }).first()
  const cardVisible = await cardAfterLock
    .waitFor({ state: 'visible', timeout: 8_000 })
    .then(() => true)
    .catch(() => false)
  if (!cardVisible) {
    await nameInput.fill(target.device_name)
    const again = web.waitForResponse(
      (response) =>
        response.url().includes('/system/device/list') && response.request().method() === 'POST',
      { timeout: 30_000 },
    )
    await nameInput.press('Enter')
    await again
    cardAfterLock = web.locator('.w-card').filter({ hasText: target.device_name }).first()
    await expect(cardAfterLock, '锁定后重新搜索不到设备卡片').toBeVisible({ timeout: 20_000 })
  }
  await web.waitForTimeout(600)
  const readAgain = web.waitForResponse(
    (response) =>
      response.url().endsWith(`/system/device/${target!.id}`) &&
      response.request().method() === 'GET',
    { timeout: 30_000 },
  )
  await cardAfterLock.locator('button').first().click()
  await readAgain
  const drawer2 = web.locator('.w-drawer')
  const footerButtons2 = drawer2.locator('.w-drawer-footer button')
  await expect(footerButtons2.first(), '解锁抽屉 footer 按钮未出现').toBeVisible({
    timeout: 20_000,
  })
  await expect(drawer2.getByText(target.device_id, { exact: true }).first()).toBeVisible({
    timeout: 15_000,
  })
  const unlockText = ((await footerButtons2.first().textContent()) ?? '').trim()
  mark('web.unlock.drawer', { firstFooterText: unlockText })
  if (!unlockText.includes('解锁')) {
    throw new Error(`已锁定设备的详情首按钮不是「解锁」：${unlockText}`)
  }
  await web.waitForTimeout(1400)
  await shotWeb(web, '04-web-device-drawer-unlock')
  await sleep(600)

  const unlockPath = `/system/device/${target.id}/unlock`
  await footerButtons2.first().click()
  const confirmUnlock = web.locator('.w-dialog__action button:visible').last()
  await expect(confirmUnlock, '解锁确认框未出现').toBeVisible({ timeout: 15_000 })
  await web.waitForTimeout(900)
  await confirmUnlock.click()
  mark('web.unlock.confirm.clicked')
  const unlock40119 = await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(unlockPath) && entry.code === 40119,
    30_000,
  )
  checks.webUnlockChallengeCode = unlock40119.code ?? 0
  mark('web.unlock.40119')
  await completeSensitiveVerifyWithTotp(web, acctA.totpSecret ?? '')
  checks.webUnlockStepUpDone = true
  mark('web.unlock.stepup.done')
  const unlockOk = await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(unlockPath) && entry.code === 20000,
    45_000,
  )
  checks.webUnlockCode = unlockOk.code ?? 0
  mark('web.unlock.success', { code: checks.webUnlockCode })
  await web.waitForTimeout(1000)
  await shotWeb(web, '05-web-unlock-success')
  await sleep(500)

  const unlockedRow = await loadDeviceRow(target.device_id)
  if (unlockedRow?.locked !== false) throw new Error('UI 解锁后 DB sys_device.locked 仍为 true')
  checks.dbLockedAfterWebUnlock = unlockedRow.locked
  checks.dbBannedAfterWebUnlock = unlockedRow.banned
  mark('db.unlocked.verified', { locked: unlockedRow.locked, banned: unlockedRow.banned })

  // ── 7. 手机 B：重新检测 → 首页 → 个人资料恢复 ────────────────────────────────────────
  await tapMobile('[data-testid=device-locked-recheck]', 'device-locked-recheck')
  m = await waitForMobile((state) => state.home, 25_000, 'home after recheck')
  checks.mobileHomeAfterUnlock = m.home
  mark('mobile.home.visible', { hash: m.hash })
  await sleep(1100)
  await shotMobile('02-mobile-home-after-unlock')
  await tapMobile('[data-testid=profile-entry]', 'profile-entry-after-unlock')
  m = await waitForMobile((state) => state.profile, 20_000, 'profile after unlock')
  checks.mobileProfileRecovered = m.profile
  mark('mobile.profile.recovered', { hash: m.hash })
  await sleep(1800)
  await shotMobile('03-mobile-profile-recovered')
  await sleep(600)

  captured.stop()
  mark('run.flow.complete')
}

try {
  await main()
} catch (error) {
  hadFailure = true
  mark('run.failed', { error: error instanceof Error ? error.message : String(error) })
  console.error(error)
}

writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)

interface CleanupHandles {
  browser: Browser | null
  context: BrowserContext | null
  page: Page | null
  mobileRecording: ChildProcess | null
  cdp: Cdp | null
  webDeviceId: string
  target: TargetDeviceRow | null
}
function cleanupHandles(): CleanupHandles {
  return { browser, context, page, mobileRecording, cdp, webDeviceId, target }
}

try {
  const handles = cleanupHandles()
  if (handles.mobileRecording) {
    mark('mobile.record.stop')
    await stopScreenrecord(handles.mobileRecording)
    try {
      const pulled = spawnSync(
        ADB,
        ['-s', SERIAL, 'pull', REMOTE_RECORDING, path.join(MOBILE_RAW_DIR, 'screenrecord.mp4')],
        { encoding: 'utf8', windowsHide: true, timeout: 90_000 },
      )
      if (pulled.status !== 0) throw new Error(String(pulled.stderr || pulled.stdout).slice(0, 200))
      adbShell(`rm -f ${REMOTE_RECORDING}`)
      checks.mobileRawBytes = statSync(path.join(MOBILE_RAW_DIR, 'screenrecord.mp4')).size
      mark('mobile.record.pulled', { bytes: checks.mobileRawBytes })
    } catch (error) {
      mark('mobile.record.pull.failed', {
        error: error instanceof Error ? error.message : String(error),
      })
      hadFailure = true
    }
  }
  if (handles.page) {
    const video = handles.page.video()
    if (handles.context) await handles.context.close().catch(() => undefined)
    if (video) {
      const rawPath = await video.path().catch(() => '')
      const targetVideo = path.join(WEB_RAW_DIR, 'web-1440x900.webm')
      if (rawPath && existsSync(rawPath) && rawPath !== targetVideo) {
        try {
          copyFileSync(rawPath, targetVideo)
        } catch {
          /* keep existing */
        }
      }
      checks.webRawBytes = existsSync(targetVideo) ? statSync(targetVideo).size : 0
    }
    mark('web.record.stop', { bytes: checks.webRawBytes })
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
  if (handles.webDeviceId !== '') {
    try {
      await cleanupDevice(handles.webDeviceId)
      mark('web.device.cleanup', { deviceIdMasked: `${handles.webDeviceId.slice(0, 6)}…` })
    } catch (error) {
      mark('web.device.cleanup.failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  if (handles.cdp) {
    try {
      const state = await mobileState()
      if (state.lockedPage) {
        await tapMobile('[data-testid=device-locked-recheck]', 'recovery-recheck')
        await sleep(2000)
        mark('recovery.mobile-recheck', { testids: (await mobileState()).testids })
      }
    } catch {
      /* ignore */
    }
    handles.cdp.close()
  }
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        ok: !hadFailure,
        scenario: 'S18-custom-role-device',
        startedAt: new Date(scriptStart).toISOString(),
        finishedAt: new Date().toISOString(),
        role: {
          name: checks.customRoleName,
          id: checks.customRoleId,
          dataScope: checks.customRoleDataScope,
          grantedPermissions: checks.roleGrantedDevicePermissions,
        },
        accountA: { userName: acctA.userName, userId: acctA.userId },
        accountB: { userName: acctB.userName, userId: acctB.userId },
        target: handles.target
          ? {
              id: handles.target.id,
              deviceIdMasked: `${handles.target.device_id.slice(0, 10)}…`,
              deviceName: handles.target.device_name,
            }
          : null,
        web: {
          origin: WEB_ORIGIN,
          viewport: '1440x900',
          raw: 'web-raw/web-1440x900.webm',
          bytes: checks.webRawBytes,
        },
        mobile: {
          serial: SERIAL,
          raw: 'mobile-raw/screenrecord.mp4',
          bytes: checks.mobileRawBytes,
          runtime: 'Android AVD 模拟器（非真机）· 账号 B（app-user，无 TOTP）',
        },
        events: 'events.json',
        checks,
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
