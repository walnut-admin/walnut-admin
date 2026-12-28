/**
 * Round19 · S10 跨端录制：Desktop 端策略收窄 miniapp allowedLoginChannels → 密码入口消失/恢复。
 * 左 Desktop（Electron 真实应用渲染，CDP 帧采集，不抓系统桌面）developer A：去「口令登录」/恢复继承。
 * 右 Miniapp（微信开发者工具模拟器，非真微信）：automator 同一次运行逐帧截图（约 1fps）重采样 15fps。
 * 前置：development 模式后端 :3001（WeChat DevTools UA 豁免，见 start-e2e-backend-dev-s10.ts）、
 * Desktop / admin dist-staging / miniapp dist(:3001) 已构建；政策基线继承。
 * 安全边界：口令 / TOTP / token 不写入日志；失败时 cleanup 经 root 真实 API + TOTP 恢复继承。
 * LINK: verification-artifacts/round19/recording/SCENARIO-LIST.md（S10）
 */
import type { CDPSession, ElectronApplication, Page } from '@playwright/test'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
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
import { fileURLToPath, pathToFileURL } from 'node:url'
import { _electron as electron, expect } from '@playwright/test'
import { flushTrackedDevices } from '../../lib/device-fixtures.ts'
import { withPg } from '../../lib/pg.ts'
import { rootClient } from '../../lib/protocol/root-client.ts'
import {
  captureEnvelopes,
  completeSensitiveVerifyWithTotp,
  loginViaUI,
  navigateInApp,
  waitForEnvelope,
} from '../../lib/ui.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s10-miniapp-channel')
const DESKTOP_RAW_DIR = path.join(OUT, 'desktop-raw')
const DESKTOP_FIXED_DIR = path.join(DESKTOP_RAW_DIR, 'fixed')
const MINIAPP_RAW_DIR = path.join(OUT, 'miniapp-raw')
const MINI_SHOTS_DIR = path.join(MINIAPP_RAW_DIR, 'shots')
const MINI_FIXED_DIR = path.join(MINIAPP_RAW_DIR, 'fixed')
const SHOTS_DIR = path.join(OUT, 'screenshots')
const LOG_DIR = path.join(OUT, 'logs')
const ELECTRON_USER_DATA = path.join(OUT, 'electron-userdata')
const ACCOUNTS_PATH = path.join(REPO, 'verification-artifacts/round19/recording/accounts.json')
const MINIAPP_PROJECT = path.join(REPO, 'apps/miniapp')
const POLICY_PATH = '/system/auth/policy/miniapp'
const POLICY_ROUTE = '/system/auth-policy'
const CAPABILITIES_URL = 'http://127.0.0.1:3001/w/v1/auth/capabilities'
const DEVTOOLS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) wechatdevtools/1.06.2602270 Chrome/107.0.5304.142 Safari/537.36'
const FFMPEG = path.join(
  REPO,
  'verification-artifacts/2026-12-19-round5/video/tools/package/ffmpeg.exe',
)
const DEVTOOLS_CLI = [
  process.env.MINIAPP_DEVTOOLS_CLI,
  'C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat',
  'C:/Program Files/Tencent/微信web开发者工具/cli.bat',
].find((candidate): candidate is string => typeof candidate === 'string' && candidate !== '')
const MINI_VIDEO_FPS = 15
const DESKTOP_VIDEO_FPS = 15

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const normalize = (text: string | null | undefined): string =>
  (text ?? '').replace(/\s+/g, ' ').trim()

for (const dir of [OUT, DESKTOP_RAW_DIR, MINIAPP_RAW_DIR, MINI_SHOTS_DIR, SHOTS_DIR, LOG_DIR]) {
  mkdirSync(dir, { recursive: true })
}
rmSync(SHOTS_DIR, { recursive: true, force: true })
mkdirSync(SHOTS_DIR, { recursive: true })
rmSync(ELECTRON_USER_DATA, { recursive: true, force: true })
rmSync(MINI_FIXED_DIR, { recursive: true, force: true })
rmSync(DESKTOP_FIXED_DIR, { recursive: true, force: true })
rmSync(MINI_SHOTS_DIR, { recursive: true, force: true })
mkdirSync(MINI_SHOTS_DIR, { recursive: true })
mkdirSync(ELECTRON_USER_DATA, { recursive: true })
for (const name of readdirSync(DESKTOP_RAW_DIR)) {
  if (name.endsWith('.mp4') || name === 'capture.json') {
    rmSync(path.join(DESKTOP_RAW_DIR, name), { force: true })
  }
}
for (const name of readdirSync(MINIAPP_RAW_DIR)) {
  if (name.endsWith('.mp4') || name === 'capture.json') {
    rmSync(path.join(MINIAPP_RAW_DIR, name), { force: true })
  }
}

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

const accounts = JSON.parse(readFileSync(ACCOUNTS_PATH, 'utf8')) as {
  s09: { userName: string; password: string; userId: string; totpSecret?: string }
}
const a = accounts.s09

interface MiniPage {
  data: () => Promise<Record<string, unknown>>
}
interface MiniProgram {
  evaluate: <T>(fn: (...args: never[]) => T, ...args: unknown[]) => Promise<T>
  currentPage: () => Promise<MiniPage>
  callWxMethod: (name: string, ...args: unknown[]) => Promise<unknown>
  reLaunch: (url: string) => Promise<void>
  screenshot: (options: { path: string }) => Promise<void>
  close: () => Promise<void>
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
interface MiniShot {
  at: number
  file: string
  bytes: number
}
interface MiniSnapshot {
  data: Record<string, unknown>
  route: string
}

interface PolicyResponse {
  code?: number
  msg?: string
  data?: {
    clientType?: string
    allowedLoginChannels?: string[]
    version?: number
    sources?: Record<string, string>
  }
}
interface PolicyDbRow {
  allowed_login_channels: string[] | null
  version: number
  require_mfa: boolean | null
  status: boolean
}
interface DesktopHandles {
  app: ElectronApplication
  page: Page
  origin: string
  captured: ReturnType<typeof captureEnvelopes>
  responses: PolicyResponse[]
  windowBounds: { x: number; y: number; width: number; height: number } | null
}
interface S10Checks {
  baselineDbVersion: number
  baselineDbAllowedChannels: string[] | null
  baselineOpaqueEnabled: boolean
  baselineMiniShowPasswordMode: boolean
  baselineMiniLoginMode: string
  desktopElectron: string
  desktopUser: string
  desktopRole: string
  desktopLoggedIn: boolean
  desktopPolicyPage: boolean
  desktopWindowBounds: { x: number; y: number; width: number; height: number } | null
  desktopActiveRtAfterDisable: number
  desktopSessionRefreshCode: number
  desktopSessionNormal: boolean
  disableFirstCode: number
  disableSaveCode: number
  disabledVersion: number
  disabledAllowedChannels: string[]
  disabledSource: string
  disabledDbVersion: number
  disabledDbAllowedChannels: string[] | null
  disabledOpaqueEnabled: boolean
  miniShowPasswordModeAfterDisable: boolean
  miniLoginModeAfterDisable: string
  restoreFirstCode: number
  restoreSaveCode: number
  restoredVersion: number
  restoredAllowedChannels: string[]
  restoredSource: string
  restoredDbVersion: number
  restoredDbAllowedChannels: string[] | null
  restoredOpaqueEnabled: boolean
  miniShowPasswordModeAfterRestore: boolean
  miniLoginModeAfterRestore: string
  desktopActiveRtAfterRestore: number
  policyRestored: boolean
  cleanupRestoreCode: number
  miniappLoggedOut: boolean
  miniappShotWidth: number
  miniappShotHeight: number
  miniappShotCount: number
  miniappCaptureFps: number
}
const checks: S10Checks = {
  baselineDbVersion: 0,
  baselineDbAllowedChannels: null,
  baselineOpaqueEnabled: false,
  baselineMiniShowPasswordMode: false,
  baselineMiniLoginMode: '',
  desktopElectron: '',
  desktopUser: '',
  desktopRole: '',
  desktopLoggedIn: false,
  desktopPolicyPage: false,
  desktopWindowBounds: null,
  desktopActiveRtAfterDisable: 0,
  desktopSessionRefreshCode: 0,
  desktopSessionNormal: false,
  disableFirstCode: 0,
  disableSaveCode: 0,
  disabledVersion: 0,
  disabledAllowedChannels: [],
  disabledSource: '',
  disabledDbVersion: -1,
  disabledDbAllowedChannels: null,
  disabledOpaqueEnabled: false,
  miniShowPasswordModeAfterDisable: false,
  miniLoginModeAfterDisable: '',
  restoreFirstCode: 0,
  restoreSaveCode: 0,
  restoredVersion: 0,
  restoredAllowedChannels: [],
  restoredSource: '',
  restoredDbVersion: -1,
  restoredDbAllowedChannels: null,
  restoredOpaqueEnabled: false,
  miniShowPasswordModeAfterRestore: false,
  miniLoginModeAfterRestore: '',
  desktopActiveRtAfterRestore: 0,
  policyRestored: false,
  cleanupRestoreCode: 0,
  miniappLoggedOut: false,
  miniappShotWidth: 0,
  miniappShotHeight: 0,
  miniappShotCount: 0,
  miniappCaptureFps: 0,
}

let desktop: DesktopHandles | null = null
let miniProgram: MiniProgram | null = null
let desktopCdp: CDPSession | null = null
const root: Awaited<ReturnType<typeof rootClient>> | null = null
let miniCaptureLoop: Promise<void> | null = null
const miniCapture = { stopping: false }
const miniShots: MiniShot[] = []
interface DesktopFrame {
  at: number
  data: string
}
const desktopFrames: DesktopFrame[] = []
let hadFailure = false
let flowStartWall = 0
let desktopVideoStartWall = 0
let desktopVideoEndWall = 0
let desktopVideoBuilt = false
let miniappVideoStartWall = 0
let miniappVideoEndWall = 0
let miniappVideoBuilt = false

let miniQueue: Promise<void> = Promise.resolve()
function withMini<T>(task: () => Promise<T>): Promise<T> {
  const run = miniQueue.then(task, task)
  miniQueue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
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

function maximizeMiniappWindow(): Record<string, unknown> {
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
    return JSON.parse(line) as Record<string, unknown>
  } catch {
    return { ok: false, reason: 'focus-parse-failed', stdout: stdout.slice(0, 200) }
  }
}

function readPngSize(file: string): { width: number; height: number } {
  const buffer = readFileSync(file)
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

async function readPolicyDb(): Promise<PolicyDbRow | null> {
  return withPg(async (pg) => {
    const result = await pg.query<PolicyDbRow>(
      'SELECT allowed_login_channels, version, require_mfa, status FROM auth_client_policy WHERE client_type=$1',
      ['miniapp'],
    )
    return result.rows[0] ?? null
  })
}
async function readRoles(userId: string): Promise<string[]> {
  return withPg(async (pg) => {
    const result = await pg.query<{ role_name: string }>(
      'SELECT r.role_name FROM sys_user_role ur JOIN sys_role r ON r.id = ur.role_id WHERE ur.user_id = $1 ORDER BY r.role_name',
      [userId],
    )
    return result.rows.map((row) => row.role_name)
  })
}
async function countActiveRt(userId: string, clientType: string): Promise<number> {
  return withPg(async (pg) => {
    const result = await pg.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM auth_refresh_token WHERE user_id = $1 AND client_type = $2 AND revoked = false',
      [userId, clientType],
    )
    return result.rows[0]?.n ?? 0
  })
}
async function directCapabilities(): Promise<{
  http: number
  code: number
  clientType: string
  opaqueClient: boolean
  opaqueEnabled: boolean
}> {
  const response = await fetch(CAPABILITIES_URL, {
    headers: { 'x-client-type': 'miniapp', 'user-agent': DEVTOOLS_UA },
  })
  const body = (await response.json()) as {
    code?: number
    data?: {
      carrier?: { clientType?: string; opaqueClient?: boolean }
      channels?: { opaque?: { enabled?: boolean } }
    }
  }
  return {
    http: response.status,
    code: body.code ?? 0,
    clientType: body.data?.carrier?.clientType ?? '',
    opaqueClient: body.data?.carrier?.opaqueClient === true,
    opaqueEnabled: body.data?.channels?.opaque?.enabled === true,
  }
}

async function readMiniSnapshot(): Promise<MiniSnapshot> {
  if (miniProgram === null) throw new Error('miniapp not ready')
  return withMini(async () => {
    const page = await miniProgram!.currentPage()
    const data = (await page.data()) ?? {}
    const route = await miniProgram!.evaluate(() => {
      const pages = getCurrentPages()
      return pages.length > 0 ? ((pages[pages.length - 1]?.route as string | undefined) ?? '') : ''
    })
    return { data, route: String(route).replace(/^\/+|\/+$/g, '') }
  })
}
async function waitMiniData(
  predicate: (data: Record<string, unknown>) => boolean,
  label: string,
  timeoutMs = 45_000,
): Promise<MiniSnapshot> {
  const started = Date.now()
  let last: MiniSnapshot = { data: {}, route: '' }
  while (Date.now() - started < timeoutMs) {
    try {
      last = await readMiniSnapshot()
      if (predicate(last.data)) return last
    } catch {
      /* page transition */
    }
    await sleep(300)
  }
  throw new Error(
    `miniapp timeout (${label}): ${JSON.stringify({
      route: last.route,
      capabilitiesState: last.data.capabilitiesState,
      showPasswordMode: last.data.showPasswordMode,
      loginMode: last.data.loginMode,
    })}`,
  )
}

async function screenshotMini(name: string): Promise<number> {
  const local = path.join(SHOTS_DIR, `${name}.png`)
  await withMini(() => miniProgram!.screenshot({ path: local }))
  const size = statSync(local).size
  mark('miniapp.screenshot', { name, bytes: size })
  return size
}

async function startMiniShots(): Promise<void> {
  miniCapture.stopping = false
  miniCaptureLoop = (async () => {
    while (!miniCapture.stopping) {
      if (miniProgram === null) break
      const file = path.join(MINI_SHOTS_DIR, `m-${String(miniShots.length).padStart(5, '0')}.png`)
      const started = Date.now()
      const program = miniProgram
      try {
        await withMini(() => program.screenshot({ path: file }))
        const ended = Date.now()
        miniShots.push({ at: Math.round((started + ended) / 2), file, bytes: statSync(file).size })
      } catch (error) {
        mark('miniapp.shot.failed', {
          error: error instanceof Error ? error.message : String(error),
        })
        await sleep(120)
      }
      await sleep(30)
    }
  })()
  const waitStart = Date.now()
  while (miniShots.length === 0 && Date.now() - waitStart < 15_000) await sleep(100)
  if (miniShots.length === 0) throw new Error('miniapp screenshot loop produced no frames')
  mark('miniapp.capture.start', { firstShotAt: miniShots[0]?.at ?? null })
}
async function stopMiniShots(): Promise<void> {
  miniCapture.stopping = true
  if (miniCaptureLoop !== null) {
    await miniCaptureLoop
    miniCaptureLoop = null
  }
}

function buildMiniappVideo(): void {
  if (miniappVideoBuilt || miniShots.length === 0) return
  const first = miniShots[0]
  const last = miniShots[miniShots.length - 1]
  if (first === undefined || last === undefined) return
  miniappVideoStartWall = first.at
  miniappVideoEndWall = last.at + 300
  const durationMs = Math.max(300, miniappVideoEndWall - miniappVideoStartWall)
  const slots = Math.max(1, Math.round((durationMs / 1000) * MINI_VIDEO_FPS))
  rmSync(MINI_FIXED_DIR, { recursive: true, force: true })
  mkdirSync(MINI_FIXED_DIR, { recursive: true })
  let cursor = 0
  for (let i = 0; i < slots; i++) {
    const t = miniappVideoStartWall + (i * 1000) / MINI_VIDEO_FPS
    for (;;) {
      const next = miniShots[cursor + 1]
      if (next === undefined || next.at > t) break
      cursor += 1
    }
    const shot = miniShots[cursor]
    if (shot === undefined) break
    copyFileSync(shot.file, path.join(MINI_FIXED_DIR, `f${String(i).padStart(5, '0')}.png`))
  }
  const out = path.join(MINIAPP_RAW_DIR, 'miniapp-screen.mp4')
  const result = spawnSync(
    FFMPEG,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-framerate',
      String(MINI_VIDEO_FPS),
      '-i',
      path.join(MINI_FIXED_DIR, 'f%05d.png'),
      '-vf',
      'scale=356:770:flags=lanczos,format=yuv420p',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(MINI_VIDEO_FPS),
      '-movflags',
      '+faststart',
      out,
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 120_000 },
  )
  if (result.status !== 0) {
    throw new Error(`miniapp video encode failed: ${String(result.stderr ?? '').slice(0, 300)}`)
  }
  rmSync(MINI_FIXED_DIR, { recursive: true, force: true })
  miniappVideoBuilt = true
  checks.miniappShotCount = miniShots.length
  checks.miniappCaptureFps = Number(
    (miniShots.length / Math.max(0.001, durationMs / 1000)).toFixed(2),
  )
  const capture = {
    fps: MINI_VIDEO_FPS,
    videoStartAt: miniappVideoStartWall,
    videoEndAt: miniappVideoEndWall,
    shotCount: miniShots.length,
    averageFps: checks.miniappCaptureFps,
    shots: miniShots.map((shot) => ({
      at: shot.at,
      file: path.relative(REPO, shot.file).replaceAll('\\', '/'),
      bytes: shot.bytes,
    })),
  }
  writeFileSync(path.join(MINIAPP_RAW_DIR, 'capture.json'), `${JSON.stringify(capture, null, 2)}\n`)
  mark('miniapp.video.built', {
    shots: checks.miniappShotCount,
    averageFps: checks.miniappCaptureFps,
    bytes: statSync(out).size,
    startAt: miniappVideoStartWall,
    endAt: miniappVideoEndWall,
  })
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
    source: 'Electron renderer CDP Page.startScreencast (JPEG 1264x735, 50ms throttle → 15fps)',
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

async function scrollPolicyTable(position: 'start' | 'channels'): Promise<void> {
  if (desktop === null) return
  const info = await desktop.page.evaluate((target) => {
    const rootElement = document.querySelector('#AuthPolicy-content')
    if (!rootElement) return null
    const containers = [...rootElement.querySelectorAll('.w-scrollbar-container')]
    for (const element of containers) {
      if (element.scrollWidth <= element.clientWidth + 100) continue
      element.scrollLeft =
        target === 'channels' ? Math.min(element.scrollWidth - element.clientWidth, 1100) : 0
      return {
        position: target,
        scrollLeft: element.scrollLeft,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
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
      win.moveTop()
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
  checks.desktopUser = a.userName
  mark('desktop.login.done', { url: page.url(), user: a.userName })
  await page.waitForTimeout(600)
  const captured = captureEnvelopes(page, { origin })
  const responses: PolicyResponse[] = []
  page.on('response', (response) => {
    if (!response.url().includes(POLICY_PATH) || response.request().method() !== 'PATCH') return
    void response
      .json()
      .then((body: PolicyResponse) => {
        responses.push(body)
        mark('desktop.policy.response', {
          code: body.code ?? 0,
          version: body.data?.version ?? null,
          allowedLoginChannels: body.data?.allowedLoginChannels ?? null,
          source: body.data?.sources?.allowedLoginChannels ?? null,
        })
      })
      .catch(() => undefined)
  })
  desktop = {
    app,
    page,
    origin,
    captured,
    responses,
    windowBounds: desktopElectron.bounds,
  }
  await page.waitForTimeout(700)
  await navigateInApp(page, POLICY_ROUTE)
  await page.locator('#AuthPolicy-content').waitFor({ state: 'visible', timeout: 30_000 })
  const starNotice = page.locator('.n-notification').filter({ hasText: '喜欢这个项目' })
  if ((await starNotice.count()) > 0) {
    await starNotice
      .locator('.n-base-close')
      .first()
      .click()
      .catch(() => undefined)
  }
  await page.waitForTimeout(1800)
  await expect(page.locator('tbody tr').filter({ hasText: 'miniapp' }).first()).toBeVisible({
    timeout: 15_000,
  })
  await scrollPolicyTable('channels')
  checks.desktopPolicyPage = true
  await page.screenshot({ path: path.join(SHOTS_DIR, '01-desktop-auth-policy-baseline.png') })
  mark('desktop.policy.baseline', {
    electron: checks.desktopElectron,
    bounds: checks.desktopWindowBounds,
  })
}

async function editMiniappChannels(
  disable: boolean,
  reason: string,
): Promise<{ firstCode: number; response: PolicyResponse }> {
  if (desktop === null) throw new Error('desktop not ready')
  const { page, captured, responses } = desktop
  const row = page.locator('tbody tr').filter({ hasText: 'miniapp' }).first()
  await row.locator('button').filter({ hasText: '编辑' }).first().click()
  const drawer = page.locator('.w-drawer')
  await expect(drawer).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(600)
  const card = drawer.locator('div.border').filter({ hasText: '允许的登录通道' }).first()
  await card.scrollIntoViewIfNeeded()
  await page.waitForTimeout(500)
  const sw = card.locator('.w-switch').first()
  const before = await sw.getAttribute('aria-checked')
  const boxes = card.locator('.w-checkbox')
  const states = async (): Promise<string[]> =>
    Promise.all(
      Array.from({ length: await boxes.count() }, async (_, i) => {
        const box = boxes.nth(i)
        const cls = (await box.getAttribute('class')) ?? ''
        return `${normalize(await box.textContent())}:${cls.includes('w-checkbox--checked') ? 'on' : 'off'}`
      }),
    )
  if (disable) {
    if (before !== 'true') {
      await sw.click()
      await page.waitForTimeout(400)
    }
    const opaque = boxes.filter({ hasText: '口令登录' }).first()
    const cls = (await opaque.getAttribute('class')) ?? ''
    if (cls.includes('w-checkbox--checked')) {
      await opaque.click()
      await page.waitForTimeout(400)
    }
  } else if (before === 'true') {
    await sw.click()
    await page.waitForTimeout(400)
  }
  const afterOverride = await sw.getAttribute('aria-checked')
  const afterStates = await states()
  mark('desktop.policy.edit', {
    disable,
    overrideBefore: before,
    overrideAfter: afterOverride,
    states: afterStates,
    reasonLength: reason.length,
  })
  if (disable) {
    if (afterOverride !== 'true') throw new Error('收窄通道：允许的登录通道 override 未开启')
    const opaqueState = afterStates.find((item) => item.startsWith('口令登录:'))
    if (opaqueState !== '口令登录:off')
      throw new Error(`收窄通道：口令登录未取消勾选（${opaqueState ?? 'missing'}）`)
  } else if (afterOverride !== 'false') {
    throw new Error('恢复通道：override 未恢复继承')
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
  mark('desktop.policy.first-response', { disable, code: firstEnvelope.code })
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
    mark('desktop.policy.totp.done', { disable })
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
  if (finalResponse === undefined) throw new Error('未采集到认证策略 PATCH 20000 响应体')
  await expect
    .poll(async () => normalize(await row.textContent()), { timeout: 15_000 })
    .toContain(disable ? 'OTP 验证码 / 微信登录 / 扫码登录' : '口令登录')
  if (disable) {
    await expect
      .poll(async () => normalize(await row.textContent()), { timeout: 15_000 })
      .not.toContain('口令登录')
  }
  await scrollPolicyTable('channels')
  await page.waitForTimeout(800)
  return { firstCode: firstEnvelope.code ?? 0, response: finalResponse }
}

async function refreshPolicyList(): Promise<number> {
  if (desktop === null) throw new Error('desktop not ready')
  const { page, captured } = desktop
  const fromIndex = captured.entries.length
  await page.locator('button').filter({ hasText: '刷新' }).first().click()
  const hit = await waitForEnvelope(
    captured.entries,
    (entry) =>
      entry.url.includes('/system/auth/policy') && entry.method === 'GET' && entry.code === 20000,
    15_000,
    fromIndex,
  )
  return hit.code ?? 0
}

function cleanupHandles(): {
  desktop: DesktopHandles | null
  miniProgram: MiniProgram | null
  root: Awaited<ReturnType<typeof rootClient>> | null
} {
  return { desktop, miniProgram, root }
}

async function main(): Promise<void> {
  if (DEVTOOLS_CLI === undefined) throw new Error('未找到微信开发者工具 CLI')
  const baseDb = await readPolicyDb()
  const baseCaps = await directCapabilities()
  const baseCapsOk =
    baseCaps.http === 200 &&
    baseCaps.code === 20000 &&
    baseCaps.clientType === 'miniapp' &&
    baseCaps.opaqueClient &&
    baseCaps.opaqueEnabled
  mark('policy.baseline.db', {
    version: baseDb?.version ?? -1,
    allowedLoginChannels: baseDb?.allowed_login_channels ?? null,
    capabilities: baseCaps,
  })
  if (baseDb === null || baseDb.allowed_login_channels !== null || !baseCapsOk) {
    throw new Error(
      `前置失败：miniapp 策略应为继承且 opaque 可用（db=${JSON.stringify(baseDb)} caps=${JSON.stringify(baseCaps)}）`,
    )
  }
  checks.baselineDbVersion = baseDb.version
  checks.baselineDbAllowedChannels = baseDb.allowed_login_channels
  checks.baselineOpaqueEnabled = baseCaps.opaqueEnabled
  const roles = await readRoles(a.userId)
  checks.desktopRole = roles.join(',')
  mark('desktop.roles', { roles })
  if (!roles.includes('developer')) {
    throw new Error(`前置失败：Desktop 账号 A 不是 developer（roles=${roles.join(',')}）`)
  }

  // ── 1. Desktop：Electron 真窗口 → developer A 登录 → 认证策略页（先于 DevTools 启动，避免后台节流）──
  await prepareDesktop()
  if (desktop === null) throw new Error('desktop missing')
  const { page } = desktop

  // ── 2. Miniapp：开发者工具模拟器（非真微信）→ 清存储 → 未登录登录页 → 最大化 → 开始逐帧截图 ──
  const requireFromMiniapp = createRequire(path.join(MINIAPP_PROJECT, 'package.json'))
  const automatorPkg = requireFromMiniapp.resolve('@weapp-vite/miniprogram-automator/package.json')
  const { Automator } = (await import(
    pathToFileURL(path.join(path.dirname(automatorPkg), 'dist/index.mjs')).href
  )) as { Automator: AutomatorCtor }
  mark('miniapp.launch.start')
  const launchStarted = Date.now()
  const program = await new Automator().launch({
    cliPath: DEVTOOLS_CLI,
    projectPath: MINIAPP_PROJECT,
    timeout: 180_000,
  })
  miniProgram = program
  mark('miniapp.launched', { ms: Date.now() - launchStarted })
  await withMini(() => program.callWxMethod('clearStorageSync'))
  await withMini(() => program.reLaunch('/pages/login/index'))
  await sleep(600)
  const baseLogin = await waitMiniData(
    (data) => data.capabilitiesState === 'ready' && data.showPasswordMode === true,
    'miniapp baseline login',
  )
  const token = await withMini(() => program.callWxMethod('getStorageSync', 'WALNUT_ACCESS_TOKEN'))
  checks.miniappLoggedOut = !token
  checks.baselineMiniShowPasswordMode = baseLogin.data.showPasswordMode === true
  checks.baselineMiniLoginMode = String(baseLogin.data.loginMode ?? '')
  mark('miniapp.login.baseline', {
    route: baseLogin.route,
    capabilitiesState: baseLogin.data.capabilitiesState,
    showPasswordMode: baseLogin.data.showPasswordMode,
    loginMode: baseLogin.data.loginMode,
    loggedOut: checks.miniappLoggedOut,
  })
  const focus = maximizeMiniappWindow()
  mark('miniapp.window.maximized', focus)
  if (focus.ok !== true) throw new Error(`无法最大化 DevTools 窗口：${JSON.stringify(focus)}`)
  await sleep(800)
  await screenshotMini('01-miniapp-login-password-visible')
  const baseShot = path.join(SHOTS_DIR, '01-miniapp-login-password-visible.png')
  const shotSize = readPngSize(baseShot)
  checks.miniappShotWidth = shotSize.width
  checks.miniappShotHeight = shotSize.height
  if (shotSize.width < 300 || shotSize.height < 600) {
    throw new Error(`Miniapp 截图尺寸异常（${shotSize.width}×${shotSize.height}）`)
  }
  await startMiniShots()
  await sleep(800)

  // ── 3. 开始 Desktop 渲染进程 CDP 帧采集（只采应用画面，不抓系统桌面）────────────────
  await desktop.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.setAlwaysOnTop(true)
    win?.show()
    win?.focus()
    win?.moveTop()
  })
  await sleep(300)
  await startDesktopCapture()
  await sleep(1200)
  flowStartWall = Date.now()
  mark('flow.start')

  // ── 4. Desktop 收窄 miniapp allowedLoginChannels（去掉「口令登录」，TOTP step-up）────────
  const disable = await editMiniappChannels(
    true,
    'S10 多端录制：miniapp 允许登录通道收窄（去掉口令登录）',
  )
  checks.disableFirstCode = disable.firstCode
  checks.disableSaveCode = disable.response.code ?? 0
  checks.disabledVersion = disable.response.data?.version ?? 0
  checks.disabledAllowedChannels = disable.response.data?.allowedLoginChannels ?? []
  checks.disabledSource = disable.response.data?.sources?.allowedLoginChannels ?? ''
  const dbDisabled = await readPolicyDb()
  checks.disabledDbVersion = dbDisabled?.version ?? -1
  checks.disabledDbAllowedChannels = dbDisabled?.allowed_login_channels ?? null
  const capsDisabled = await directCapabilities()
  checks.disabledOpaqueEnabled = capsDisabled.opaqueEnabled
  mark('desktop.policy.disabled', {
    version: checks.disabledVersion,
    channels: checks.disabledAllowedChannels,
    source: checks.disabledSource,
    dbVersion: checks.disabledDbVersion,
    dbChannels: checks.disabledDbAllowedChannels,
    capabilities: capsDisabled,
  })
  await page.screenshot({ path: path.join(SHOTS_DIR, '02-desktop-channels-disabled.png') })
  const refreshCode = await refreshPolicyList()
  checks.desktopSessionRefreshCode = refreshCode
  checks.desktopSessionNormal =
    refreshCode === 20000 &&
    page.url().includes(POLICY_ROUTE) &&
    (await page.locator('#AuthPolicy-content').isVisible())
  checks.desktopActiveRtAfterDisable = await countActiveRt(a.userId, 'admin-desktop')
  mark('desktop.session.normal', {
    refreshCode,
    normal: checks.desktopSessionNormal,
    activeRtAdminDesktop: checks.desktopActiveRtAfterDisable,
  })
  if (
    checks.disableFirstCode !== 40119 ||
    checks.disableSaveCode !== 20000 ||
    checks.disabledSource !== 'row' ||
    checks.disabledDbAllowedChannels === null ||
    checks.disabledDbAllowedChannels.includes('opaque') ||
    checks.disabledOpaqueEnabled ||
    !checks.desktopSessionNormal
  ) {
    throw new Error('收窄 miniapp 通道后的断言未通过（见 checks/events）')
  }
  await sleep(900)

  // ── 5. Miniapp：重进登录页 → capabilities opaque=false → 密码 tab 消失（OTP 保留）──────
  await withMini(() => miniProgram!.reLaunch('/pages/login/index'))
  await sleep(500)
  const hidden = await waitMiniData(
    (data) => data.capabilitiesState === 'ready' && data.showPasswordMode === false,
    'miniapp password hidden after disable',
  )
  checks.miniShowPasswordModeAfterDisable = hidden.data.showPasswordMode === true
  checks.miniLoginModeAfterDisable = String(hidden.data.loginMode ?? '')
  const capsAfterReload = await directCapabilities()
  await sleep(1200)
  await screenshotMini('02-miniapp-password-hidden')
  mark('miniapp.login.password-hidden', {
    route: hidden.route,
    capabilitiesState: hidden.data.capabilitiesState,
    showPasswordMode: hidden.data.showPasswordMode,
    loginMode: hidden.data.loginMode,
    capabilities: capsAfterReload,
  })
  if (checks.miniShowPasswordModeAfterDisable) throw new Error('Miniapp 收窄后密码入口仍显示')
  if (capsAfterReload.opaqueEnabled) throw new Error('Miniapp 收窄后 capabilities.opaque 仍为 true')
  if (checks.miniLoginModeAfterDisable !== 'otp')
    throw new Error('Miniapp 收窄后初始登录模式不是 OTP')

  // ── 6. Desktop 恢复继承（再次 40119 TOTP → 20000）；Miniapp 重进 → 密码 tab 恢复 ─────────
  const restore = await editMiniappChannels(false, 'S10 多端录制：miniapp 允许登录通道恢复继承')
  checks.restoreFirstCode = restore.firstCode
  checks.restoreSaveCode = restore.response.code ?? 0
  checks.restoredVersion = restore.response.data?.version ?? 0
  checks.restoredAllowedChannels = restore.response.data?.allowedLoginChannels ?? []
  checks.restoredSource = restore.response.data?.sources?.allowedLoginChannels ?? ''
  const dbRestored = await readPolicyDb()
  checks.restoredDbVersion = dbRestored?.version ?? -1
  checks.restoredDbAllowedChannels = dbRestored?.allowed_login_channels ?? null
  const capsRestored = await directCapabilities()
  checks.restoredOpaqueEnabled = capsRestored.opaqueEnabled
  checks.policyRestored =
    checks.restoredSource === 'default' &&
    checks.restoredDbAllowedChannels === null &&
    capsRestored.opaqueEnabled
  mark('desktop.policy.restored', {
    version: checks.restoredVersion,
    channels: checks.restoredAllowedChannels,
    source: checks.restoredSource,
    dbVersion: checks.restoredDbVersion,
    dbChannels: checks.restoredDbAllowedChannels,
    capabilities: capsRestored,
  })
  checks.desktopActiveRtAfterRestore = await countActiveRt(a.userId, 'admin-desktop')
  await page.screenshot({ path: path.join(SHOTS_DIR, '03-desktop-channels-restored.png') })
  if (!checks.policyRestored) throw new Error('恢复继承后 miniapp 通道仍非默认/opaque 不可用')

  await withMini(() => miniProgram!.reLaunch('/pages/login/index'))
  await sleep(500)
  const restored = await waitMiniData(
    (data) => data.capabilitiesState === 'ready' && data.showPasswordMode === true,
    'miniapp password shown after restore',
  )
  checks.miniShowPasswordModeAfterRestore = restored.data.showPasswordMode === true
  checks.miniLoginModeAfterRestore = String(restored.data.loginMode ?? '')
  await sleep(1200)
  await screenshotMini('03-miniapp-password-restored')
  mark('miniapp.login.password-restored', {
    route: restored.route,
    capabilitiesState: restored.data.capabilitiesState,
    showPasswordMode: restored.data.showPasswordMode,
    loginMode: restored.data.loginMode,
  })
  if (!checks.miniShowPasswordModeAfterRestore) throw new Error('Miniapp 恢复后密码入口未恢复')
  await sleep(1400)
  mark('run.flow.complete')
}

try {
  await main()
} catch (error) {
  hadFailure = true
  mark('run.failed', { error: error instanceof Error ? error.message : String(error) })
  console.error(error)
}

// ── 清理：策略必须恢复继承（失败时用 root 真实 API + TOTP 回滚）；停录屏；关应用；建 Miniapp 视频 ──
try {
  const dbNow = await readPolicyDb()
  if (dbNow !== null && dbNow.allowed_login_channels !== null && !checks.policyRestored) {
    mark('cleanup.policy.restore.attempt', { dbVersion: dbNow.version })
    try {
      const handles = cleanupHandles()
      if (handles.root === null) handles.root = await rootClient()
      const restored = await handles.root.rootWithStepUp<{
        allowedLoginChannels?: string[]
        version?: number
        sources?: Record<string, string>
      }>('PATCH', POLICY_PATH, {
        allowedLoginChannels: null,
        expectedVersion: dbNow.version,
        reason: 'S10 录制失败清理：恢复 miniapp allowedLoginChannels 继承',
      })
      checks.cleanupRestoreCode = 20000
      checks.restoredVersion = restored.version ?? checks.restoredVersion
      checks.restoredAllowedChannels = restored.allowedLoginChannels ?? []
      checks.restoredSource = restored.sources?.allowedLoginChannels ?? ''
      const dbCheck = await readPolicyDb()
      checks.restoredDbVersion = dbCheck?.version ?? -1
      checks.restoredDbAllowedChannels = dbCheck?.allowed_login_channels ?? null
      checks.policyRestored = checks.restoredDbAllowedChannels === null
      mark('cleanup.policy.restore.done', {
        version: restored.version ?? null,
        allowedLoginChannels: restored.allowedLoginChannels ?? null,
        dbChannels: checks.restoredDbAllowedChannels,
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
  await stopMiniShots()
  const cdp = desktopCdp as CDPSession | null
  if (cdp !== null) {
    mark('desktop.capture.stop')
    await cdp.send('Page.stopScreencast').catch(() => undefined)
    await cdp.detach().catch(() => undefined)
    desktopCdp = null
  }
  try {
    buildDesktopVideo()
  } catch (error) {
    hadFailure = true
    mark('desktop.video.failed', {
      error: error instanceof Error ? error.message : String(error),
    })
    console.error(error)
  }
  if (handles.desktop !== null) {
    await handles.desktop.app.close().catch(() => undefined)
  }
  if (handles.miniProgram !== null) {
    await handles.miniProgram.close().catch(() => undefined)
  }
  try {
    buildMiniappVideo()
  } catch (error) {
    hadFailure = true
    mark('miniapp.video.failed', {
      error: error instanceof Error ? error.message : String(error),
    })
    console.error(error)
  }
  await flushTrackedDevices()
} catch (error) {
  console.error('cleanup failed', error)
  hadFailure = true
}
try {
  rmSync(ELECTRON_USER_DATA, { recursive: true, force: true })
  rmSync(MINI_FIXED_DIR, { recursive: true, force: true })
  rmSync(DESKTOP_FIXED_DIR, { recursive: true, force: true })
} catch {
  /* ignore */
}
try {
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
  const desktopRaw = existsSync(path.join(DESKTOP_RAW_DIR, 'desktop-renderer.mp4'))
    ? 'desktop-raw/desktop-renderer.mp4'
    : null
  const miniappRaw = existsSync(path.join(MINIAPP_RAW_DIR, 'miniapp-screen.mp4'))
    ? 'miniapp-raw/miniapp-screen.mp4'
    : null
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        ok: !hadFailure && checks.policyRestored,
        scenario: 'S10-miniapp-channel',
        startedAt: new Date(scriptStart).toISOString(),
        finishedAt: new Date().toISOString(),
        desktop: {
          runtime:
            'Electron 真实应用渲染（Playwright _electron；CDP Page.startScreencast 1264×735 → 15fps 重采样；不含物理桌面）',
          electron: checks.desktopElectron,
          raw: desktopRaw === null ? [] : [desktopRaw],
          windowBounds: checks.desktopWindowBounds,
        },
        miniapp: {
          runtime: `微信开发者工具模拟器（非真微信）· 模拟器手机视口 ${checks.miniappShotWidth}×${checks.miniappShotHeight}`,
          automation: 'miniprogram-automator 逐帧截图（约 1 fps）按墙钟时间戳重采样 15fps',
          raw: miniappRaw,
          shotCount: checks.miniappShotCount,
          captureFps: checks.miniappCaptureFps,
          videoStartAt: miniappVideoStartWall || null,
          videoEndAt: miniappVideoEndWall || null,
        },
        policy: {
          key: POLICY_PATH,
          baselineVersion: checks.baselineDbVersion,
          disabledVersion: checks.disabledVersion,
          restoredVersion: checks.restoredVersion,
          restored: checks.policyRestored,
          cleanupRestoreCode: checks.cleanupRestoreCode,
        },
        timing: {
          desktopVideoStartWall: desktopVideoStartWall || null,
          desktopVideoEndWall: desktopVideoEndWall || null,
          flowStartWall: flowStartWall || null,
        },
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
