import type { ChildProcess } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { withPg } from '../../lib/pg.ts'

/**
 * Round19 · S06 跨端同屏真实联动录制（Miniapp 改密 → Mobile 全端下线）：
 * 左：微信开发者工具模拟器（非真微信）+ automator 驱动真实后端 :3001；右：Android AVD 同账号 B。
 * Miniapp 密码登录 B → 我的 → 账号密码 → 旧口令 reauth → 改新口令 → 清本端回登录页；
 * 手机点个人资料触发 40102(updatePass) 回登录页提示 → 旧口令失败 → 新口令成功；DB 校验全部 RT 撤销。
 * 运行：node apps/e2e/scripts/round19-recording/record-s06-miniapp-password.ts；前置：dist 已用 :3001 构建。
 * 输出：verification-artifacts/round19/recording/s06-password/；成功后同步更新 accounts.json 中 s02 口令。
 * 安全边界：只走本机 E2E 隔离栈；事件/日志不写口令；gdigrab 仅录 DevTools 模拟器区域。
 * LINK: apps/docs/src/zh-CN/content/monorepo/cross-end-video-playbook.md
 */
const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s06-password')
const MINIAPP_RAW_DIR = path.join(OUT, 'miniapp-raw')
const MOBILE_RAW_DIR = path.join(OUT, 'mobile-raw')
const SHOTS_DIR = path.join(OUT, 'screenshots')
const LOG_DIR = path.join(OUT, 'logs')
for (const dir of [OUT, MINIAPP_RAW_DIR, MOBILE_RAW_DIR, SHOTS_DIR, LOG_DIR])
  mkdirSync(dir, { recursive: true })

const ADB = path.join(
  process.env.ANDROID_HOME ?? 'C:/Users/tron/AppData/Local/walnut-android/sdk',
  'platform-tools',
  'adb.exe',
)
const SERIAL = process.env.ANDROID_SERIAL ?? 'emulator-5554'
const CDP_PORT = 9222
const APP_ID = 'com.walnut.mobile'
const REMOTE_RECORDING = '/sdcard/r19-s06-password.mp4'
const FFMPEG = path.join(
  REPO,
  'verification-artifacts/2026-12-19-round5/video/tools/package/ffmpeg.exe',
)
const DEVTOOLS_CLI = [
  process.env.MINIAPP_DEVTOOLS_CLI,
  'C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat',
  'C:/Program Files/Tencent/微信web开发者工具/cli.bat',
].find(
  (candidate): candidate is string =>
    typeof candidate === 'string' && candidate !== '' && existsSync(candidate),
)
const GDIGRAB = { x: 200, y: 20, w: 1504, h: 940 }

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
  scan: boolean
  scanConfirm: boolean
  scanApprovedBanner: boolean
  scanMatchCode: string
  scanAccount: string
  scanOrigin: string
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
    scan: !!document.querySelector('[data-testid=scan-screen]'),
    scanConfirm: !!document.querySelector('[data-testid=scan-confirm]'),
    scanApprovedBanner: !!document.querySelector('[data-testid=qr-approved-banner]'),
    scanMatchCode: (document.querySelector('[data-testid=scan-match-code]')?.textContent || '').trim(),
    scanAccount: (document.querySelector('[data-testid=scan-account]')?.textContent || '').trim(),
    scanOrigin: (document.querySelector('[data-testid=scan-origin]')?.textContent || '').trim(),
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

let hadFailure = false
let target: TargetDeviceRow | null = null
let mobileRecording: ChildProcess | null = null
let miniappRecording: ChildProcess | null = null
let cdp: Cdp | null = null
let miniProgram: MiniProgram | null = null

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

interface S06Account {
  userName: string
  password: string
  userId: string
  roleId?: string
}

interface S06Checks {
  miniappLoginHome: boolean
  miniappLoginStoredTokens: boolean
  miniappPasswordEntryVisible: boolean
  miniappPasswordModeChange: boolean
  miniappPasswordChanged: boolean
  accountsPasswordUpdated: boolean
  miniappClearedLocal: boolean
  dbRtClientsBefore: string
  dbActiveRtBefore: number
  dbRtClientsAfter: string
  dbActiveRtAfterChange: number
  dbAllRevoked: boolean
  mobileKickedToLogin: boolean
  mobileLoginNotice: string
  mobileOldPasswordRejected: boolean
  mobileOldPasswordError: string
  mobileNewPasswordLoginOk: boolean
  mobileSessionUserAfterNewLogin: string
  dbActiveRtAfterMobileRelogin: number
  target: { id: string; deviceId: string; deviceName: string } | null
}

interface MiniProgramPage {
  data: () => Promise<Record<string, unknown>>
}

interface MiniProgram {
  evaluate: <T>(fn: (...args: never[]) => T, ...args: unknown[]) => Promise<T>
  currentPage: () => Promise<MiniProgramPage>
  callWxMethod: (name: string, ...args: unknown[]) => Promise<unknown>
  reLaunch: (url: string) => Promise<void>
  screenshot: (options: { path: string }) => Promise<void>
  close: () => Promise<void>
  on: (event: string, listener: (entry: unknown) => void) => void
  enableLog?: (duration: number, options: Record<string, unknown>) => Promise<void>
}

interface AutomatorCtor {
  new (): {
    launch: (options: {
      cliPath: string
      projectPath: string
      timeout: number
    }) => Promise<MiniProgram>
  }
}

declare const getCurrentPages: () => Array<Record<string, unknown>>

const MINIAPP_PROJECT = path.join(REPO, 'apps/miniapp')
const ACCOUNTS_PATH = path.join(REPO, 'verification-artifacts/round19/recording/accounts.json')

async function screenshotMini(name: string): Promise<void> {
  const local = path.join(SHOTS_DIR, `${name}.png`)
  await miniProgram!.screenshot({ path: local })
  mark('miniapp.screenshot', { name, bytes: existsSync(local) ? statSync(local).size : 0 })
}

async function readMiniRoute(): Promise<string> {
  const route = await miniProgram!.evaluate(() => {
    const pages = getCurrentPages()
    return pages.length > 0 ? ((pages[pages.length - 1]?.route as string | undefined) ?? '') : ''
  })
  return String(route).replace(/^\/+|\/+$/g, '')
}

async function waitMiniRoute(expected: string, timeoutMs = 30_000): Promise<string> {
  const started = Date.now()
  let last = ''
  while (Date.now() - started < timeoutMs) {
    try {
      last = await readMiniRoute()
      if (last === expected) return last
    } catch {
      /* 页面切换瞬态 */
    }
    await sleep(250)
  }
  throw new Error(`miniapp route timeout: expected=${expected} got=${last}`)
}

async function waitMiniPageData(
  predicate: (data: Record<string, unknown>) => boolean,
  description: string,
  timeoutMs = 25_000,
): Promise<Record<string, unknown>> {
  const started = Date.now()
  let last: Record<string, unknown> = {}
  while (Date.now() - started < timeoutMs) {
    try {
      const page = await miniProgram!.currentPage()
      last = ((await page.data()) ?? {}) as Record<string, unknown>
      if (predicate(last)) return last
    } catch {
      /* 页面切换瞬态 */
    }
    await sleep(250)
  }
  throw new Error(
    `miniapp page data timeout (${description}): ${JSON.stringify(last).slice(0, 1200)}`,
  )
}

async function callMiniPageMethod(method: string, ...args: unknown[]): Promise<void> {
  await miniProgram!.evaluate(
    (methodName: string, methodArgs: unknown[]) => {
      const pages = getCurrentPages()
      const current = pages[pages.length - 1] as unknown as Record<string, unknown>
      const fn = current?.[methodName]
      if (typeof fn !== 'function') throw new TypeError(`page method missing: ${methodName}`)
      ;(fn as (...fnArgs: unknown[]) => unknown).apply(current, methodArgs)
      return true
    },
    method,
    args,
  )
}

async function miniStorageValue(key: string): Promise<string> {
  const value = await miniProgram!.callWxMethod('getStorageSync', key)
  return typeof value === 'string' ? value : ''
}

async function countActiveRtByClient(userId: string): Promise<Record<string, number>> {
  return withPg(async (pg) => {
    const result = await pg.query<{ client_type: string; n: number }>(
      'SELECT client_type, count(*)::int AS n FROM auth_refresh_token WHERE user_id = $1 AND revoked = false GROUP BY client_type',
      [userId],
    )
    const out: Record<string, number> = {}
    for (const row of result.rows) out[row.client_type] = row.n
    return out
  })
}

const DEVTOOLS_FOCUS_PY = [
  'import ctypes, ctypes.wintypes as w, time, json',
  'user32 = ctypes.windll.user32',
  'target = [0]',
  '@ctypes.WINFUNCTYPE(ctypes.c_bool, w.HWND, w.LPARAM)',
  'def cb(hwnd, lp):',
  '    if user32.IsWindowVisible(hwnd):',
  '        n = user32.GetWindowTextLengthW(hwnd)',
  '        if n > 0:',
  '            b = ctypes.create_unicode_buffer(n + 1)',
  '            user32.GetWindowTextW(hwnd, b, n + 1)',
  "            if 'walnut-miniapp' in b.value:",
  '                target[0] = hwnd',
  '    return True',
  'user32.EnumWindows(cb, 0)',
  'if not target[0]:',
  "    print(json.dumps({'ok': False, 'reason': 'window-not-found'}))",
  'else:',
  '    hwnd = target[0]',
  '    user32.ShowWindow(hwnd, 3)',
  '    user32.SetForegroundWindow(hwnd)',
  '    time.sleep(1.2)',
  '    r = w.RECT()',
  '    user32.GetWindowRect(hwnd, ctypes.byref(r))',
  "    print(json.dumps({'ok': True, 'hwnd': int(hwnd), 'rect': [r.left, r.top, r.right, r.bottom]}))",
].join('\n')

function maximizeMiniappWindow(): { ok: boolean; [key: string]: unknown } {
  const result = spawnSync('py', ['-3', '-c', DEVTOOLS_FOCUS_PY], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 25_000,
  })
  const stdout = String(result.stdout ?? '').trim()
  const line =
    stdout
      .split(/\r?\n/)
      .filter((item) => item.trim() !== '')
      .pop() ?? ''
  try {
    return JSON.parse(line) as { ok: boolean }
  } catch {
    return { ok: false, reason: 'focus-parse-failed', stdout: stdout.slice(0, 200) }
  }
}

function startMiniappCapture(): ChildProcess {
  const output = path.join(MINIAPP_RAW_DIR, 'miniapp-desktop.mp4')
  const logFd = openSync(path.join(LOG_DIR, 'ffmpeg-gdigrab.log'), 'w')
  const child = spawn(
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
      String(GDIGRAB.x),
      '-offset_y',
      String(GDIGRAB.y),
      '-video_size',
      `${GDIGRAB.w}x${GDIGRAB.h}`,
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
      output,
    ],
    { windowsHide: true, stdio: ['pipe', logFd, logFd] },
  )
  closeSync(logFd)
  return child
}

async function stopMiniappCapture(child: ChildProcess | null): Promise<void> {
  if (!child) return
  try {
    child.stdin?.write('q\n')
  } catch {
    /* stdin 已关闭 */
  }
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      child.kill()
      resolve()
    }, 15_000)
    child.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

async function main(): Promise<void> {
  for (const dir of [MINIAPP_RAW_DIR, MOBILE_RAW_DIR, SHOTS_DIR, LOG_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  rmSync(REMOTE_RECORDING, { force: true })

  const accounts = JSON.parse(readFileSync(ACCOUNTS_PATH, 'utf8')) as { s02: S06Account }
  const account = accounts.s02
  const oldPassword = account.password
  const newPassword = `E2e-${randomBytes(12).toString('hex')}`
  const checks: S06Checks = {
    miniappLoginHome: false,
    miniappLoginStoredTokens: false,
    miniappPasswordEntryVisible: false,
    miniappPasswordModeChange: false,
    miniappPasswordChanged: false,
    accountsPasswordUpdated: false,
    miniappClearedLocal: false,
    dbRtClientsBefore: '',
    dbActiveRtBefore: 0,
    dbRtClientsAfter: '',
    dbActiveRtAfterChange: 0,
    dbAllRevoked: false,
    mobileKickedToLogin: false,
    mobileLoginNotice: '',
    mobileOldPasswordRejected: false,
    mobileOldPasswordError: '',
    mobileNewPasswordLoginOk: false,
    mobileSessionUserAfterNewLogin: '',
    dbActiveRtAfterMobileRelogin: 0,
    target: null,
  }
  mark('run.start', { scenario: 'S06-miniapp-password', userName: account.userName })

  // ── 0. 手机前置：确保 B 已用旧口令新鲜登录并停在首页 ────────────────────────────────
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
    (state) => state.home || state.profile || state.login || state.scan || state.blockedPage,
    20_000,
    'mobile app shell',
  )
  if (!mobile.deviceId) throw new Error('WebView localStorage 没有 WALNUT_MOBILE_APP_DEVICE_ID')
  target = await loadDeviceRow(mobile.deviceId)
  if (!target) throw new Error(`sys_device 没有 AVD 设备行：${mobile.deviceId}`)
  checks.target = {
    id: target.id,
    deviceId: target.device_id,
    deviceName: target.device_name,
  }
  mark('target.device', { id: target.id, deviceName: target.device_name })

  if (mobile.scan) {
    if (mobile.scanConfirm) {
      await tapMobileByText(cdp, screenY, 'button', '重新扫描', 'pre-roll-scan-reset')
      mobile = await waitForMobile(
        cdp,
        (state) => state.scan && !state.scanConfirm,
        12_000,
        'scan idle after reset',
      )
    }
    await tapMobileByText(cdp, screenY, 'button', '返回首页', 'pre-roll-scan-home')
    mobile = await waitForMobile(cdp, (state) => state.home, 12_000, 'home after scan')
  }
  if (mobile.profile) {
    await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'pre-roll-profile-back')
    mobile = await waitForMobile(cdp, (state) => state.home, 12_000, 'home after profile')
  }
  if (!mobile.home && !mobile.login) {
    mobile = await waitForMobile(
      cdp,
      (state) => state.home || state.login,
      12_000,
      'home or login before pre-roll',
    )
  }
  mark('pre-roll.force-login', { userName: account.userName })
  if (mobile.home) {
    await tapMobileByText(cdp, screenY, '.actions button', '退出登录', 'pre-roll-logout')
    mobile = await waitForMobile(cdp, (state) => state.login, 15_000, 'login after logout')
  }
  await sleep(800)
  await loginMobileWithPassword(cdp, screenY, account, 'pre-roll')
  mobile = await waitForMobile(cdp, (state) => state.home, 15_000, 'home after login')
  const mobileUser = await cdp.evaluate<string>(
    `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
  )
  if (mobileUser !== account.userName)
    throw new Error(`前置失败：AVD 当前用户 ${mobileUser} ≠ ${account.userName}`)
  mark('mobile.session.ready', { userName: mobileUser, deviceName: target.device_name })
  await sleep(500)

  // ── 1. 启动微信开发者工具 automator（模拟器，非真微信）─────────────────────────────
  if (DEVTOOLS_CLI === undefined) throw new Error('未找到微信开发者工具 CLI')
  const requireFromMiniapp = createRequire(path.join(REPO, 'apps/miniapp/package.json'))
  const automatorPkg = requireFromMiniapp.resolve('@weapp-vite/miniprogram-automator/package.json')
  const automatorEntry = path.join(path.dirname(automatorPkg), 'dist', 'index.mjs')
  const { Automator } = (await import(pathToFileURL(automatorEntry).href)) as {
    Automator: AutomatorCtor
  }
  mark('miniapp.launch.start')
  const launchStarted = Date.now()
  const program = await new Automator().launch({
    cliPath: DEVTOOLS_CLI,
    projectPath: MINIAPP_PROJECT,
    timeout: 180_000,
  })
  miniProgram = program
  mark('miniapp.launched', { ms: Date.now() - launchStarted })
  try {
    await program.enableLog?.(3000, { structured: true })
  } catch {
    /* enableLog 可选 */
  }

  await program.callWxMethod('clearStorageSync')
  await program.reLaunch('/pages/login/index')
  await waitMiniRoute('pages/login/index', 20_000)
  await waitMiniPageData(
    (data) => data.capabilitiesState === 'ready' && data.showPasswordMode === true,
    'miniapp login capabilities',
    45_000,
  )
  mark('miniapp.ready', { route: 'pages/login/index' })
  const focus = maximizeMiniappWindow()
  if (focus.ok !== true) throw new Error(`无法最大化/前置 DevTools 窗口：${JSON.stringify(focus)}`)
  mark('miniapp.window.ready', focus)
  await sleep(1200)
  await screenshotMini('01-miniapp-login')

  // ── 2. 开始双录：gdigrab（DevTools 模拟器窗口） + adb screenrecord（AVD）─────────────
  miniappRecording = startMiniappCapture()
  mark('miniapp.record.start', { region: `${GDIGRAB.w}x${GDIGRAB.h}+${GDIGRAB.x}+${GDIGRAB.y}` })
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
  await sleep(1600)

  // ── 3. Miniapp：密码登录 B（旧口令）→ 我的 → 账号密码 → 旧口令 reauth 改密 ────────────
  await callMiniPageMethod('switchLoginMode', 'password')
  await sleep(450)
  await waitMiniPageData((data) => data.loginMode === 'password', 'miniapp password mode', 10_000)
  await callMiniPageMethod('handleIdentifierInput', { detail: { value: account.userName } })
  await sleep(250)
  await callMiniPageMethod('handlePasswordInput', { detail: { value: oldPassword } })
  await sleep(250)
  await callMiniPageMethod('toggleAgreement')
  await sleep(350)
  const preLogin = await waitMiniPageData(
    (data) => data.canSubmitPassword === true,
    'miniapp canSubmitPassword',
    10_000,
  )
  mark('miniapp.login.submit', { canSubmitPassword: preLogin.canSubmitPassword === true })
  await callMiniPageMethod('handlePasswordLogin')
  await waitMiniRoute('pages/home/index', 60_000)
  await sleep(900)
  checks.miniappLoginHome = true
  await screenshotMini('02-miniapp-home')
  const miniAccess = await miniStorageValue('WALNUT_ACCESS_TOKEN')
  const miniRefresh = await miniStorageValue('WALNUT_REFRESH_TOKEN')
  checks.miniappLoginStoredTokens = miniAccess !== '' && miniRefresh !== ''
  mark('miniapp.login.home', {
    accessStored: miniAccess !== '',
    refreshStored: miniRefresh !== '',
  })

  await program.reLaunch('/pages/profile/index')
  await waitMiniRoute('pages/profile/index', 20_000)
  await waitMiniPageData(
    (data) => data.passwordEntryVisible === true,
    'miniapp profile password entry',
    25_000,
  )
  checks.miniappPasswordEntryVisible = true
  mark('miniapp.profile.open')
  await sleep(800)
  await screenshotMini('03-miniapp-profile')
  await callMiniPageMethod('openPasswordPage')
  await waitMiniRoute('pages/password/index', 20_000)
  const passwordPage = await waitMiniPageData(
    (data) => data.statusState === 'ready' && data.mode === 'change',
    'miniapp password change ready',
    25_000,
  )
  checks.miniappPasswordModeChange = true
  mark('miniapp.password.page', { mode: passwordPage.mode })
  await sleep(1000)
  await screenshotMini('04-miniapp-password')

  const rtBefore = await countActiveRtByClient(account.userId)
  checks.dbRtClientsBefore = Object.keys(rtBefore).sort().join(',')
  checks.dbActiveRtBefore = Object.values(rtBefore).reduce((sum, n) => sum + n, 0)
  mark('db.before-change', rtBefore)
  if (checks.dbActiveRtBefore < 2)
    throw new Error(`改密前活跃 RT 少于 2（mobile + miniapp）：${JSON.stringify(rtBefore)}`)

  await callMiniPageMethod('handleCurrentPasswordInput', { detail: { value: oldPassword } })
  await sleep(350)
  await callMiniPageMethod('handleNewPasswordInput', { detail: { value: newPassword } })
  await sleep(450)
  const pwReady = await waitMiniPageData(
    (data) => data.canSubmitChange === true,
    'miniapp canSubmitChange',
    10_000,
  )
  mark('miniapp.password.submit', { canSubmitChange: pwReady.canSubmitChange === true })
  await sleep(450)
  await callMiniPageMethod('handleSubmitChange')
  await waitMiniRoute('pages/login/index', 45_000)
  await sleep(800)
  checks.miniappPasswordChanged = true

  const accountsPayload = JSON.parse(readFileSync(ACCOUNTS_PATH, 'utf8')) as {
    s02: S06Account & { passwordUpdatedAt?: string }
    [key: string]: unknown
  }
  accountsPayload.s02.password = newPassword
  accountsPayload.s02.passwordUpdatedAt = new Date().toISOString()
  writeFileSync(ACCOUNTS_PATH, `${JSON.stringify(accountsPayload, null, 2)}\n`, {
    encoding: 'utf8',
  })
  checks.accountsPasswordUpdated = true
  mark('miniapp.password.changed', { route: 'pages/login/index' })
  await screenshotMini('05-miniapp-login-after-change')
  const miniAccessAfter = await miniStorageValue('WALNUT_ACCESS_TOKEN')
  const miniRefreshAfter = await miniStorageValue('WALNUT_REFRESH_TOKEN')
  checks.miniappClearedLocal = miniAccessAfter === '' && miniRefreshAfter === ''
  mark('miniapp.local.cleared', { cleared: checks.miniappClearedLocal })
  if (!checks.miniappClearedLocal) throw new Error('Miniapp 改密后本地 token 未清空')

  const rtAfter = await countActiveRtByClient(account.userId)
  checks.dbRtClientsAfter = Object.keys(rtAfter).sort().join(',')
  checks.dbActiveRtAfterChange = Object.values(rtAfter).reduce((sum, n) => sum + n, 0)
  checks.dbAllRevoked = checks.dbActiveRtAfterChange === 0
  mark('db.after-change', rtAfter)
  if (!checks.dbAllRevoked) throw new Error(`改密后仍有活跃 RT：${JSON.stringify(rtAfter)}`)

  // ── 4. 手机：受保护操作被踢 → 登录页提示凭据变更 → 旧口令失败 → 新口令成功 ─────────────
  mark('mobile.kick.start')
  await tapMobile(
    cdp,
    screenY,
    '[data-testid=profile-entry]',
    'profile-entry-after-password-change',
  )
  mobile = await waitForMobile(
    cdp,
    (state) => state.login || state.home,
    25_000,
    'mobile after password change',
  )
  if (!mobile.login) throw new Error('改密后手机仍在首页（未下线）')
  checks.mobileKickedToLogin = true
  checks.mobileLoginNotice = await cdp.evaluate<string>(
    `(document.querySelector('[data-testid=login-notice]')?.textContent || '').replace(/\\s+/g, ' ').trim()`,
  )
  mark('mobile.kicked.login', { notice: checks.mobileLoginNotice.slice(0, 160) })
  await sleep(1600)
  await screenshotMobile('06-mobile-kicked-login')

  await waitForMobile(
    cdp,
    (state) => state.testids.includes('login-password-tab'),
    15_000,
    'mobile password tab',
  )
  await tapMobile(cdp, screenY, '[data-testid=login-password-tab]', 'old-login-password-tab')
  await waitForMobile(
    cdp,
    (state) => state.testids.includes('password-identifier'),
    10_000,
    'mobile password form',
  )
  await typeIntoMobile(
    cdp,
    screenY,
    '[data-testid=password-identifier]',
    account.userName,
    'old-login-identifier',
  )
  await typeIntoMobile(
    cdp,
    screenY,
    '[data-testid=password-input]',
    oldPassword,
    'old-login-password',
  )
  mark('mobile.old.submit')
  await tapMobile(cdp, screenY, '[data-testid=password-login-submit]', 'old-login-submit')
  mobile = await waitForMobile(
    cdp,
    (state) => state.loginError !== '' || state.home,
    30_000,
    'old password result',
  )
  if (mobile.home) throw new Error('旧密码仍可登录')
  checks.mobileOldPasswordRejected = true
  checks.mobileOldPasswordError = mobile.loginError
  mark('mobile.old.rejected', { error: mobile.loginError.slice(0, 160) })
  await sleep(1400)
  await screenshotMobile('07-mobile-old-password-error')

  await tapMobile(cdp, screenY, '[data-testid=password-input]', 'new-login-password-focus')
  await cdp.evaluate(
    `(() => { const el = document.querySelector('[data-testid=password-input]'); if (!el) return false; el.focus(); el.select(); return true })()`,
  )
  await cdp.send('Input.insertText', { text: newPassword })
  await sleep(400)
  const passwordLength = await cdp.evaluate<number>(
    `(() => { const e = document.querySelector('[data-testid=password-input]'); return e ? e.value.length : -1 })()`,
  )
  if (passwordLength !== newPassword.length)
    throw new Error(`新密码输入长度异常：${passwordLength} ≠ ${newPassword.length}`)
  mark('mobile.new.submit')
  await tapMobile(cdp, screenY, '[data-testid=password-login-submit]', 'new-login-submit')
  mobile = await waitForMobile(
    cdp,
    (state) => state.home || state.loginError !== '',
    45_000,
    'new password result',
  )
  if (!mobile.home) throw new Error(`新密码登录失败：${mobile.loginError.slice(0, 160)}`)
  checks.mobileNewPasswordLoginOk = true
  checks.mobileSessionUserAfterNewLogin = await cdp.evaluate<string>(
    `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
  )
  mark('mobile.new.login.ok', { user: checks.mobileSessionUserAfterNewLogin })
  await sleep(1400)
  await screenshotMobile('08-mobile-new-login-home')
  if (checks.mobileSessionUserAfterNewLogin !== account.userName)
    throw new Error(`新密码登录后用户不是 B：${checks.mobileSessionUserAfterNewLogin}`)

  const rtAfterRelogin = await countActiveRtByClient(account.userId)
  checks.dbActiveRtAfterMobileRelogin = Object.values(rtAfterRelogin).reduce((sum, n) => sum + n, 0)
  mark('db.after-mobile-relogin', rtAfterRelogin)

  mark('run.flow.complete')
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
}

async function stopRecordingsAndClose(): Promise<void> {
  mark('miniapp.record.stop')
  await stopMiniappCapture(miniappRecording)
  miniappRecording = null
  const miniOut = path.join(MINIAPP_RAW_DIR, 'miniapp-desktop.mp4')
  mark('miniapp.record.pulled', { bytes: existsSync(miniOut) ? statSync(miniOut).size : 0 })

  if (mobileRecording) {
    mark('mobile.record.stop')
    await stopScreenrecord(mobileRecording)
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
    mobileRecording = null
  }
}

function cleanupHandles() {
  return { miniProgram, cdp }
}

try {
  await main()
} catch (error) {
  hadFailure = true
  mark('run.failed', { error: error instanceof Error ? error.message : String(error) })
  console.error(error)
}
try {
  await stopRecordingsAndClose()
  const handles = cleanupHandles()
  if (handles.miniProgram) {
    try {
      await handles.miniProgram.close()
      mark('miniapp.closed')
    } catch (error) {
      mark('miniapp.close.failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  if (handles.cdp) {
    try {
      const state = await mobileState(handles.cdp)
      mark('mobile.final.state', {
        hash: state.hash,
        home: state.home,
        login: state.login,
        user: await handles.cdp.evaluate<string>(
          `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
        ),
      })
    } catch {
      /* 忽略收尾读取错误 */
    }
    handles.cdp.close()
  }
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        ok: !hadFailure,
        startedAt: new Date(scriptStart).toISOString(),
        finishedAt: new Date().toISOString(),
        miniapp: {
          runtime: '微信开发者工具模拟器（非真微信）',
          automation: 'miniprogram-automator + page handlers（真实后端 :3001）',
          raw: 'miniapp-raw/miniapp-desktop.mp4',
          bytes: existsSync(path.join(MINIAPP_RAW_DIR, 'miniapp-desktop.mp4'))
            ? statSync(path.join(MINIAPP_RAW_DIR, 'miniapp-desktop.mp4')).size
            : 0,
        },
        mobile: {
          serial: SERIAL,
          raw: 'mobile-raw/screenrecord.mp4',
          bytes: existsSync(path.join(MOBILE_RAW_DIR, 'screenrecord.mp4'))
            ? statSync(path.join(MOBILE_RAW_DIR, 'screenrecord.mp4')).size
            : 0,
        },
        target,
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
