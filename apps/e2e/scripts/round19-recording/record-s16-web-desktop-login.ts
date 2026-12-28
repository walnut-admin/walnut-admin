/**
 * Round19 S16：Web 发起桌面一键登录 → Desktop 原生确认（真实 OS 深链 + 原生确认框）。
 * 左 Web（外部 headed Chromium）：登录页点桌面登录 → create 20000 → 本机发现端口不可用 → 深链降级
 * → 真实 OS 唤起 walnut-admin:// → 等待匹配码 → claim 20000 → root MFA → 登录成功。
 * 右 Desktop（Electron 真实壳）：root 登录 → 设备密钥 → 深链 received → 摘要验签 → Windows
 * TaskDialog 原生确认「允许」→ 设备密钥签名 approve（PrintWindow 窗口级捕获，不抓物理桌面）。
 * 安全：root 口令/TOTP/token/verifier 不入日志/checks/events/成片；Web TOTP 输入圆点遮挡；深链 URL
 * （intent+challenge 公开值）写 gitignored 日志并校验不含 verifier；设备密钥只在主进程。
 * 前置：后端 3001（DESKTOP_SUMMARY_PRIVATE_KEY）、4173、Desktop/admin 构建、`credentials.json`；LINK 见 SCENARIO-LIST.md。
 */
import type {
  Browser,
  BrowserContext,
  CDPSession,
  ElectronApplication,
  Page,
} from '@playwright/test'
import type { ChildProcess } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { chromium, _electron as electron } from '@playwright/test'
import {
  flushTrackedDevices,
  newBrowserContext,
  resolveDeviceId,
  uniqueLocalIp,
} from '../../lib/device-fixtures.ts'
import { deleteAuthDeviceKeysForDevice, deleteDeviceRow, withPg } from '../../lib/pg.ts'
import { rootClient } from '../../lib/protocol/root-client.ts'
import { SIGN_USER_AGENT } from '../../lib/protocol/sign.ts'
import { deleteDeviceScopedKeys, deleteRiskDeviceState, withRedis } from '../../lib/redis.ts'
import {
  captureEnvelopes,
  loginViaUI,
  markAppIntroSeen,
  SIDEBAR_MENU_SELECTOR,
  solveCapWidget,
  verifyMfaIfPresent,
} from '../../lib/ui.ts'
import { ensureDesktopSummaryKeyPair, readCredentials, WEB_ORIGIN } from '../../scripts/env.ts'
import { installRecordingRedaction } from './redaction.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s16-web-desktop-login')
const WEB_RAW_DIR = path.join(OUT, 'web-raw')
const DESKTOP_RAW_DIR = path.join(OUT, 'desktop-raw')
const DESKTOP_FIXED_DIR = path.join(OUT, '.desktop-frames')
const DIALOG_RAW_DIR = path.join(OUT, 'dialog-raw')
const SHOTS_DIR = path.join(OUT, 'screenshots')
const LOG_DIR = path.join(OUT, 'logs')
const ELECTRON_USER_DATA = path.join(OUT, 'electron-userdata')
const FFMPEG = path.join(
  REPO,
  'verification-artifacts/2026-12-19-round5/video/tools/package/ffmpeg.exe',
)
const DESKTOP_VIDEO_FPS = 15
for (const dir of [OUT, SHOTS_DIR, LOG_DIR, ELECTRON_USER_DATA]) mkdirSync(dir, { recursive: true })
for (const dir of [WEB_RAW_DIR, DESKTOP_RAW_DIR, DESKTOP_FIXED_DIR, DIALOG_RAW_DIR]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const electronExecutable = createRequire(path.join(REPO, 'apps/desktop/package.json'))(
  'electron',
) as string
const cleanEnv = { ...process.env }
delete cleanEnv.ELECTRON_RUN_AS_NODE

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

function runPs(script: string, args: string[], timeout = 30_000): string {
  const r = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPT_DIR, script), ...args],
    { encoding: 'utf8', windowsHide: true, timeout },
  )
  return [String(r.stdout ?? ''), String(r.stderr ?? '')]
    .filter((part) => part.trim() !== '')
    .join('\n')
}
function pidsBy(pattern: string, name = 'chrome.exe'): string {
  const cmd = `(Get-CimInstance Win32_Process -Filter "Name='${name}'" | Where-Object { $_.CommandLine -match '${pattern}' } | ForEach-Object { $_.ProcessId }) -join ','`
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', cmd], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20_000,
  })
  return String(r.stdout ?? '').trim()
}
function reg(args: string[]): { status: number; stdout: string } {
  const r = spawnSync('reg.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 20_000 })
  return { status: r.status ?? -1, stdout: String(r.stdout ?? '') }
}
async function shotWeb(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) })
  mark('web.screenshot', { name })
}
function copyDialogStill(): void {
  const metaPath = path.join(DIALOG_RAW_DIR, 'meta.json')
  if (!existsSync(metaPath)) return
  try {
    const meta = JSON.parse(readFileSync(metaPath, 'utf8').replace(/^\uFEFF/, '')) as {
      frames?: Array<{ file: string }>
    }
    const frame = meta.frames?.[Math.floor((meta.frames.length ?? 1) / 2)]
    if (frame) {
      copyFileSync(
        path.join(DIALOG_RAW_DIR, frame.file),
        path.join(SHOTS_DIR, '02-native-confirm-dialog.png'),
      )
      mark('dialog.still.saved', { file: frame.file })
    }
  } catch {
    /* ignore */
  }
}
async function cleanupDevice(deviceId: string): Promise<void> {
  if (deviceId === '') return
  await withPg(async (pg) => {
    await deleteAuthDeviceKeysForDevice(pg, deviceId)
    await pg.query('DELETE FROM auth_refresh_token WHERE device_id = $1', [deviceId])
    await pg.query('DELETE FROM sys_user_device WHERE device_id = $1', [deviceId])
    await deleteDeviceRow(pg, deviceId)
  })
  await withRedis(async (client) => {
    await deleteDeviceScopedKeys(client, deviceId)
    await deleteRiskDeviceState(client, deviceId)
  })
}

interface S16Checks {
  deviceLoginBefore: number
  deviceLoginEnabled: boolean
  deviceLoginRestored: boolean
  desktopUser: string
  desktopLoginOk: boolean
  desktopElectron: string
  desktopOrigin: string
  desktopDeviceId: string
  desktopLocalApiDisabled: boolean
  desktopDeepLinkLogSeen: boolean
  desktopSummaryVerified: boolean
  desktopApproveLogged: boolean
  dialogSeen: boolean
  dialogAllowClicked: boolean
  dialogFrames: number
  dialogWidth: number
  dialogHeight: number
  dialogStartedAt: number
  dialogEndedAt: number
  desktopApproveCode: number
  desktopKeyRegisterCode: number
  deviceKeyStatus: string
  deviceKeyLastUsed: boolean
  webBootCapSolved: boolean
  webLoginButtonVisible: boolean
  webLoopbackFallbackHintSeen: boolean
  webCreateCode: number
  webClaimCode: number
  webClaimState: string
  intentState: string
  webMfaSeen: boolean
  webMfaVerified: boolean
  webFinalUrl: string
  webLoggedIn: boolean
  webDeviceId: string
  webNewSessionRtCount: number
  desktopActiveRtCount: number
  deepLinkUrlCount: number
  deepLinkHost: string
  deepLinkHasIntentAndChallenge: boolean
  deepLinkContainsVerifier: boolean
  verifierNotInLogs: boolean
  osPromptClicked: boolean
  webRawBytes: number
  desktopFramesKept: number
  desktopVideoBytes: number
  desktopVideoStartAt: number
  desktopVideoEndAt: number
}
const checks: S16Checks = {
  deviceLoginBefore: 0,
  deviceLoginEnabled: false,
  deviceLoginRestored: false,
  desktopUser: '',
  desktopLoginOk: false,
  desktopElectron: '',
  desktopOrigin: '',
  desktopDeviceId: '',
  desktopLocalApiDisabled: true,
  desktopDeepLinkLogSeen: false,
  desktopSummaryVerified: false,
  desktopApproveLogged: false,
  dialogSeen: false,
  dialogAllowClicked: false,
  dialogFrames: 0,
  dialogWidth: 0,
  dialogHeight: 0,
  dialogStartedAt: 0,
  dialogEndedAt: 0,
  desktopApproveCode: 0,
  desktopKeyRegisterCode: 0,
  deviceKeyStatus: '',
  deviceKeyLastUsed: false,
  webBootCapSolved: false,
  webLoginButtonVisible: false,
  webLoopbackFallbackHintSeen: false,
  webCreateCode: 0,
  webClaimCode: 0,
  webClaimState: '',
  intentState: '',
  webMfaSeen: false,
  webMfaVerified: false,
  webFinalUrl: '',
  webLoggedIn: false,
  webDeviceId: '',
  webNewSessionRtCount: 0,
  desktopActiveRtCount: 0,
  deepLinkUrlCount: 0,
  deepLinkHost: '',
  deepLinkHasIntentAndChallenge: false,
  deepLinkContainsVerifier: false,
  verifierNotInLogs: false,
  osPromptClicked: false,
  webRawBytes: 0,
  desktopFramesKept: 0,
  desktopVideoBytes: 0,
  desktopVideoStartAt: 0,
  desktopVideoEndAt: 0,
}

let browser: Browser | null = null
let context: BrowserContext | null = null
let page: Page | null = null
let desktopApp: ElectronApplication | null = null
let desktopCdp: CDPSession | null = null
const desktopFrames: Array<{ at: number; data: string }> = []
let desktopVideoBuilt = false
let desktopVideoStartWall = 0
let desktopVideoEndWall = 0
let electronLog = ''
let rootSession: Awaited<ReturnType<typeof rootClient>> | null = null
let desktopOrigin = ''
let desktopDeviceId = ''
let originalProtocolCommand = ''
let deviceLoginPrevious = 0
let dialogProc: ChildProcess | null = null
let dialogDone: Promise<void> | null = null
let dialogOut = ''
let hadFailure = false
let flowStartWall = 0
let webContextWall = 0
let verifier = ''
let intentId = ''
let claimFinalCode = 0
let claimFinalState = ''
let webCreateCode = 0
let desktopCaptured: ReturnType<typeof captureEnvelopes> | null = null
let webMfaSeen = false

async function startDesktopCapture(desktopPage: Page): Promise<void> {
  const session = await desktopPage.context().newCDPSession(desktopPage)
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
    mark('desktop.capture.stop', { keptFrames: desktopFrames.length })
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
  checks.desktopFramesKept = desktopFrames.length
  checks.desktopVideoStartAt = desktopVideoStartWall
  checks.desktopVideoEndAt = desktopVideoEndWall
  const capture = {
    source: 'Electron renderer CDP Page.startScreencast (JPEG 1264x790, 50ms throttle → 15fps)',
    fps: DESKTOP_VIDEO_FPS,
    videoStartAt: desktopVideoStartWall,
    videoEndAt: desktopVideoEndWall,
    keptFrames: desktopFrames.length,
    slots,
    bytes: statSync(out).size,
  }
  checks.desktopVideoBytes = capture.bytes
  writeFileSync(path.join(DESKTOP_RAW_DIR, 'capture.json'), `${JSON.stringify(capture, null, 2)}\n`)
  mark('desktop.video.built', capture)
}

async function main(): Promise<void> {
  mark('run.start', { scenario: 'S16-web-desktop-login', adb: false })
  const creds = readCredentials()
  checks.desktopUser = creds.userName
  rootSession = await rootClient()
  const rootUserId =
    (await withPg(async (pg) =>
      pg
        .query<{ id: string }>('SELECT id FROM sys_user WHERE user_name = $1 LIMIT 1', [
          creds.userName,
        ])
        .then((r) => r.rows[0]?.id),
    )) ?? ''
  if (rootUserId === '') throw new Error('root 账号不存在')

  // ── 1. 开启 app.auth.deviceLogin（root 协议客户端 + 真实 40119→TOTP step-up）──────────
  const eff = await rootSession.root<{
    items: Array<{ key: string; value: unknown; version: number; source: string }>
  }>('GET', '/system/policy-center/effective?key=app.auth.deviceLogin')
  const item = eff.items[0]
  if (!item) throw new Error('effective 未返回 app.auth.deviceLogin')
  deviceLoginPrevious = Number(item.value ?? 0)
  checks.deviceLoginBefore = deviceLoginPrevious
  if (deviceLoginPrevious !== 1) {
    await rootSession.rootWithStepUp('PATCH', '/system/policy-center/app-settings', {
      key: 'app.auth.deviceLogin',
      value: 1,
      expectedVersion: item.version,
      reason: 'S16 recording enable deviceLogin',
    })
  }
  const pub = await rootSession.root<{ auth?: { deviceLogin?: boolean } }>(
    'GET',
    '/app/setting/public',
  )
  checks.deviceLoginEnabled = pub.auth?.deviceLogin === true
  mark('setting.deviceLogin', {
    before: deviceLoginPrevious,
    public: checks.deviceLoginEnabled,
  })
  if (!checks.deviceLoginEnabled) throw new Error('app.auth.deviceLogin 开启失败')

  // ── 2. Desktop Electron（独立 userData）：root 真实 OPAQUE+TOTP 登录 ──────────────────
  desktopApp = await electron.launch({
    executablePath: electronExecutable,
    args: [path.join(REPO, 'apps/desktop'), `--user-data-dir=${ELECTRON_USER_DATA}`],
    env: {
      ...cleanEnv,
      DESKTOP_BACKEND_ORIGIN: 'http://127.0.0.1:3001/w/v1',
      DESKTOP_SOCKET_ORIGIN: 'http://127.0.0.1:3002/walnut-path/',
      DESKTOP_ADMIN_DIST: path.join(REPO, 'apps/admin/dist-staging'),
      DESKTOP_LOCAL_API: '0',
      DESKTOP_SUMMARY_PUBLIC_KEY: ensureDesktopSummaryKeyPair().publicKey,
    },
    timeout: 60_000,
  })
  const dproc = desktopApp.process()
  dproc.stdout?.on('data', (d: Buffer) => {
    electronLog += String(d)
  })
  dproc.stderr?.on('data', (d: Buffer) => {
    electronLog += String(d)
  })
  const dpage = await desktopApp.firstWindow()
  await dpage.waitForLoadState('domcontentloaded')
  desktopOrigin = new URL(dpage.url()).origin
  checks.desktopOrigin = desktopOrigin
  const electronInfo = await desktopApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win) {
      win.setBounds({ x: 320, y: 116, width: 1280, height: 800 })
      win.show()
      win.focus()
    }
    return { version: process.versions.electron ?? '' }
  })
  checks.desktopElectron = electronInfo.version
  await desktopApp.evaluate(async ({ session }, targetOrigin) => {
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
  }, desktopOrigin)
  const realGoto = dpage.goto.bind(dpage)
  dpage.goto = ((url: string, options?: Parameters<typeof realGoto>[1]) =>
    realGoto(new URL(url, dpage.url()).href, options)) as typeof dpage.goto
  await dpage.waitForTimeout(700)
  const desktopLogin = await loginViaUI(dpage, {
    userName: creds.userName,
    password: creds.password,
    totpSecret: creds.totpSecret,
  })
  checks.desktopLoginOk = true
  desktopDeviceId = await resolveDeviceId(dpage)
  checks.desktopDeviceId = desktopDeviceId
  desktopCaptured = captureEnvelopes(dpage, { origin: desktopOrigin })
  mark('desktop.login.done', {
    user: creds.userName,
    mfaVerified: desktopLogin.mfaVerified,
    electron: checks.desktopElectron,
    deviceIdMasked: `${desktopDeviceId.slice(0, 6)}…`,
  })
  await dpage.waitForTimeout(900)

  // ── 3. 包装协议命令（记录公开深链 URL 后启动 Electron 同 userData 实例）────────────────
  const q = reg(['query', 'HKCU\\Software\\Classes\\walnut-admin\\shell\\open\\command', '/ve'])
  const regOut = Buffer.from(q.stdout, 'latin1').toString('latin1')
  const m = regOut.match(/REG_SZ\s+(.+)/)
  originalProtocolCommand = (m?.[1] ?? '').trim()
  const deeplinkLog = path.join(LOG_DIR, 'deeplink-launch.log')
  rmSync(deeplinkLog, { force: true })
  const wrapperPath = path.join(LOG_DIR, 'protocol-launch.cmd')
  const appPath = path.join(REPO, 'apps/desktop')
  writeFileSync(
    wrapperPath,
    [
      '@echo off',
      `echo "%~1">>"${deeplinkLog}"`,
      `start "" "${electronExecutable}" "${appPath}" "--user-data-dir=${ELECTRON_USER_DATA}" "%~1"`,
      '',
    ].join('\r\n'),
  )
  const wrapperCmd = `"${wrapperPath}" "%1"`
  const regSet = reg([
    'add',
    'HKCU\\Software\\Classes\\walnut-admin\\shell\\open\\command',
    '/ve',
    '/d',
    wrapperCmd,
    '/f',
  ])
  mark('protocol.registered', {
    status: regSet.status,
    commandKind: 'wrapper-log-then-launch-electron-same-userdata',
    hadOriginal: originalProtocolCommand !== '',
  })
  if (regSet.status !== 0) throw new Error('注册 walnut-admin 协议包装命令失败')

  // ── 4. 外部 headed Chromium：登录页（CAP 预解）→ 桌面登录按钮 ──────────────────────────
  browser = await chromium.launch({
    headless: false,
    env: cleanEnv,
    args: [`--user-agent=${SIGN_USER_AGENT}`, '--no-first-run', '--no-default-browser-check'],
  })
  webContextWall = Date.now()
  context = await newBrowserContext(browser, {
    realIp: uniqueLocalIp(),
    viewport: { width: 1440, height: 900 },
    video: { dir: WEB_RAW_DIR, size: { width: 1440, height: 900 } },
  })
  page = await context.newPage()
  const web = page
  await installRecordingRedaction(context)
  await web.goto(`${WEB_ORIGIN}/auth`, { waitUntil: 'domcontentloaded', timeout: 30_000 })
  await markAppIntroSeen(web)
  checks.webBootCapSolved = await solveCapWidget(web, { timeoutMs: 60_000 }).catch(() => false)
  web.on('response', (resp) => {
    void (async () => {
      try {
        const url = resp.url()
        if (!url.includes('/auth/device/intent')) return
        const body = (await resp.json()) as {
          code?: number
          data?: { state?: string; intentId?: string; verifier?: string }
        }
        const code = body.code ?? 0
        const pathname = new URL(url).pathname
        if (pathname.endsWith('/auth/device/intent') && resp.request().method() === 'POST') {
          webCreateCode = code
          if (typeof body.data?.intentId === 'string') intentId = body.data.intentId
          if (typeof body.data?.verifier === 'string') verifier = body.data.verifier
        }
        if (pathname.endsWith('/claim') && resp.request().method() === 'POST') {
          claimFinalCode = code
          claimFinalState = body.data?.state ?? ''
        }
      } catch {
        /* ignore */
      }
    })()
  })
  const loginButton = web.locator('[data-testid=desktop-login-button]')
  await loginButton.waitFor({ state: 'visible', timeout: 30_000 })
  checks.webLoginButtonVisible = true
  mark('web.login.page.ready', {
    capSolved: checks.webBootCapSolved,
    deviceLogin: checks.deviceLoginEnabled,
  })
  await web.waitForTimeout(600)

  // 预等下一个 TOTP 时间步：Desktop 登录刚用掉当前步，保证 Web claim 后的 MFA 立即用新步
  const nextWindow = (Math.floor(Date.now() / 30_000) + 1) * 30_000 + 1_500
  const waitMs = nextWindow - Date.now()
  mark('preflow.totp.wait', { waitMs: Math.max(0, waitMs) })
  if (waitMs > 0) await sleep(waitMs)

  // ── 5. 开始 Desktop 渲染帧采集 + 原生确认框序列捕获 + flow.start ──────────────────────
  flowStartWall = Date.now()
  mark('flow.start', { webContextWall, flowStartWall, desktopOrigin })
  await startDesktopCapture(dpage)
  const electronPids = pidsBy('s16-web-desktop-login.*electron-userdata', 'electron.exe')
  if (electronPids === '') throw new Error('未能解析到本场景 Electron 进程 PID')
  dialogProc = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(SCRIPT_DIR, 's16-capture-dialog-sequence.ps1'),
      '-Pids',
      electronPids,
      '-TitlePattern',
      '确认桌面登录',
      '-OutDir',
      DIALOG_RAW_DIR,
      '-Fps',
      '12',
      '-MaxSeconds',
      '25',
    ],
    { windowsHide: true },
  )
  dialogProc.stdout?.on('data', (d: Buffer) => {
    dialogOut += String(d)
  })
  dialogProc.stderr?.on('data', (d: Buffer) => {
    dialogOut += String(d)
  })
  dialogDone = new Promise<void>((resolve) => {
    dialogProc?.once('exit', () => resolve())
  })
  mark('dialog.capture.start')
  await sleep(500)
  await shotWeb(web, '01-web-login-desktop-entry')

  // ── 6. Web 点「使用本机桌面端登录」→ create → 深链降级 → 真实 OS 唤起 → 原生确认 ──────
  const chromePids = pidsBy('playwright_chromiumdev_profile')
  await loginButton.click()
  mark('web.desktopLogin.clicked', { chromePidsKnown: chromePids !== '' })
  let promptClicked = false
  let lastChromeTree = ''
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await sleep(450)
    lastChromeTree = runPs('s16-uia-describe-windows.ps1', [
      '-Pids',
      chromePids,
      '-TitlePattern',
      'Google Chrome for Testing',
    ])
    if (lastChromeTree.includes('要打开')) {
      const out = runPs('s16-uia-click-window-button.ps1', [
        '-Pids',
        chromePids,
        '-TitlePattern',
        'Google Chrome for Testing',
        '-ClickPattern',
        '^(打开|Open)',
      ])
      if (out.includes('INVOKED')) {
        promptClicked = true
        mark('os.protocol.prompt.clicked', {
          attempt,
          invoked: out.trim().slice(0, 120),
        })
        break
      }
    }
  }
  if (!promptClicked) {
    mark('os.protocol.prompt.timeout', { tree: lastChromeTree.slice(0, 500) })
  }
  checks.osPromptClicked = promptClicked
  if (!promptClicked) throw new Error('未能在 Chrome 外部协议提示中点击打开')

  let dialogSeen = false
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await sleep(400)
    const tree = runPs('s16-uia-describe-windows.ps1', [
      '-Pids',
      electronPids,
      '-TitlePattern',
      '确认桌面登录',
    ])
    if (tree.includes('WIN ')) {
      dialogSeen = true
      mark('native.dialog.visible', { attempt })
      break
    }
  }
  checks.dialogSeen = dialogSeen
  if (!dialogSeen) {
    throw new Error(
      `原生确认框未出现；Web=${((await web.locator('body').textContent()) ?? '').slice(0, 300)}`,
    )
  }
  const fallbackHint = web.locator('[data-testid=desktop-loopback-fallback-hint]')
  checks.webLoopbackFallbackHintSeen = await fallbackHint.isVisible().catch(() => false)
  await sleep(1400)
  await shotWeb(web, '02-web-waiting-match-code')
  copyDialogStill()
  await sleep(500)
  const allowOut = runPs('s16-uia-click-child-button.ps1', [
    '-Pids',
    electronPids,
    '-TitlePattern',
    '确认桌面登录',
    '-ButtonText',
    '允许',
  ])
  checks.dialogAllowClicked = allowOut.includes('DONE clicked')
  mark('native.dialog.allowed', { clicked: checks.dialogAllowClicked })
  if (!checks.dialogAllowClicked)
    throw new Error(`原生确认框「允许」未点击成功：${allowOut.slice(0, 200)}`)

  // ── 7. Web claim（CLAIMED）→ root MFA（真实 TOTP，输入遮挡）→ 登录成功 ────────────────
  const claimStart = Date.now()
  while (Date.now() - claimStart < 20_000) {
    if (claimFinalState === 'CLAIMED' && claimFinalCode === 20000) break
    await sleep(250)
  }
  checks.webCreateCode = webCreateCode
  checks.webClaimCode = claimFinalCode
  checks.webClaimState = claimFinalState
  mark('web.claim', {
    createCode: checks.webCreateCode,
    claimCode: checks.webClaimCode,
    state: claimFinalState,
  })
  if (checks.webClaimState !== 'CLAIMED' || checks.webClaimCode !== 20000) {
    throw new Error(`Web claim 未成功：state=${checks.webClaimState} code=${checks.webClaimCode}`)
  }
  await sleep(600)
  if (new URL(web.url()).pathname === '/mfa-verified') {
    webMfaSeen = true
    mark('web.mfa.visible')
  }
  if (webMfaSeen) {
    checks.webMfaVerified = await verifyMfaIfPresent(web, creds.totpSecret)
    mark('web.mfa.done', { verified: checks.webMfaVerified })
  }
  checks.webMfaSeen = webMfaSeen
  await web.waitForURL((url) => url.pathname !== '/auth' && url.pathname !== '/mfa-verified', {
    timeout: 40_000,
  })
  await web.locator(SIDEBAR_MENU_SELECTOR).first().waitFor({ state: 'visible', timeout: 30_000 })
  checks.webLoggedIn = true
  checks.webFinalUrl = web.url()
  mark('web.login.success', { url: checks.webFinalUrl, mfa: checks.webMfaVerified })
  await web.waitForTimeout(1500)
  await shotWeb(web, '03-web-logged-in')
  checks.webDeviceId = await resolveDeviceId(web)
  mark('web.device', { deviceIdMasked: `${checks.webDeviceId.slice(0, 6)}…` })

  // ── 8. 收尾采集：Dialog 帧 / Electron 日志 / 深链日志 / Redis / DB ──────────────────────
  if (dialogDone !== null) {
    await Promise.race([dialogDone, sleep(9000)])
  }
  if (dialogProc !== null && dialogProc.exitCode === null) {
    try {
      dialogProc.kill()
    } catch {
      /* ignore */
    }
  }
  await sleep(300)
  const dialogMetaPath = path.join(DIALOG_RAW_DIR, 'meta.json')
  if (existsSync(dialogMetaPath)) {
    try {
      const meta = JSON.parse(readFileSync(dialogMetaPath, 'utf8').replace(/^\uFEFF/, '')) as {
        startedAt: number
        endedAt: number
        width: number
        height: number
        frames?: Array<{ at: number; file: string }>
      }
      checks.dialogFrames = meta.frames?.length ?? 0
      checks.dialogWidth = meta.width
      checks.dialogHeight = meta.height
      checks.dialogStartedAt = meta.frames?.[0]?.at ?? meta.startedAt
      checks.dialogEndedAt = meta.frames?.[meta.frames.length - 1]?.at ?? meta.endedAt
    } catch {
      /* ignore */
    }
  }
  mark('dialog.capture.done', {
    frames: checks.dialogFrames,
    w: checks.dialogWidth,
    h: checks.dialogHeight,
    out: dialogOut.replace(/\s+/g, ' ').slice(0, 160),
  })

  if (desktopCaptured !== null) {
    const entries = desktopCaptured.entries
    checks.desktopKeyRegisterCode =
      entries.find(
        (e) =>
          e.method === 'POST' &&
          e.url.includes('/auth/device/key') &&
          !e.url.includes('/rotate') &&
          !e.url.includes('/revoke'),
      )?.code ?? 0
    checks.desktopApproveCode =
      entries.find((e) => e.method === 'POST' && e.url.includes('/auth/device/intent/approve'))
        ?.code ?? 0
    desktopCaptured.stop()
  }
  checks.desktopDeepLinkLogSeen = electronLog.includes('[desktop/deeplink] accepted')
  checks.desktopSummaryVerified = electronLog.includes('[desktop/device-summary] verified')
  checks.desktopApproveLogged = electronLog.includes('reason=decided:approve')
  mark('desktop.evidence', {
    deepLinkLogSeen: checks.desktopDeepLinkLogSeen,
    summaryVerified: checks.desktopSummaryVerified,
    approveLogged: checks.desktopApproveLogged,
    registerCode: checks.desktopKeyRegisterCode,
    approveCode: checks.desktopApproveCode,
  })

  const deepLinkRaw = existsSync(deeplinkLog) ? readFileSync(deeplinkLog, 'utf8') : ''
  const deepLinks = deepLinkRaw
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^"|"$/g, ''))
    .filter((line) => line !== '')
  checks.deepLinkUrlCount = deepLinks.length
  const firstLink = deepLinks.find((link) => link.startsWith('walnut-admin://'))
  if (firstLink !== undefined) {
    const u = new URL(firstLink)
    checks.deepLinkHost = u.host
    checks.deepLinkHasIntentAndChallenge =
      u.searchParams.has('intent') && u.searchParams.has('challenge')
    checks.deepLinkContainsVerifier =
      verifier !== '' &&
      (firstLink.includes(verifier) ||
        u.searchParams.has('verifier') ||
        firstLink.includes('verifier='))
  }
  mark('deeplink.evidence', {
    count: checks.deepLinkUrlCount,
    host: checks.deepLinkHost,
    hasIntentAndChallenge: checks.deepLinkHasIntentAndChallenge,
    containsVerifier: checks.deepLinkContainsVerifier,
  })

  // 设备密钥 / 会话 / 意图状态（证据采集后再清理）
  const keyRows = await withPg(async (pg) =>
    pg
      .query<{ key_id: string; status: string; last_used_at: string | null }>(
        'SELECT key_id, status, last_used_at FROM auth_device_key WHERE device_id = $1 ORDER BY created_at DESC LIMIT 1',
        [desktopDeviceId],
      )
      .then((r) => r.rows),
  )
  checks.deviceKeyStatus = keyRows[0]?.status ?? ''
  checks.deviceKeyLastUsed = keyRows[0]?.last_used_at != null
  mark('db.deviceKey', { status: checks.deviceKeyStatus, lastUsed: checks.deviceKeyLastUsed })

  const rtRows = await withPg(async (pg) =>
    pg
      .query<{ client_type: string; device_id: string }>(
        'SELECT client_type, device_id FROM auth_refresh_token WHERE user_id = $1 AND revoked = false',
        [rootUserId],
      )
      .then((r) => r.rows),
  )
  checks.webNewSessionRtCount = rtRows.filter(
    (r) => r.client_type === 'admin-web' && r.device_id === checks.webDeviceId,
  ).length
  checks.desktopActiveRtCount = rtRows.filter(
    (r) => r.client_type === 'admin-desktop' && r.device_id === desktopDeviceId,
  ).length
  mark('db.rt', {
    webNew: checks.webNewSessionRtCount,
    desktop: checks.desktopActiveRtCount,
  })

  if (intentId !== '') {
    const idHash = createHash('sha256').update(intentId, 'utf8').digest('hex')
    let state = ''
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const keys = await withRedis(async (client) => {
        const found: string[] = []
        let cursor = '0'
        do {
          const res = await client.scan(cursor, { MATCH: '*AUTH:INTENT*', COUNT: 200 })
          cursor = res.cursor
          for (const k of res.keys) if (k.includes(idHash)) found.push(k)
        } while (cursor !== '0')
        return found
      })
      const stateKey = keys.find((k) => k.endsWith(':STATE'))
      if (stateKey !== undefined) {
        const raw = await withRedis((client) => client.get(stateKey))
        if (typeof raw === 'string') {
          try {
            state = String((JSON.parse(raw) as { state?: string }).state ?? '')
          } catch {
            state = ''
          }
        }
      }
      if (state === 'CONSUMED') break
      await sleep(250)
    }
    checks.intentState = state
    mark('db.intent.state', { state })
  }

  const eventsRaw = readFileSync(path.join(OUT, 'events.json'), 'utf8')
  checks.verifierNotInLogs =
    verifier !== '' &&
    !electronLog.includes(verifier) &&
    !deepLinkRaw.includes(verifier) &&
    !dialogOut.includes(verifier) &&
    !eventsRaw.includes(verifier)
  mark('security.verifier', {
    notInLogs: checks.verifierNotInLogs,
    notInDeepLink: !checks.deepLinkContainsVerifier,
  })

  await stopDesktopCapture()
  buildDesktopVideo()
  writeFileSync(
    path.join(OUT, 'capture.json'),
    `${JSON.stringify(
      {
        flowStartWall,
        webContextWall,
        webLeftStart: (flowStartWall - webContextWall) / 1000,
        desktopVideoStartAt: checks.desktopVideoStartAt,
        desktopVideoEndAt: checks.desktopVideoEndAt,
        desktopRightStart: (checks.desktopVideoStartAt - flowStartWall) / 1000,
        dialog: {
          dir: 'dialog-raw',
          meta: 'dialog-raw/meta.json',
          startedAt: checks.dialogStartedAt,
          endedAt: checks.dialogEndedAt,
          frames: checks.dialogFrames,
          width: checks.dialogWidth,
          height: checks.dialogHeight,
        },
        desktopVideo: 'desktop-raw/desktop-renderer.mp4',
        desktopVideoBytes: checks.desktopVideoBytes,
      },
      null,
      2,
    )}\n`,
  )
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
  desktopApp: ElectronApplication | null
  dialogProc: ChildProcess | null
}
function cleanupHandles(): CleanupHandles {
  return { browser, context, page, desktopApp, dialogProc }
}

try {
  const handles = cleanupHandles()
  if (handles.dialogProc !== null && handles.dialogProc.exitCode === null) {
    handles.dialogProc.kill()
  }
  await stopDesktopCapture()
  if (!desktopVideoBuilt) buildDesktopVideo()
  if (handles.page) {
    const video = handles.page.video()
    if (handles.context) await handles.context.close().catch(() => undefined)
    if (video) {
      const rawPath = await video.path().catch(() => '')
      const targetVideo = path.join(WEB_RAW_DIR, 'web-1440x900.webm')
      if (rawPath && existsSync(rawPath) && rawPath !== targetVideo) {
        copyFileSync(rawPath, targetVideo)
        rmSync(rawPath, { force: true })
      }
      checks.webRawBytes = existsSync(targetVideo) ? statSync(targetVideo).size : 0
    }
    mark('web.record.stop', { bytes: checks.webRawBytes })
  }
  if (handles.browser) await handles.browser.close().catch(() => undefined)
  if (handles.desktopApp) await handles.desktopApp.close().catch(() => undefined)
  await sleep(500)

  // restore protocol registration
  try {
    if (originalProtocolCommand !== '') {
      const r = reg([
        'add',
        'HKCU\\Software\\Classes\\walnut-admin\\shell\\open\\command',
        '/ve',
        '/d',
        originalProtocolCommand,
        '/f',
      ])
      mark('protocol.restored', { status: r.status })
    }
  } catch (e) {
    mark('protocol.restore.failed', { error: String(e).slice(0, 160) })
  }

  // restore app.auth.deviceLogin via root on admin-desktop（Web claim 已替换 root 的 admin-web 会话）
  try {
    const restoreRoot = await rootClient({ clientType: 'admin-desktop' })
    const eff = await restoreRoot.root<{
      items: Array<{ key: string; value: unknown; version: number }>
    }>('GET', '/system/policy-center/effective?key=app.auth.deviceLogin')
    const item = eff.items[0]
    if (item && Number(item.value ?? 0) !== deviceLoginPrevious) {
      await restoreRoot.rootWithStepUp('PATCH', '/system/policy-center/app-settings', {
        key: 'app.auth.deviceLogin',
        value: deviceLoginPrevious,
        expectedVersion: item.version,
        reason: 'S16 recording restore deviceLogin baseline',
      })
    }
    const after = await restoreRoot.root<{ items: Array<{ value: unknown }> }>(
      'GET',
      '/system/policy-center/effective?key=app.auth.deviceLogin',
    )
    checks.deviceLoginRestored = Number(after.items[0]?.value ?? -1) === deviceLoginPrevious
    mark('setting.deviceLogin.restored', {
      value: after.items[0]?.value,
      matched: checks.deviceLoginRestored,
    })
  } catch (error) {
    mark('setting.deviceLogin.restore.failed', {
      error: error instanceof Error ? error.message.slice(0, 180) : String(error),
    })
  }

  // cleanup devices (evidence already captured)
  try {
    if (checks.webDeviceId !== '') {
      await cleanupDevice(checks.webDeviceId)
      mark('cleanup.web.device', { masked: `${checks.webDeviceId.slice(0, 6)}…` })
    }
    if (desktopDeviceId !== '') {
      await cleanupDevice(desktopDeviceId)
      mark('cleanup.desktop.device', { masked: `${desktopDeviceId.slice(0, 6)}…` })
    }
  } catch (error) {
    mark('cleanup.device.failed', {
      error: error instanceof Error ? error.message.slice(0, 180) : String(error),
    })
  }
  rmSync(ELECTRON_USER_DATA, { recursive: true, force: true })
  await flushTrackedDevices()
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        ok: !hadFailure,
        scenario: 'S16-web-desktop-login',
        startedAt: new Date(scriptStart).toISOString(),
        finishedAt: new Date().toISOString(),
        account: { userName: checks.desktopUser, role: 'root' },
        desktop: {
          electron: checks.desktopElectron,
          origin: checks.desktopOrigin,
          deviceIdMasked: checks.desktopDeviceId ? `${checks.desktopDeviceId.slice(0, 10)}…` : '',
          userData: 'electron-userdata（录后删除）',
          capture: 'Electron renderer CDP Page.startScreencast + PrintWindow 原生确认框窗口捕获',
        },
        web: {
          origin: WEB_ORIGIN,
          viewport: '1440x900',
          runtime: '外部 headed Chromium（Playwright Chromium 1260 / Chrome for Testing）',
          raw: 'web-raw/web-1440x900.webm',
          bytes: checks.webRawBytes,
        },
        osDeepLink: {
          protocol: 'walnut-admin://auth/device?intent=…&challenge=…',
          launch:
            'wrap cmd 记录公开 URL 后 start electron.exe <appPath> --user-data-dir=<isolated> <url>',
          chromePrompt:
            'Google Chrome for Testing 外部协议提示由 UIA 在自动化 Chromium 窗口内点击「打开」',
          log: 'logs/deeplink-launch.log',
          containsVerifier: checks.deepLinkContainsVerifier,
        },
        capture: 'capture.json',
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
