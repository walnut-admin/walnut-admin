/**
 * Round19 · S20 跨端真实联动录制：管理员跨账号重置口令 → Mobile 全端下线。
 * 左 Desktop（真实 Electron 应用，CDP 渲染帧采集）root：用户管理搜索 B → 行菜单「更新密码」→ 新口令 → 成功。
 * 右 Android AVD（模拟器）：B 先登录首页 → 下一次受保护请求被踢 → 登录页提示凭据变更 → 旧口令失败 → 新口令成功。
 * 前置：stage 后端 :3001、AVD、Desktop/admin dist-staging、.auth/credentials.json 与 accounts.json 的 s20b。
 * 安全边界：旧/新口令只存内存与 gitignored accounts.json；事件/日志/截图不写口令或 token；录后删除 Desktop userData。
 * LINK: verification-artifacts/round19/recording/SCENARIO-LIST.md（S20）
 */
import type { CDPSession, ElectronApplication, Page } from '@playwright/test'
import type { ChildProcess } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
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
import { withPg } from '../../lib/pg.ts'
import {
  captureEnvelopes,
  completeSensitiveVerifyWithTotp,
  loginViaUI,
  navigateInApp,
  waitForEnvelope,
} from '../../lib/ui.ts'
import { readCredentials } from '../../scripts/env.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const RECORDING_DIR = path.join(REPO, 'verification-artifacts/round19/recording')
const OUT = path.join(RECORDING_DIR, 's20-admin-reset-password')
const DESKTOP_RAW_DIR = path.join(OUT, 'desktop-raw')
const DESKTOP_FIXED_DIR = path.join(OUT, '.desktop-frames')
const MOBILE_RAW_DIR = path.join(OUT, 'mobile-raw')
const SHOTS_DIR = path.join(OUT, 'screenshots')
const LOG_DIR = path.join(OUT, 'logs')
const ELECTRON_USER_DATA = path.join(OUT, 'electron-userdata')
const ACCOUNTS_PATH = path.join(RECORDING_DIR, 'accounts.json')
const FFMPEG = path.join(
  REPO,
  'verification-artifacts/2026-12-19-round5/video/tools/package/ffmpeg.exe',
)
const DESKTOP_VIDEO_FPS = 15

for (const dir of [OUT, SHOTS_DIR, LOG_DIR, ELECTRON_USER_DATA]) mkdirSync(dir, { recursive: true })
for (const dir of [SHOTS_DIR, DESKTOP_RAW_DIR, MOBILE_RAW_DIR, DESKTOP_FIXED_DIR]) {
  rmSync(dir, { recursive: true, force: true })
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
const REMOTE_RECORDING = '/sdcard/r19-s20-admin-reset.mp4'
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

interface Account {
  userName: string
  password: string
  userId: string
  passwordUpdatedAt?: string
}
const accountsFile = JSON.parse(readFileSync(ACCOUNTS_PATH, 'utf8')) as { s20b: Account }
const b = accountsFile.s20b
const oldPassword = b.password
const newPassword = `E2e-${randomBytes(12).toString('hex')}`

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

async function shotDesktop(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) })
  mark('desktop.screenshot', { name })
}

interface CdpEvent {
  method: string
  params: Record<string, unknown>
}
interface Cdp {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>
  evaluate: <T = unknown>(expression: string) => Promise<T>
  close: () => void
  events: CdpEvent[]
}
let screenY = 128
let cdp: Cdp | null = null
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
  const events: CdpEvent[] = []
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data)) as {
      id?: number
      method?: string
      params?: Record<string, unknown>
      result?: Record<string, unknown>
      error?: unknown
    }
    if (typeof message.method === 'string') {
      events.push({ method: message.method, params: message.params ?? {} })
      return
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
  return { cdp: { send, evaluate, close: () => ws.close(), events }, screenY: detectedScreenY }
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
  login: boolean
  loginError: string
  deviceId: string
  dpr: number
}
async function mobileState(cdpClient: Cdp): Promise<MobileUiState> {
  return cdpClient.evaluate<MobileUiState>(`(() => ({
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
  cdpClient: Cdp,
  predicate: (state: MobileUiState) => boolean,
  timeoutMs: number,
  label: string,
): Promise<MobileUiState> {
  const started = Date.now()
  let last: MobileUiState | undefined
  while (Date.now() - started < timeoutMs) {
    try {
      last = await mobileState(cdpClient)
      if (predicate(last)) return last
    } catch {
      /* WebView route transition */
    }
    await sleep(350)
  }
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last)?.slice(0, 500)}`)
}
async function tapMobile(
  cdpClient: Cdp,
  screenYValue: number,
  selector: string,
  label: string,
): Promise<void> {
  const rect = await cdpClient.evaluate<{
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
  cdpClient: Cdp,
  screenYValue: number,
  selector: string,
  value: string,
  label: string,
): Promise<void> {
  await tapMobile(cdpClient, screenYValue, selector, label)
  await sleep(200)
  await cdpClient.send('Input.insertText', { text: value })
  await sleep(300)
  const length = await cdpClient.evaluate<number>(
    `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e ? e.value.length : -1 })()`,
  )
  if (length !== value.length) throw new Error(`mobile type mismatch for ${selector}: ${length}`)
}
async function submitMobilePassword(
  cdpClient: Cdp,
  screenYValue: number,
  account: { userName: string; password: string },
  tag: string,
): Promise<void> {
  await waitForMobile(
    cdpClient,
    (s) => s.testids.includes('login-password-tab'),
    15_000,
    `${tag}: password tab`,
  )
  await tapMobile(
    cdpClient,
    screenYValue,
    '[data-testid=login-password-tab]',
    `${tag}-password-tab`,
  )
  await waitForMobile(
    cdpClient,
    (s) => s.testids.includes('password-identifier'),
    8_000,
    `${tag}: password form`,
  )
  await typeIntoMobile(
    cdpClient,
    screenYValue,
    '[data-testid=password-identifier]',
    account.userName,
    `${tag}-identifier`,
  )
  await typeIntoMobile(
    cdpClient,
    screenYValue,
    '[data-testid=password-input]',
    account.password,
    `${tag}-password`,
  )
  await sleep(400)
  await tapMobile(cdpClient, screenYValue, '[data-testid=password-login-submit]', `${tag}-submit`)
}
async function loginMobileWithPassword(
  cdpClient: Cdp,
  screenYValue: number,
  account: { userName: string; password: string },
  tag: string,
): Promise<MobileUiState> {
  await submitMobilePassword(cdpClient, screenYValue, account, tag)
  const result = await waitForMobile(
    cdpClient,
    (s) => s.home || s.loginError !== '',
    45_000,
    `${tag}: home after login`,
  )
  if (!result.home)
    throw new Error(`${tag}: mobile login failed: ${result.loginError.slice(0, 200)}`)
  await waitForMobile(cdpClient, (s) => s.home, 15_000, `${tag}: home settled`)
  return result
}
async function mobileSessionUser(cdpClient: Cdp): Promise<string> {
  return cdpClient.evaluate<string>(
    `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
  )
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

interface DesktopState {
  app: ElectronApplication
  page: Page
  origin: string
  captured: ReturnType<typeof captureEnvelopes>
}
let desktop: DesktopState | null = null
let desktopCdp: CDPSession | null = null
const desktopFrames: Array<{ at: number; data: string }> = []
let desktopVideoBuilt = false
let desktopVideoStartWall = 0
let desktopVideoEndWall = 0
let mobileRecording: ChildProcess | null = null
let flowStartWall = 0
let resetCommitted = false

interface S20Checks {
  accountUserName: string
  accountUserId: string
  desktopElectron: string
  desktopWindowBounds: { x: number; y: number; width: number; height: number } | null
  desktopLoggedIn: boolean
  desktopUser: string
  desktopUserPage: boolean
  desktopSearchRow: boolean
  baselineBActiveRt: number
  oldRtId: string
  baselineADesktopActiveRt: number
  baselineADesktopRtIds: string[]
  mobileLoggedInHome: boolean
  mobileDeviceId: string
  mobileUserName: string
  updateModalSeen: boolean
  updateStartCode: number
  updateFinishCode: number
  updateStepUpCount: number
  updateNoStepUp: boolean
  passwordFormClosed: boolean
  dbActiveRtAfterReset: number
  dbAllBRevokedAfterReset: boolean
  dbRevokedTotalAfterReset: number
  dbRevokedUpdatePassCount: number
  dbRevokedClientsAfterReset: string[]
  oldRtRevoked: boolean
  oldRtRevokeReason: string
  auditOperateFound: boolean
  auditOperateId: string
  auditOperation: string
  auditOperateStatus: number
  auditOperateSuccess: boolean
  auditActorUserName: string
  auditOperatedAt: string
  auditAuthLineFound: boolean
  aActiveRtAfterReset: number
  aDesktopListRefreshCode: number
  aSessionPreservedAfterReset: boolean
  mobileKickedToLogin: boolean
  mobileLoginNotice: string
  mobileKickResponseCode: number
  mobileKickRevokeReason: string
  mobileOldPasswordRejected: boolean
  mobileOldPasswordError: string
  mobileNewPasswordLoginOk: boolean
  mobileSessionUserAfterNewLogin: string
  dbActiveRtAfterMobileRelogin: number
  dbActiveRtClientsAfterRelogin: string[]
  newRtId: string
  rtRotatedAfterReset: boolean
  accountsPasswordUpdated: boolean
  aActiveRtAfterMobileRelogin: number
  aDesktopListRefreshAfterReloginCode: number
  aSessionStillValid: boolean
}
const checks: S20Checks = {
  accountUserName: b.userName,
  accountUserId: b.userId,
  desktopElectron: '',
  desktopWindowBounds: null,
  desktopLoggedIn: false,
  desktopUser: '',
  desktopUserPage: false,
  desktopSearchRow: false,
  baselineBActiveRt: 0,
  oldRtId: '',
  baselineADesktopActiveRt: 0,
  baselineADesktopRtIds: [],
  mobileLoggedInHome: false,
  mobileDeviceId: '',
  mobileUserName: '',
  updateModalSeen: false,
  updateStartCode: 0,
  updateFinishCode: 0,
  updateStepUpCount: 0,
  updateNoStepUp: false,
  passwordFormClosed: false,
  dbActiveRtAfterReset: 0,
  dbAllBRevokedAfterReset: false,
  dbRevokedTotalAfterReset: 0,
  dbRevokedUpdatePassCount: 0,
  dbRevokedClientsAfterReset: [],
  oldRtRevoked: false,
  oldRtRevokeReason: '',
  auditOperateFound: false,
  auditOperateId: '',
  auditOperation: '',
  auditOperateStatus: 0,
  auditOperateSuccess: false,
  auditActorUserName: '',
  auditOperatedAt: '',
  auditAuthLineFound: false,
  aActiveRtAfterReset: 0,
  aDesktopListRefreshCode: 0,
  aSessionPreservedAfterReset: false,
  mobileKickedToLogin: false,
  mobileLoginNotice: '',
  mobileKickResponseCode: 0,
  mobileKickRevokeReason: '',
  mobileOldPasswordRejected: false,
  mobileOldPasswordError: '',
  mobileNewPasswordLoginOk: false,
  mobileSessionUserAfterNewLogin: '',
  dbActiveRtAfterMobileRelogin: 0,
  dbActiveRtClientsAfterRelogin: [],
  newRtId: '',
  rtRotatedAfterReset: false,
  accountsPasswordUpdated: false,
  aActiveRtAfterMobileRelogin: 0,
  aDesktopListRefreshAfterReloginCode: 0,
  aSessionStillValid: false,
}
let hadFailure = false
const rootCreds = readCredentials()

async function prepareDesktop(root: {
  userName: string
  password: string
  totpSecret: string
}): Promise<void> {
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
  const electronInfo = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win) {
      win.setBounds({ x: 320, y: 116, width: 1280, height: 800 })
      win.setAlwaysOnTop(true)
      win.show()
      win.focus()
      win.moveTop()
    }
    const bounds = win?.getBounds()
    return {
      electron: process.versions.electron ?? '',
      bounds: bounds
        ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
        : null,
    }
  })
  checks.desktopElectron = electronInfo.electron
  checks.desktopWindowBounds = electronInfo.bounds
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
  await loginViaUI(page, {
    userName: root.userName,
    password: root.password,
    totpSecret: root.totpSecret,
  })
  checks.desktopLoggedIn = true
  checks.desktopUser = root.userName
  mark('desktop.login.done', { url: page.url(), user: root.userName })
  await page.waitForTimeout(700)
  const captured = captureEnvelopes(page, { origin })
  desktop = { app, page, origin, captured }
  await navigateInApp(page, '/system/user')
  await page
    .locator('[data-testid=table-query-search]')
    .first()
    .waitFor({ state: 'visible', timeout: 30_000 })
  const starNotice = page.locator('.n-notification').filter({ hasText: '喜欢这个项目' })
  if ((await starNotice.count()) > 0) {
    await starNotice
      .locator('.n-base-close')
      .first()
      .click()
      .catch(() => undefined)
  }
  await page.waitForTimeout(1800)
  checks.desktopUserPage = true
  mark('desktop.user.page', { origin })
}

async function searchDesktopUser(page: Page, userName: string): Promise<number> {
  if (desktop === null) throw new Error('desktop not ready')
  const { captured } = desktop
  const input = page.locator('form input').first()
  await input.fill(userName)
  await page.waitForTimeout(300)
  const fromIndex = captured.entries.length
  await page.locator('[data-testid=table-query-search]').first().click()
  const hit = await waitForEnvelope(
    captured.entries,
    (entry) =>
      entry.url.includes('/system/user/list') && entry.method === 'POST' && entry.code === 20000,
    20_000,
    fromIndex,
  )
  const row = page.locator('tbody tr').filter({ hasText: userName }).first()
  await expect(row, `用户列表未出现目标账号 ${userName}`).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(500)
  return hit.code ?? 0
}

async function startDesktopCapture(): Promise<void> {
  if (desktop === null) throw new Error('desktop not ready')
  const session = await desktop.page.context().newCDPSession(desktop.page)
  desktopCdp = session
  desktopFrames.length = 0
  let lastKeptAt = 0
  session.on('Page.screencastFrame', (event: unknown) => {
    const ev = event as { data?: string; sessionId?: number }
    if (typeof ev.data === 'string' && typeof ev.sessionId === 'number') {
      const now = Date.now()
      if (desktopFrames.length === 0 || now - lastKeptAt >= 50) {
        desktopFrames.push({ at: now, data: ev.data })
        lastKeptAt = now
      }
      void session
        .send('Page.screencastFrameAck', { sessionId: ev.sessionId })
        .catch(() => undefined)
    }
  })
  await session.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 85,
    everyNthFrame: 1,
    maxWidth: 1264,
    maxHeight: 790,
  })
  mark('desktop.capture.start')
}

async function stopDesktopCapture(): Promise<void> {
  const session = desktopCdp
  if (session !== null) {
    mark('desktop.capture.stop')
    await session.send('Page.stopScreencast').catch(() => undefined)
    await session.detach().catch(() => undefined)
    desktopCdp = null
  }
}

function buildDesktopVideo(): void {
  if (desktopVideoBuilt || desktopFrames.length === 0) return
  const first = desktopFrames[0]
  const last = desktopFrames[desktopFrames.length - 1]
  if (first === undefined || last === undefined) return
  desktopVideoStartWall = first.at
  desktopVideoEndWall = last.at + 300
  const durationMs = Math.max(300, desktopVideoEndWall - desktopVideoStartWall)
  const slots = Math.max(1, Math.round((durationMs / 1000) * DESKTOP_VIDEO_FPS))
  rmSync(DESKTOP_FIXED_DIR, { recursive: true, force: true })
  mkdirSync(DESKTOP_FIXED_DIR, { recursive: true })
  let cursor = 0
  for (let i = 0; i < slots; i++) {
    const t = desktopVideoStartWall + (i * 1000) / DESKTOP_VIDEO_FPS
    for (;;) {
      const next = desktopFrames[cursor + 1]
      if (next === undefined || next.at > t) break
      cursor += 1
    }
    const frame = desktopFrames[cursor]
    if (frame === undefined) break
    writeFileSync(
      path.join(DESKTOP_FIXED_DIR, `f${String(i).padStart(5, '0')}.jpg`),
      Buffer.from(frame.data, 'base64'),
    )
  }
  const out = path.join(DESKTOP_RAW_DIR, 'desktop-renderer.mp4')
  const result = spawnSync(
    FFMPEG,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-framerate',
      String(DESKTOP_VIDEO_FPS),
      '-i',
      path.join(DESKTOP_FIXED_DIR, 'f%05d.jpg'),
      '-vf',
      'pad=1280:800:(ow-iw)/2:(oh-ih)/2:color=0x0b1220,setsar=1',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(DESKTOP_VIDEO_FPS),
      '-movflags',
      '+faststart',
      out,
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 120_000 },
  )
  if (result.status !== 0) {
    throw new Error(`desktop video encode failed: ${String(result.stderr ?? '').slice(0, 300)}`)
  }
  rmSync(DESKTOP_FIXED_DIR, { recursive: true, force: true })
  desktopVideoBuilt = true
  const capture = {
    source: 'Electron renderer CDP Page.startScreencast (JPEG 1264x790, 50ms throttle → 15fps)',
    fps: DESKTOP_VIDEO_FPS,
    videoStartAt: desktopVideoStartWall,
    videoEndAt: desktopVideoEndWall,
    keptFrames: desktopFrames.length,
    slots,
    bytes: statSync(out).size,
  }
  writeFileSync(path.join(DESKTOP_RAW_DIR, 'capture.json'), `${JSON.stringify(capture, null, 2)}\n`)
  mark('desktop.video.built', capture)
}

async function activeRtByClient(userId: string): Promise<Record<string, number>> {
  return withPg(async (pg) => {
    const result = await pg.query<{ client_type: string; n: number }>(
      'SELECT client_type, count(*)::int AS n FROM auth_refresh_token WHERE user_id = $1 AND revoked = false GROUP BY client_type ORDER BY client_type',
      [userId],
    )
    const out: Record<string, number> = {}
    for (const row of result.rows) out[row.client_type] = row.n
    return out
  })
}
async function activeRtIdsByClient(userId: string, clientType: string): Promise<string[]> {
  return withPg(async (pg) => {
    const result = await pg.query<{ id: string }>(
      'SELECT id FROM auth_refresh_token WHERE user_id = $1 AND client_type = $2 AND revoked = false ORDER BY created_at DESC',
      [userId, clientType],
    )
    return result.rows.map((row) => row.id)
  })
}
async function tokenSummaryAfterReset(
  userId: string,
  oldRtId: string,
): Promise<{
  activeByClient: Record<string, number>
  activeTotal: number
  revokedTotal: number
  revokedUpdatePass: number
  revokedClients: string[]
  oldRtRevoked: boolean
  oldRtRevokeReason: string
}> {
  return withPg(async (pg) => {
    const active = await pg.query<{ client_type: string; n: number }>(
      'SELECT client_type, count(*)::int AS n FROM auth_refresh_token WHERE user_id = $1 AND revoked = false GROUP BY client_type ORDER BY client_type',
      [userId],
    )
    const revoked = await pg.query<{
      client_type: string
      revoke_reason: string | null
      n: number
    }>(
      'SELECT client_type, revoke_reason, count(*)::int AS n FROM auth_refresh_token WHERE user_id = $1 AND revoked = true GROUP BY client_type, revoke_reason ORDER BY client_type',
      [userId],
    )
    const old = await pg.query<{ revoked: boolean; revoke_reason: string | null }>(
      'SELECT revoked, revoke_reason FROM auth_refresh_token WHERE id = $1',
      [oldRtId],
    )
    const activeByClient: Record<string, number> = {}
    for (const row of active.rows) activeByClient[row.client_type] = row.n
    return {
      activeByClient,
      activeTotal: Object.values(activeByClient).reduce((sum, n) => sum + n, 0),
      revokedTotal: revoked.rows.reduce((sum, row) => sum + row.n, 0),
      revokedUpdatePass: revoked.rows
        .filter((row) => row.revoke_reason === 'updatePass')
        .reduce((sum, row) => sum + row.n, 0),
      revokedClients: [...new Set(revoked.rows.map((row) => row.client_type))].sort(),
      oldRtRevoked: old.rows[0]?.revoked === true,
      oldRtRevokeReason: old.rows[0]?.revoke_reason ?? '',
    }
  })
}
async function readAuditOperate(
  targetUserId: string,
  actorUserName: string,
  sinceISO: string,
): Promise<{
  id: string
  operation: string
  url: string
  statusCode: number
  success: boolean
  userName: string
  operatedAt: string
} | null> {
  return withPg(async (pg) => {
    const result = await pg.query<{
      id: string
      operation: string | null
      url: string
      status_code: number
      success: boolean
      user_name: string
      operated_at: string
    }>(
      `SELECT id, operation, url, status_code, success, user_name, operated_at
       FROM sys_log_operate
       WHERE url LIKE $1 AND request_data->>'id' = $2 AND operated_at >= $3::timestamptz
       ORDER BY operated_at DESC LIMIT 1`,
      ['%/auth/opaque/admin/password/update/finish', targetUserId, sinceISO],
    )
    const row = result.rows[0]
    if (!row || row.user_name !== actorUserName) return null
    return {
      id: row.id,
      operation: row.operation ?? '',
      url: row.url,
      statusCode: row.status_code,
      success: row.success,
      userName: row.user_name,
      operatedAt: new Date(row.operated_at).toISOString(),
    }
  })
}
function scanBackendAudit(targetUserId: string, sinceMs: number): boolean {
  try {
    for (const name of readdirSync(RECORDING_DIR)) {
      if (!/^backend.*\.log$/.test(name)) continue
      const file = path.join(RECORDING_DIR, name)
      if (statSync(file).mtimeMs < sinceMs - 300_000) continue
      const raw = readFileSync(file)
      let text = raw.toString('utf8')
      if (text.includes('\u0000')) text = raw.toString('utf16le')
      const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g')
      text = text.replace(ansi, '').replaceAll(String.fromCharCode(0), '')
      for (const line of text.split(/\r?\n/)) {
        if (
          line.includes('AuthAudit') &&
          line.includes(targetUserId) &&
          line.includes('admin-password-change') &&
          line.includes('"outcome":"success"')
        ) {
          return true
        }
      }
    }
  } catch {
    /* audit log scan is best effort; DB operate log is authoritative */
  }
  return false
}

async function readKickEnvelope(
  cdpClient: Cdp,
  fromIndex: number,
): Promise<{ code: number; revokeReason: string }> {
  const responses = cdpClient.events
    .slice(fromIndex)
    .filter((event) => event.method === 'Network.responseReceived')
  let fallback: { code: number; revokeReason: string } = { code: 0, revokeReason: '' }
  for (const event of responses) {
    const params = event.params as {
      requestId?: string
      response?: { url?: string; mimeType?: string }
    }
    const url = params.response?.url ?? ''
    const requestId = params.requestId
    if (!requestId || !url.includes('/w/v1/')) continue
    if (
      !url.includes('/auth/refresh') &&
      !url.includes('/system/user/me/profile') &&
      !url.includes('/security/sign')
    ) {
      continue
    }
    const body = await cdpClient.send('Network.getResponseBody', { requestId }).catch(() => null)
    if (!body) continue
    let text = String(body.body ?? '')
    if (body.base64Encoded === true) text = Buffer.from(text, 'base64').toString('utf8')
    try {
      const json = JSON.parse(text) as {
        code?: number
        meta?: { revokeReason?: string }
        data?: { revokeReason?: string }
      }
      const code = json.code ?? 0
      const revokeReason = json.meta?.revokeReason ?? json.data?.revokeReason ?? ''
      if (code === 40102) return { code, revokeReason }
      if (fallback.code === 0 && code !== 0) fallback = { code, revokeReason }
    } catch {
      /* 非 JSON 响应（如空 401）跳过 */
    }
  }
  return fallback
}

function updateAccountsPassword(): void {
  const payload = JSON.parse(readFileSync(ACCOUNTS_PATH, 'utf8')) as { s20b: Account }
  payload.s20b.password = newPassword
  payload.s20b.passwordUpdatedAt = new Date().toISOString()
  writeFileSync(ACCOUNTS_PATH, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8' })
  checks.accountsPasswordUpdated = true
}

function writeChecks(): void {
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
}

function cleanupHandles(): {
  desktop: DesktopState | null
  mobileRecording: ChildProcess | null
  cdp: Cdp | null
} {
  return { desktop, mobileRecording, cdp }
}

async function main(): Promise<void> {
  mark('run.start', {
    scenario: 'S20-admin-reset-password',
    account: b.userName,
    actor: rootCreds.userName,
  })

  // ── 1. Desktop（真实 Electron，CDP 渲染帧采集；不抓物理桌面）：root 登录 → 用户管理 ─────
  await prepareDesktop(rootCreds)
  if (desktop === null) throw new Error('desktop missing')
  const page = desktop.page
  const firstListCode = await searchDesktopUser(page, b.userName)
  checks.desktopSearchRow = firstListCode === 20000
  await shotDesktop(page, '01-desktop-user-list')
  mark('desktop.user.search', { code: firstListCode, rowFound: checks.desktopSearchRow })

  // ── 2. Mobile（Android AVD）：B 用旧口令新鲜登录 ───────────────────────────────────────
  await launchMobileFresh()
  if (cdp === null) throw new Error('mobile cdp missing')
  await waitForMobile(
    cdp,
    (s) => s.login && s.testids.includes('login-password-tab'),
    30_000,
    'mobile fresh login capabilities',
  )
  await refreshScreenY()
  const mobile = await loginMobileWithPassword(
    cdp,
    screenY,
    { userName: b.userName, password: oldPassword },
    's20-mobile-old-login',
  )
  checks.mobileLoggedInHome = mobile.home
  checks.mobileDeviceId = mobile.deviceId
  checks.mobileUserName = await mobileSessionUser(cdp)
  if (checks.mobileUserName !== b.userName) throw new Error('Mobile 登录用户不是账号 B')
  await sleep(1000)
  await shotMobile('01-mobile-home')
  mark('mobile.logged.in', { deviceId: checks.mobileDeviceId, user: checks.mobileUserName })

  // ── 3. 前置基线：B 仅 mobile-app 1 个 active RT；A 的 admin-desktop 会话 id ─────────────
  const bActive = await activeRtByClient(b.userId)
  checks.baselineBActiveRt = Object.values(bActive).reduce((sum, n) => sum + n, 0)
  if (checks.baselineBActiveRt !== 1 || bActive['mobile-app'] !== 1) {
    throw new Error(`前置失败：B 应仅 mobile-app 1 个 active RT（${JSON.stringify(bActive)}）`)
  }
  const bActiveIds = await activeRtIdsByClient(b.userId, 'mobile-app')
  checks.oldRtId = bActiveIds[0] ?? ''
  if (checks.oldRtId === '') throw new Error('未找到 B 的 mobile-app active RT')
  const rootUserId = await withPg(async (pg) => {
    const result = await pg.query<{ id: string }>('SELECT id FROM sys_user WHERE user_name = $1', [
      rootCreds.userName,
    ])
    return result.rows[0]?.id ?? ''
  })
  if (rootUserId === '') throw new Error('未找到 root 账号')
  const aBaselineIds = await activeRtIdsByClient(rootUserId, 'admin-desktop')
  checks.baselineADesktopRtIds = aBaselineIds
  checks.baselineADesktopActiveRt = aBaselineIds.length
  if (aBaselineIds.length < 1) throw new Error('前置失败：A 的 admin-desktop 会话不存在')
  mark('baseline.db', {
    bActiveRt: bActive,
    bOldRtId: checks.oldRtId,
    aBaselineAdminDesktopRt: aBaselineIds.length,
  })

  // ── 4. 开始双录：Desktop 渲染进程 CDP 帧采集 + 手机 screenrecord ─────────────────────────
  await desktop.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.setAlwaysOnTop(true)
    win?.show()
    win?.focus()
    win?.moveTop()
  })
  await sleep(300)
  await startDesktopCapture()
  await sleep(600)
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
  await sleep(1300)
  flowStartWall = Date.now()
  mark('flow.start')

  // ── 5. Desktop：搜索 B → 行菜单「更新密码」→ 填新口令 → 确定 → 20000 ───────────────────
  const row = page.locator('tbody tr').filter({ hasText: b.userName }).first()
  await expect(row, 'Desktop 用户列表未出现 B').toBeVisible({ timeout: 15_000 })
  await row.locator('button').last().click()
  const menu = page.locator('.w-dropdown-menu').filter({ hasText: '更新密码' }).first()
  await expect(menu, '用户行下拉菜单未出现').toBeVisible({ timeout: 10_000 })
  const menuOptions = (await menu.locator('button').allTextContents()).map((text) => text.trim())
  mark('desktop.row.menu', { options: menuOptions })
  await menu.locator('button').filter({ hasText: '更新密码' }).first().click()
  const modal = page.locator('.w-modal').filter({ hasText: '更新密码' }).first()
  await expect(modal, '「更新密码」弹层未出现').toBeVisible({ timeout: 15_000 })
  checks.updateModalSeen = true
  await page.waitForTimeout(500)
  const passwordInput = modal.locator('input').first()
  await passwordInput.fill(newPassword)
  await page.waitForTimeout(500)
  await shotDesktop(page, '02-desktop-update-password-modal')
  mark('desktop.update.modal', { inputType: await passwordInput.getAttribute('type') })

  const entries = desktop.captured.entries
  const fromIndex = entries.length
  const submitStarted = Date.now()
  await modal.locator('button').filter({ hasText: '确定' }).first().click()
  let stepUps = 0
  let finish20000: { code?: number } | undefined
  const handledChallenges = new Set<number>()
  while (Date.now() - submitStarted < 60_000) {
    const slice = entries.slice(fromIndex)
    finish20000 = slice.find(
      (entry) =>
        entry.url.includes('/auth/opaque/admin/password/update/finish') && entry.code === 20000,
    )
    if (finish20000 !== undefined) break
    for (let index = 0; index < slice.length; index++) {
      const entry = slice[index]
      if (
        entry !== undefined &&
        entry.code === 40119 &&
        entry.url.includes('/auth/opaque/admin/password/update/') &&
        !handledChallenges.has(index)
      ) {
        handledChallenges.add(index)
        stepUps += 1
        mark('desktop.update.40119', { stepUp: stepUps, url: entry.url.split('/api')[1] ?? '' })
        await sleep(300)
        await completeSensitiveVerifyWithTotp(page, rootCreds.totpSecret)
        mark('desktop.update.stepup.done', { stepUp: stepUps })
      }
    }
    await sleep(250)
  }
  if (finish20000 === undefined) {
    const recent = entries
      .slice(fromIndex)
      .map(
        (entry) =>
          `${entry.method} ${entry.url.split('/api')[1] ?? ''} → ${entry.code ?? entry.status}`,
      )
    throw new Error(`Desktop 更新密码未得到 finish 20000：${recent.join(' | ').slice(0, 800)}`)
  }
  const sliceAfter = entries.slice(fromIndex)
  const startEntry = sliceAfter.find((entry) =>
    entry.url.includes('/auth/opaque/admin/password/update/start'),
  )
  const finishEntry = sliceAfter.find(
    (entry) =>
      entry.url.includes('/auth/opaque/admin/password/update/finish') && entry.code === 20000,
  )
  checks.updateStartCode = startEntry?.code ?? 0
  checks.updateFinishCode = finishEntry?.code ?? 0
  checks.updateStepUpCount = stepUps
  checks.updateNoStepUp =
    checks.updateStartCode === 20000 && checks.updateFinishCode === 20000 && stepUps === 0
  resetCommitted = checks.updateFinishCode === 20000
  mark('desktop.password.updated', {
    startCode: checks.updateStartCode,
    finishCode: checks.updateFinishCode,
    stepUpCount: stepUps,
  })
  if (resetCommitted) updateAccountsPassword()
  await expect(modal, '更新密码成功后弹层未关闭').toBeHidden({ timeout: 20_000 })
  checks.passwordFormClosed = true
  await page.waitForTimeout(900)
  await shotDesktop(page, '03-desktop-password-updated')
  if (!resetCommitted) throw new Error('管理端更新口令未成功')

  // ── 6. DB 与审计：B 全部 RT 撤销（updatePass）；A 会话未受影响；审计落库/日志 ────────────
  const sinceISO = new Date(flowStartWall - 2000).toISOString()
  const summary = await tokenSummaryAfterReset(b.userId, checks.oldRtId)
  checks.dbActiveRtAfterReset = summary.activeTotal
  checks.dbAllBRevokedAfterReset = summary.activeTotal === 0
  checks.dbRevokedTotalAfterReset = summary.revokedTotal
  checks.dbRevokedUpdatePassCount = summary.revokedUpdatePass
  checks.dbRevokedClientsAfterReset = summary.revokedClients
  checks.oldRtRevoked = summary.oldRtRevoked
  checks.oldRtRevokeReason = summary.oldRtRevokeReason
  mark('db.after.reset', {
    active: summary.activeByClient,
    revokedTotal: summary.revokedTotal,
    revokedUpdatePass: summary.revokedUpdatePass,
    revokedClients: summary.revokedClients,
    oldRtRevoked: summary.oldRtRevoked,
    oldRtRevokeReason: summary.oldRtRevokeReason,
  })
  if (
    !checks.dbAllBRevokedAfterReset ||
    !checks.oldRtRevoked ||
    checks.oldRtRevokeReason !== 'updatePass'
  ) {
    throw new Error(`重置口令后 B 的 RT 未全部按 updatePass 撤销：${JSON.stringify(summary)}`)
  }
  const audit = await readAuditOperate(b.userId, rootCreds.userName, sinceISO)
  if (audit !== null) {
    checks.auditOperateFound = true
    checks.auditOperateId = audit.id
    checks.auditOperation = audit.operation
    checks.auditOperateStatus = audit.statusCode
    checks.auditOperateSuccess = audit.success
    checks.auditActorUserName = audit.userName
    checks.auditOperatedAt = audit.operatedAt
  }
  checks.auditAuthLineFound = scanBackendAudit(b.userId, flowStartWall)
  const aAfterResetIds = await activeRtIdsByClient(rootUserId, 'admin-desktop')
  checks.aActiveRtAfterReset = aAfterResetIds.length
  checks.aSessionPreservedAfterReset =
    aAfterResetIds.length === aBaselineIds.length &&
    aBaselineIds.every((id) => aAfterResetIds.includes(id))
  const refreshCode = await searchDesktopUser(page, b.userName)
  checks.aDesktopListRefreshCode = refreshCode
  mark('desktop.session.after.reset', {
    activeAdminDesktopRt: checks.aActiveRtAfterReset,
    preserved: checks.aSessionPreservedAfterReset,
    listRefreshCode: refreshCode,
    auditFound: checks.auditOperateFound,
    auditOperation: checks.auditOperation,
    auditSuccess: checks.auditOperateSuccess,
    auditAuthLineFound: checks.auditAuthLineFound,
  })
  if (!checks.aSessionPreservedAfterReset) throw new Error('重置口令后 A 的 Desktop 会话发生变化')

  // ── 7. Mobile：下一次受保护请求被踢 → 登录页提示凭据变更 → 旧口令失败 → 新口令成功 ──────
  if (cdp === null) throw new Error('mobile cdp missing')
  await cdp.send('Network.enable')
  const netFrom = cdp.events.length
  mark('mobile.kick.start')
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'profile-entry-after-reset')
  const kicked = await waitForMobile(
    cdp,
    (s) => s.login || s.home,
    25_000,
    'mobile after password reset',
  )
  if (!kicked.login) throw new Error('管理员重置口令后手机仍停留在首页')
  checks.mobileKickedToLogin = true
  await sleep(600)
  checks.mobileLoginNotice = await cdp.evaluate<string>(
    `(document.querySelector('[data-testid=login-notice]')?.textContent || '').replace(/\\s+/g, ' ').trim()`,
  )
  const kickEnvelope = await readKickEnvelope(cdp, netFrom)
  checks.mobileKickResponseCode = kickEnvelope.code
  checks.mobileKickRevokeReason = kickEnvelope.revokeReason
  await sleep(1400)
  await shotMobile('02-mobile-kicked-login')
  mark('mobile.kicked.login', {
    notice: checks.mobileLoginNotice.slice(0, 160),
    kickCode: checks.mobileKickResponseCode,
    revokeReason: checks.mobileKickRevokeReason,
  })

  await submitMobilePassword(
    cdp,
    screenY,
    { userName: b.userName, password: oldPassword },
    's20-mobile-old-password',
  )
  let mobileNow = await waitForMobile(
    cdp,
    (s) => s.loginError !== '' || s.home,
    30_000,
    'old password result',
  )
  if (mobileNow.home) throw new Error('旧口令仍可登录')
  checks.mobileOldPasswordRejected = true
  checks.mobileOldPasswordError = mobileNow.loginError
  await sleep(1300)
  await shotMobile('03-mobile-old-password-error')
  mark('mobile.old.rejected', { error: checks.mobileOldPasswordError.slice(0, 160) })

  await tapMobile(cdp, screenY, '[data-testid=password-input]', 'new-password-focus')
  await cdp.evaluate(
    `(() => { const el = document.querySelector('[data-testid=password-input]'); if (!el) return false; el.focus(); el.select(); return true })()`,
  )
  await cdp.send('Input.insertText', { text: newPassword })
  await sleep(400)
  const typedLength = await cdp.evaluate<number>(
    `(() => { const e = document.querySelector('[data-testid=password-input]'); return e ? e.value.length : -1 })()`,
  )
  if (typedLength !== newPassword.length) {
    throw new Error(`新口令输入长度异常：${typedLength} ≠ ${newPassword.length}`)
  }
  mark('mobile.new.submit')
  await tapMobile(cdp, screenY, '[data-testid=password-login-submit]', 'new-password-submit')
  mobileNow = await waitForMobile(
    cdp,
    (s) => s.home || s.loginError !== '',
    45_000,
    'new password result',
  )
  if (!mobileNow.home) throw new Error(`新口令登录失败：${mobileNow.loginError.slice(0, 160)}`)
  checks.mobileNewPasswordLoginOk = true
  checks.mobileSessionUserAfterNewLogin = await mobileSessionUser(cdp)
  if (checks.mobileSessionUserAfterNewLogin !== b.userName) {
    throw new Error('新口令登录后用户不是账号 B')
  }
  await sleep(1200)
  await shotMobile('04-mobile-new-password-home')
  mark('mobile.new.login.ok', { user: checks.mobileSessionUserAfterNewLogin })

  const reloginActive = await activeRtByClient(b.userId)
  checks.dbActiveRtAfterMobileRelogin = Object.values(reloginActive).reduce((sum, n) => sum + n, 0)
  checks.dbActiveRtClientsAfterRelogin = Object.keys(reloginActive).sort()
  const newMobileIds = await activeRtIdsByClient(b.userId, 'mobile-app')
  checks.newRtId = newMobileIds[0] ?? ''
  checks.rtRotatedAfterReset =
    checks.dbActiveRtAfterMobileRelogin === 1 &&
    checks.newRtId !== '' &&
    checks.newRtId !== checks.oldRtId
  mark('db.after.mobile.relogin', {
    active: reloginActive,
    newRtId: checks.newRtId,
    rotated: checks.rtRotatedAfterReset,
  })
  if (
    checks.dbActiveRtAfterMobileRelogin !== 1 ||
    checks.dbActiveRtClientsAfterRelogin[0] !== 'mobile-app'
  ) {
    throw new Error(`新口令登录后 B 的 active RT 异常：${JSON.stringify(reloginActive)}`)
  }

  // ── 8. A 会话不受影响：active admin-desktop RT 不变、Desktop 仍可列出用户 ──────────────────
  const aAfterReloginIds = await activeRtIdsByClient(rootUserId, 'admin-desktop')
  checks.aActiveRtAfterMobileRelogin = aAfterReloginIds.length
  const refreshAfter = await searchDesktopUser(page, b.userName)
  checks.aDesktopListRefreshAfterReloginCode = refreshAfter
  checks.aSessionStillValid =
    aAfterReloginIds.length === aBaselineIds.length &&
    aBaselineIds.every((id) => aAfterReloginIds.includes(id)) &&
    refreshAfter === 20000 &&
    page.url().includes('/system/user')
  await shotDesktop(page, '04-desktop-session-after')
  mark('desktop.session.after.relogin', {
    activeAdminDesktopRt: checks.aActiveRtAfterMobileRelogin,
    listRefreshCode: refreshAfter,
    valid: checks.aSessionStillValid,
  })
  if (!checks.aSessionStillValid) throw new Error('B 重登后 A 的 Desktop 会话不再正常')
  mark('run.flow.complete')
}

try {
  await main()
} catch (error) {
  hadFailure = true
  mark('run.failed', { error: error instanceof Error ? error.message : String(error) })
  console.error(error)
}

writeChecks()
try {
  const handles = cleanupHandles()
  await stopDesktopCapture()
  try {
    buildDesktopVideo()
  } catch (error) {
    hadFailure = true
    mark('desktop.video.failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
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
  if (handles.cdp) {
    try {
      handles.cdp.close()
    } catch {
      /* ignore */
    }
  }
  if (handles.desktop) {
    await handles.desktop.app.close().catch(() => undefined)
  }
  // 不保留 Desktop 会话存储与设备密钥（含 token / IndexedDB）
  try {
    rmSync(ELECTRON_USER_DATA, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    /* ignore */
  }
  try {
    rmSync(DESKTOP_FIXED_DIR, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
  writeChecks()
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        ok: !hadFailure,
        scenario: 'S20-admin-reset-password',
        startedAt: new Date(scriptStart).toISOString(),
        finishedAt: new Date().toISOString(),
        account: { userName: b.userName, userId: b.userId },
        actor: { userName: rootCreds.userName },
        desktop: {
          raw: 'desktop-raw/desktop-renderer.mp4',
          bytes: existsSync(path.join(DESKTOP_RAW_DIR, 'desktop-renderer.mp4'))
            ? statSync(path.join(DESKTOP_RAW_DIR, 'desktop-renderer.mp4')).size
            : 0,
          capture: existsSync(path.join(DESKTOP_RAW_DIR, 'capture.json'))
            ? JSON.parse(readFileSync(path.join(DESKTOP_RAW_DIR, 'capture.json'), 'utf8'))
            : null,
          runtime:
            'Electron 真实应用（Playwright _electron；CDP Page.startScreencast 1264×790 → 15fps；无物理桌面）',
        },
        mobile: {
          serial: SERIAL,
          raw: 'mobile-raw/screenrecord.mp4',
          bytes: existsSync(path.join(MOBILE_RAW_DIR, 'screenrecord.mp4'))
            ? statSync(path.join(MOBILE_RAW_DIR, 'screenrecord.mp4')).size
            : 0,
          runtime: 'Android AVD 模拟器（非真机）',
        },
        flowStartAt: new Date(flowStartWall).toISOString(),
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
