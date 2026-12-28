import type { BrowserContext, Page } from '@playwright/test'
/**
 * Round19 · S04 跨端同屏真实联动录制（QR 拒绝 + 真实过期等待）：
 * Web 扫码 tab 生成真实二维码（画面脱敏）→ 手机系统 Photo Picker 取码 → 确认页
 * → 手机「不是我，拒绝」→ Web DENIED；Web 刷新新票不确认 → 真实等待绑定窗口 120s → EXPIRED。
 * 浏览器真实 fetch 重放 exchange：DENIED / EXPIRED 终态票均不可兑换、无新 Web 会话。
 * 运行：node apps/e2e/scripts/round19-recording/record-s04-qr-deny.ts；输出 s04-qr-deny/；录后 toggle-qr-setting.ts 0。
 * 前置：AVD 已登录账号 B；app.auth.qrcode=1；default E2E 后端/静态代理在跑。
 * 安全边界：只走本机 E2E 隔离栈；日志/事件不写 ticket/token；二维码仅用于本次录制并清理删除。
 * LINK: apps/docs/src/zh-CN/content/monorepo/cross-end-video-playbook.md
 */
import type { ChildProcess } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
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
import { markAppIntroSeen } from '../../lib/ui.ts'
import { WEB_ORIGIN } from '../../scripts/env.ts'
import { installRecordingRedaction } from './redaction.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s04-qr-deny')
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
const REMOTE_RECORDING = '/sdcard/r19-s04-qr-deny.mp4'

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

const QR_RAW_DIR = path.join(OUT, 'qr-raw')

interface S04Account {
  userName: string
  password: string
  userId: string
}

interface S04Checks {
  webCapabilitiesQrEnabled: boolean
  webCapSolver: string
  webDeviceId: string
  webTicket1Code: number
  webTicket1MatchCode: string
  webQrMasked: boolean
  qrImageBytes: number
  qrImageSha256: string
  qrImageIndexed: boolean
  pickerThumbnailCount: number
  mobileConfirmSeen: boolean
  mobileMatchCode: string
  mobileAccountMasked: string
  expectedAccountMasked: string
  mobileMatchCodeEqualsWeb: boolean
  webAttachedSeen: boolean
  mobileDeniedSeen: boolean
  webDeniedSeen: boolean
  statusDeniedSeen: boolean
  bWebRtAfterDeny: number
  bQrAuthRowsAfterDeny: number
  webTicket2Created: boolean
  webTicket2Code: number
  webTicket2MatchCode: string
  webTicket2Differs: boolean
  expiredSeen: boolean
  statusExpiredSeen: boolean
  expiryElapsedSeconds: number
  deniedReplayCode: number
  deniedReplayBlocked: boolean
  expiredReplayCode: number
  expiredReplayBlocked: boolean
  webStillOnAuth: boolean
  bWebRtBefore: number
  bWebRtAfterExpire: number
  bQrAuthRowsBefore: number
  bQrAuthRowsAfter: number
  dbNoNewWebSession: boolean
  target: { id: string; deviceId: string; deviceName: string } | null
}

interface QrNetEntry {
  t: number
  method: string
  path: string
  status: number
  code: number | null
  state?: string
  version?: number
  approved?: string | null
  matchCode?: string
  reused?: boolean
}

let qrLocalPath = ''
let qrRemotePath = ''

function maskAccountName(userName: string): string {
  if (userName.length <= 2) return `${userName[0] ?? ''}*`
  return `${userName[0]}${'*'.repeat(userName.length - 2)}${userName[userName.length - 1]}`
}

/** 通过 adb exec-out 直接在内存拿 PNG，不落设备文件，避免截图进入相册污染选择器。 */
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

function foregroundActivity(): string {
  const out = adbShell('dumpsys activity activities')
  const matched = out.match(/topResumedActivity=([^\r\n]+)/)
  return matched?.[1]?.trim() ?? ''
}

function mediaQuery(): string {
  return runAdb([
    'shell',
    'content',
    'query',
    '--uri',
    'content://media/external/images/media',
    '--projection',
    '_id:_display_name:date_added',
  ])
}

async function waitForMediaIndex(fileName: string): Promise<boolean> {
  for (let i = 0; i < 20; i += 1) {
    if (mediaQuery().includes(fileName)) return true
    await sleep(500)
  }
  return false
}

function cleanGeneratedGallery(): void {
  adbShell(
    'rm -f /sdcard/walnut-*.png /sdcard/r17c-*.png /sdcard/r19-*.png /sdcard/Pictures/walnut-s03-*.png',
  )
}

function dumpPickerUi(name: string): Array<{ desc: string; x: number; y: number }> {
  const remote = `/sdcard/r19-${Date.now()}.xml`
  adbShell(`uiautomator dump ${remote}`)
  const xml = runAdb(['exec-out', 'cat', remote], 30_000)
  adbShell(`rm -f ${remote}`)
  writeFileSync(path.join(LOG_DIR, `${name}.xml`), xml)
  const nodes = [...xml.matchAll(/<node\b[^>]*>/g)].map((m) => m[0])
  const thumbs: Array<{ desc: string; x: number; y: number }> = []
  for (const node of nodes) {
    const desc = (node.match(/content-desc="([^"]*)"/) ?? [])[1] ?? ''
    const bounds = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
    if (bounds === null || !desc.startsWith('Photo taken on ')) continue
    const x1 = Number(bounds[1])
    const y1 = Number(bounds[2])
    const x2 = Number(bounds[3])
    const y2 = Number(bounds[4])
    if (x2 - x1 < 20 || y2 - y1 < 20) continue
    thumbs.push({ desc, x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) })
  }
  return thumbs
}

async function main(): Promise<void> {
  for (const dir of [WEB_RAW_DIR, MOBILE_RAW_DIR, SHOTS_DIR, LOG_DIR, QR_RAW_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  rmSync(REMOTE_RECORDING, { force: true })

  const accounts = JSON.parse(
    readFileSync(path.join(REPO, 'verification-artifacts/round19/recording/accounts.json'), 'utf8'),
  ) as { s02: S04Account }
  const account = accounts.s02
  const expectedMasked = maskAccountName(account.userName)
  const checks: S04Checks = {
    webCapabilitiesQrEnabled: false,
    webCapSolver: '',
    webDeviceId: '',
    webTicket1Code: -1,
    webTicket1MatchCode: '',
    webQrMasked: true,
    qrImageBytes: 0,
    qrImageSha256: '',
    qrImageIndexed: false,
    pickerThumbnailCount: 0,
    mobileConfirmSeen: false,
    mobileMatchCode: '',
    mobileAccountMasked: '',
    expectedAccountMasked: expectedMasked,
    mobileMatchCodeEqualsWeb: false,
    webAttachedSeen: false,
    mobileDeniedSeen: false,
    webDeniedSeen: false,
    statusDeniedSeen: false,
    bWebRtAfterDeny: 0,
    bQrAuthRowsAfterDeny: 0,
    webTicket2Created: false,
    webTicket2Code: -1,
    webTicket2MatchCode: '',
    webTicket2Differs: false,
    expiredSeen: false,
    statusExpiredSeen: false,
    expiryElapsedSeconds: -1,
    deniedReplayCode: -1,
    deniedReplayBlocked: false,
    expiredReplayCode: -1,
    expiredReplayBlocked: false,
    webStillOnAuth: false,
    bWebRtBefore: 0,
    bWebRtAfterExpire: 0,
    bQrAuthRowsBefore: 0,
    bQrAuthRowsAfter: 0,
    dbNoNewWebSession: false,
    target: null,
  }
  const countBWebRt = async (): Promise<number> =>
    withPg(async (pg) => {
      const result = await pg.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM auth_refresh_token WHERE user_id = $1 AND client_type = 'admin-web' AND revoked = false",
        [account.userId],
      )
      return result.rows[0]?.n ?? 0
    })
  const countBQrAuthSuccess = async (): Promise<number> =>
    withPg(async (pg) => {
      const result = await pg.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM sys_log_auth WHERE type = 'qrcode' AND user_id = $1 AND success = true",
        [account.userId],
      )
      return result.rows[0]?.n ?? 0
    })

  mark('run.start', { webOrigin: WEB_ORIGIN, scenario: 'S04-qr-deny-expire' })

  // ── 0. 前置：账号 B 已登录 AVD 首页；记录 B 的 Web RT / qrcode 成功审计基线 ─────────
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
  mark('target.device', { id: target.id, deviceName: target.device_name })
  checks.bWebRtBefore = await countBWebRt()
  checks.bQrAuthRowsBefore = await countBQrAuthSuccess()
  mark('db.baseline', {
    bWebRtBefore: checks.bWebRtBefore,
    bQrAuthRowsBefore: checks.bQrAuthRowsBefore,
  })

  if (mobile.blockedPage) {
    await tapMobile(cdp, screenY, '[data-testid=device-blocked-logout]', 'pre-roll-blocked-logout')
    mobile = await waitForMobile(cdp, (state) => state.login, 15_000, 'login after blocked logout')
  }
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
    if (mobile.testids.includes('scan-denied')) {
      await tapMobileByText(cdp, screenY, 'button', '返回首页', 'pre-roll-scan-denied-home')
      mobile = await waitForMobile(cdp, (state) => state.home, 12_000, 'home after scan denied')
    } else {
      await tapMobileByText(cdp, screenY, 'button', '返回首页', 'pre-roll-scan-home')
      mobile = await waitForMobile(cdp, (state) => state.home, 12_000, 'home after scan')
    }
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
  // 每次强制在真实 UI 里退出并用密码重新登录 B：保证 CAP、设备 aesKey 与 AT 新鲜
  // （CSP / 签名材料与 15 分钟 AT TTL 的边界不混入本节演示）。
  mark('pre-roll.force-login', { account: account.userName })
  if (mobile.home) {
    await tapMobileByText(cdp, screenY, '.actions button', '退出登录', 'pre-roll-logout')
    mobile = await waitForMobile(cdp, (state) => state.login, 15_000, 'login after logout')
  } else if (!mobile.login) {
    throw new Error(`前置失败：无法从当前页面进入登录页（${mobile.hash}）`)
  }
  await sleep(800)
  await loginMobileWithPassword(cdp, screenY, account, 'pre-roll')
  mobile = await waitForMobile(cdp, (state) => state.home, 15_000, 'home after login')
  mobile = await waitForMobile(
    cdp,
    (state) => state.home && state.testids.includes('scan-entry'),
    20_000,
    'home with scan-entry',
  )
  const sessionUser = await cdp.evaluate<string>(
    `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
  )
  if (sessionUser !== account.userName)
    throw new Error(`前置失败：AVD 当前用户 ${sessionUser} ≠ ${account.userName}`)
  mark('mobile.session.ready', { userName: sessionUser, deviceName: target.device_name })
  await sleep(500)

  cleanGeneratedGallery()
  await sleep(600)

  // ── 1. Web：扫码 tab → 票 1（供手机拒绝）→ 脱敏画面与真实二维码 ─────────────────────
  browser = await chromium.launch({
    headless: true,
    args: [`--user-agent=${SIGN_USER_AGENT}`],
  })
  mark('web.record.start', { wall: new Date().toISOString() })
  context = await newBrowserContext(browser, {
    realIp: uniqueLocalIp(),
    viewport: { width: 1440, height: 900 },
    video: { dir: WEB_RAW_DIR, size: { width: 1440, height: 900 } },
  })
  await context.addInitScript(() => {
    const css = [
      '.w-qr-code{position:relative!important}',
      '.w-qr-code canvas{filter:blur(10px)!important}',
      ".w-qr-code::after{content:'二维码已脱敏';position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(255,255,255,.92);color:#475569;font-size:12px;border-radius:8px;z-index:9;pointer-events:none}",
    ].join('')
    const add = (): void => {
      if (document.getElementById('s04-qr-mask')) return
      const style = document.createElement('style')
      style.id = 's04-qr-mask'
      style.textContent = css
      document.head.appendChild(style)
    }
    if (document.head !== null) add()
    else document.addEventListener('DOMContentLoaded', add, { once: true })
  })
  const page = await context.newPage()
  webPage = page
  await installRecordingRedaction(context)

  const qrNet: QrNetEntry[] = []
  page.on('response', (response) => {
    void (async () => {
      try {
        const pathname = new URL(response.url()).pathname
        if (pathname.endsWith('/auth/capabilities')) {
          const body = (await response.json()) as {
            data?: { carrier?: { capSolver?: string }; channels?: { qr?: { enabled?: boolean } } }
          }
          checks.webCapabilitiesQrEnabled = body.data?.channels?.qr?.enabled === true
          checks.webCapSolver = body.data?.carrier?.capSolver ?? ''
          return
        }
        if (!pathname.includes('/auth/qr/')) return
        const body = (await response.json()) as {
          code?: number
          data?: {
            state?: string
            version?: number
            matchCode?: string
            reused?: boolean
            approved?: { userNameMasked?: string } | null
          }
        }
        const data = body.data ?? {}
        const entry: QrNetEntry = {
          t: Date.now(),
          method: response.request().method(),
          path: pathname.slice(pathname.lastIndexOf('/auth/qr/')),
          status: response.status(),
          code: typeof body.code === 'number' ? body.code : null,
        }
        if (pathname.endsWith('/auth/qr/status')) {
          entry.state = data.state
          entry.version = data.version
          entry.approved = data.approved?.userNameMasked ?? null
        } else if (pathname.endsWith('/auth/qr/ticket')) {
          entry.matchCode = data.matchCode
          entry.reused = data.reused
          entry.version = data.version
        }
        qrNet.push(entry)
      } catch {
        /* 响应体已释放时忽略 */
      }
    })()
  })

  await page.goto('/auth', { waitUntil: 'domcontentloaded' })
  await markAppIntroSeen(page)
  try {
    webDeviceId = await resolveDeviceId(page)
    checks.webDeviceId = webDeviceId
    mark('web.device', { deviceId: webDeviceId })
  } catch {
    mark('web.device.unresolved')
  }

  const cap = page.locator('cap-widget').first()
  const capVisible = await cap
    .waitFor({ state: 'visible', timeout: 15_000 })
    .then(() => true)
    .catch(() => false)
  if (capVisible) {
    mark('web.cap.appear')
    await cap.click({ timeout: 30_000 })
    await cap.waitFor({ state: 'hidden', timeout: 60_000 })
    mark('web.cap.solved')
    await sleep(1200)
  } else {
    mark('web.cap.absent')
  }

  const qrTab = page.getByText('扫码登录', { exact: true }).first()
  await expect(qrTab, '登录页未出现「扫码登录」tab（app.auth.qrcode 是否开启？）').toBeVisible({
    timeout: 20_000,
  })
  await sleep(500)
  const ticket1Wait = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/auth/qr/ticket'),
    { timeout: 30_000 },
  )
  await qrTab.click()
  const ticket1Response = await ticket1Wait
  const ticket1Body = (await ticket1Response.json()) as {
    code?: number
    data?: {
      ticket?: string | null
      matchCode?: string
      expiresAt?: number
      reused?: boolean
      version?: number
    }
  }
  checks.webTicket1Code = ticket1Body.code ?? -1
  if (checks.webTicket1Code !== 20000)
    throw new Error(`票 1 创建失败 code=${checks.webTicket1Code}`)
  const ticket1 = ticket1Body.data?.ticket ?? ''
  if (ticket1 === '') throw new Error('票 1 创建响应缺少 ticket')
  checks.webTicket1MatchCode = ticket1Body.data?.matchCode ?? ''
  mark('web.qr.ticket1.created', {
    code: checks.webTicket1Code,
    matchCode: checks.webTicket1MatchCode,
  })

  const qrCanvas = page.locator('.w-qr-code canvas').first()
  await expect(qrCanvas, '二维码 canvas 未渲染').toBeVisible({ timeout: 15_000 })
  await expect(
    page.getByText('请使用 Walnut App 扫描二维码', { exact: false }).first(),
    '扫码提示未出现',
  ).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(800)

  const maskState = await page.evaluate(() => {
    const canvas = document.querySelector('.w-qr-code canvas')
    if (!(canvas instanceof HTMLCanvasElement) || canvas.parentElement === null) {
      return { masked: false, overlay: '', filter: '' }
    }
    const filter = getComputedStyle(canvas).filter
    const overlay = getComputedStyle(canvas.parentElement, '::after').content
    return { masked: filter.includes('blur'), overlay, filter }
  })
  checks.webQrMasked =
    maskState.masked === true && String(maskState.overlay).includes('二维码已脱敏')
  if (!checks.webQrMasked) throw new Error(`Web 二维码脱敏未生效：${JSON.stringify(maskState)}`)

  const qrDataUrl = await page.evaluate(() => {
    const canvas = document.querySelector('.w-qr-code canvas')
    if (!(canvas instanceof HTMLCanvasElement)) return ''
    const big = document.createElement('canvas')
    big.width = canvas.width * 4
    big.height = canvas.height * 4
    const ctx = big.getContext('2d')
    if (ctx === null) return ''
    ctx.imageSmoothingEnabled = false
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, big.width, big.height)
    ctx.drawImage(canvas, 0, 0, big.width, big.height)
    return big.toDataURL('image/png')
  })
  const qrBuffer = Buffer.from(qrDataUrl.split(',')[1] ?? '', 'base64')
  if (qrBuffer.length < 5000) throw new Error(`二维码图像异常：${qrBuffer.length} bytes`)
  qrLocalPath = path.join(QR_RAW_DIR, 'qr-ticket.png')
  writeFileSync(qrLocalPath, qrBuffer)
  checks.qrImageBytes = qrBuffer.length
  checks.qrImageSha256 = createHash('sha256').update(qrBuffer).digest('hex')
  mark('web.qr.image.captured', {
    bytes: checks.qrImageBytes,
    sha256: checks.qrImageSha256.slice(0, 16),
  })
  await page.screenshot({ path: path.join(SHOTS_DIR, '01-web-auth-qr-masked.png') })

  // ── 2. 手机录屏 + 二维码推入 AVD 相册由系统 Photo Picker 选取 ───────────────────────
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

  cleanGeneratedGallery()
  const qrName = `walnut-s04-${Date.now()}.png`
  qrRemotePath = `/sdcard/Pictures/${qrName}`
  runAdb(['push', qrLocalPath, qrRemotePath], 30_000)
  adbShell(
    `am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file://${qrRemotePath}`,
  )
  checks.qrImageIndexed = await waitForMediaIndex(qrName)
  if (!checks.qrImageIndexed) throw new Error('二维码图片未被 Android MediaStore 索引')
  mark('qr.indexed', { name: qrName, indexed: true })

  await tapMobile(cdp, screenY, '[data-testid=scan-entry]', 'scan-entry')
  mobile = await waitForMobile(
    cdp,
    (state) => state.scan && state.testids.includes('scan-pick-photos'),
    15_000,
    'scan page idle',
  )
  mark('mobile.scan.open', { hash: mobile.hash })
  await sleep(1700)
  await screenshotMobile('01-mobile-scan-idle')

  await tapMobile(cdp, screenY, '[data-testid=scan-pick-photos]', 'scan-pick-photos')
  let pickerActivity = ''
  for (let i = 0; i < 24; i += 1) {
    await sleep(450)
    const activity = foregroundActivity()
    if (/photopicker/i.test(activity)) {
      pickerActivity = activity
      break
    }
  }
  if (pickerActivity === '')
    throw new Error(`系统相册选择器未打开（前台：${foregroundActivity().slice(0, 120)}）`)
  mark('mobile.picker.open', { activity: pickerActivity.slice(0, 140) })

  let thumbnails: Array<{ desc: string; x: number; y: number }> = []
  for (let i = 0; i < 16; i += 1) {
    thumbnails = dumpPickerUi(`picker-ui-${i}`)
    if (thumbnails.length > 0) break
    await sleep(600)
  }
  if (thumbnails.length === 0) throw new Error('系统相册选择器未出现可选缩略图')
  const chosen = thumbnails[0]
  if (chosen === undefined) throw new Error('没有可点击的缩略图')
  checks.pickerThumbnailCount = thumbnails.length
  mark('mobile.picker.thumbs', {
    count: thumbnails.length,
    first: chosen.desc,
    top3: thumbnails.slice(0, 3).map((thumb) => thumb.desc),
  })
  await sleep(1000)
  await screenshotMobile('02-mobile-photo-picker')
  await sleep(400)
  mark('mobile.picker.tap', { desc: chosen.desc, x: chosen.x, y: chosen.y })
  adbShell(`input tap ${chosen.x} ${chosen.y}`)

  mobile = await waitForMobile(
    cdp,
    (state) => state.scanConfirm || (state.scan && state.testids.includes('scan-error')),
    30_000,
    'scan confirm page',
  )
  if (!mobile.scanConfirm) {
    const error = await cdp.evaluate<string>(
      `(document.querySelector('[data-testid=scan-error]')?.textContent || '').trim()`,
    )
    throw new Error(`手机扫码失败：${error}`)
  }
  checks.mobileConfirmSeen = true
  checks.mobileMatchCode = mobile.scanMatchCode
  checks.mobileAccountMasked = mobile.scanAccount
  checks.mobileMatchCodeEqualsWeb =
    checks.mobileMatchCode !== '' && checks.mobileMatchCode === checks.webTicket1MatchCode
  mark('mobile.confirm', {
    matchCode: checks.mobileMatchCode,
    account: checks.mobileAccountMasked,
    origin: mobile.scanOrigin,
  })
  if (!checks.mobileMatchCodeEqualsWeb)
    throw new Error(
      `手机与网页短码不一致：手机=${checks.mobileMatchCode} 网页=${checks.webTicket1MatchCode}`,
    )
  if (checks.mobileAccountMasked !== expectedMasked)
    throw new Error(`手机确认账号掩码不一致：${checks.mobileAccountMasked} ≠ ${expectedMasked}`)
  await sleep(1400)
  await screenshotMobile('03-mobile-scan-confirm')

  // ── 3. Web 已扫码待确认 → 手机点「不是我，拒绝」→ Web 显示已拒绝 ─────────────────────
  await expect(
    page.getByText('已扫码，请在确认端确认', { exact: false }).first(),
    'Web 未进入已扫码待确认状态',
  ).toBeVisible({ timeout: 20_000 })
  checks.webAttachedSeen = true
  mark('web.qr.attached')
  await sleep(1200)
  await page.screenshot({ path: path.join(SHOTS_DIR, '02-web-attached.png') })

  await tapMobile(cdp, screenY, '[data-testid=scan-deny]', 'scan-deny')
  mobile = await waitForMobile(
    cdp,
    (state) => state.testids.includes('scan-denied'),
    20_000,
    'scan denied page',
  )
  checks.mobileDeniedSeen = true
  mark('mobile.denied', { hash: mobile.hash })
  await sleep(1200)
  await screenshotMobile('04-mobile-denied')

  await expect(
    page.getByText('已拒绝本次登录', { exact: false }).first(),
    'Web 未显示已拒绝本次登录',
  ).toBeVisible({ timeout: 20_000 })
  checks.webDeniedSeen = true
  for (let i = 0; i < 20; i += 1) {
    checks.statusDeniedSeen = qrNet.some(
      (entry) => entry.path.endsWith('/auth/qr/status') && entry.state === 'DENIED',
    )
    if (checks.statusDeniedSeen) break
    await sleep(250)
  }
  mark('web.qr.denied', { statusDenied: checks.statusDeniedSeen })
  await sleep(1200)
  await page.screenshot({ path: path.join(SHOTS_DIR, '03-web-denied.png') })

  checks.bWebRtAfterDeny = await countBWebRt()
  checks.bQrAuthRowsAfterDeny = await countBQrAuthSuccess()
  mark('db.after-deny', {
    bWebRtAfterDeny: checks.bWebRtAfterDeny,
    bQrAuthRowsAfterDeny: checks.bQrAuthRowsAfterDeny,
  })

  // ── 4. Web 刷新新票（不扫码）→ 真实等待到 EXPIRED（绑定窗口 120s）────────────────────
  const ticket2Wait = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/auth/qr/ticket'),
    { timeout: 30_000 },
  )
  await page.getByRole('button', { name: '刷新二维码' }).first().click({ timeout: 15_000 })
  const ticket2Response = await ticket2Wait
  const ticket2CreatedAt = Date.now()
  const ticket2Body = (await ticket2Response.json()) as {
    code?: number
    data?: {
      ticket?: string | null
      matchCode?: string
      expiresAt?: number
      reused?: boolean
      version?: number
    }
  }
  checks.webTicket2Code = ticket2Body.code ?? -1
  if (checks.webTicket2Code !== 20000)
    throw new Error(`票 2 创建失败 code=${checks.webTicket2Code}`)
  const ticket2 = ticket2Body.data?.ticket ?? ''
  if (ticket2 === '') throw new Error('票 2 创建响应缺少 ticket')
  checks.webTicket2Created = true
  checks.webTicket2MatchCode = ticket2Body.data?.matchCode ?? ''
  checks.webTicket2Differs = ticket2 !== ticket1
  if (!checks.webTicket2Differs) throw new Error('刷新后的票面与票 1 相同')
  mark('web.qr.ticket2.created', {
    code: checks.webTicket2Code,
    matchCode: checks.webTicket2MatchCode,
  })
  await expect(qrCanvas, '刷新后二维码 canvas 未渲染').toBeVisible({ timeout: 15_000 })
  await sleep(800)
  await page.screenshot({ path: path.join(SHOTS_DIR, '04-web-new-ticket.png') })
  mark('web.qr.expire.wait.start')

  const waitStarted = Date.now()
  let expiredEntry: QrNetEntry | undefined
  while (Date.now() - waitStarted < 135_000) {
    expiredEntry = qrNet.find(
      (entry) =>
        entry.path.endsWith('/auth/qr/status') &&
        entry.state === 'EXPIRED' &&
        entry.t >= ticket2CreatedAt,
    )
    if (expiredEntry !== undefined) break
    await sleep(500)
  }
  if (expiredEntry === undefined) throw new Error('真实等待二维码过期超时（135s）')
  checks.statusExpiredSeen = true
  checks.expiryElapsedSeconds = Math.round((expiredEntry.t - ticket2CreatedAt) / 1000)
  mark('web.qr.expired.status', { elapsedSeconds: checks.expiryElapsedSeconds })
  await expect(
    page.getByText('二维码已过期', { exact: false }).first(),
    'Web 未展示二维码已过期',
  ).toBeVisible({ timeout: 10_000 })
  checks.expiredSeen = true
  await sleep(1200)
  await page.screenshot({ path: path.join(SHOTS_DIR, '05-web-expired.png') })
  mark('web.qr.expired.ui.seen')

  // ── 5. 终态票不可重放：经应用自身请求层（签名 / 拦截器）调用 exchangeQrTicketAPI ───────────
  // 动态导入当前页面已加载的 qr-*.js chunk，按函数源码含 QR_EXCHANGE 找到应用自己的
  // exchangeQrTicketAPI；避免裸 fetch 缺 X-Sign / X-Nonce 被 SignGuard 以 40112 提前拦截。
  const replayExchange = async (
    ticketValue: string,
  ): Promise<{ code: number; msg: string; via: string; blocked: boolean }> =>
    page.evaluate(async (ticketRef) => {
      const urls = performance
        .getEntriesByType('resource')
        .map((entry) => entry.name)
        .filter((name) => /\/static\/js\/.*\.js$/.test(name))
      for (const url of urls) {
        try {
          const text = await (await fetch(url)).text()
          if (!text.includes('_duplicateAuthRetried')) continue
          const mod = (await import(/* @vite-ignore */ url)) as Record<string, unknown>
          for (const fn of Object.values(mod)) {
            if (typeof fn !== 'function' || !fn.toString().includes('QR_EXCHANGE')) continue
            try {
              const res = await (fn as (ticket: string) => Promise<unknown>)(ticketRef)
              return {
                code: 20000,
                msg: JSON.stringify(res).slice(0, 160),
                via: url,
                blocked: false,
              }
            } catch (error) {
              const err = error as { code?: unknown; message?: unknown }
              return {
                code: typeof err?.code === 'number' ? err.code : -1,
                msg: String(err?.message ?? error).slice(0, 160),
                via: url,
                blocked: err?.code !== 20000,
              }
            }
          }
        } catch {
          /* 非目标 chunk / 导入失败：继续找 */
        }
      }
      return { code: -1, msg: 'app exchangeQrTicketAPI not found', via: '', blocked: false }
    }, ticketValue)

  const deniedReplay = await replayExchange(ticket1)
  checks.deniedReplayCode = deniedReplay.code
  checks.deniedReplayBlocked = deniedReplay.blocked
  mark('replay.denied.exchange', {
    code: checks.deniedReplayCode,
    blocked: checks.deniedReplayBlocked,
    msg: deniedReplay.msg,
    via: deniedReplay.via.slice(-40),
  })
  const expiredReplay = await replayExchange(ticket2)
  checks.expiredReplayCode = expiredReplay.code
  checks.expiredReplayBlocked = expiredReplay.blocked
  mark('replay.expired.exchange', {
    code: checks.expiredReplayCode,
    blocked: checks.expiredReplayBlocked,
    msg: expiredReplay.msg,
    via: expiredReplay.via.slice(-40),
  })

  // ── 6. DB 断言：全程没有新的 Web RT、没有新的 qrcode 成功审计；页面仍在 /auth ───────────
  checks.bWebRtAfterExpire = await countBWebRt()
  checks.bQrAuthRowsAfter = await countBQrAuthSuccess()
  checks.webStillOnAuth = new URL(page.url()).pathname === '/auth'
  checks.dbNoNewWebSession =
    checks.bWebRtAfterDeny === checks.bWebRtBefore &&
    checks.bWebRtAfterExpire === checks.bWebRtBefore &&
    checks.bQrAuthRowsAfterDeny === checks.bQrAuthRowsBefore &&
    checks.bQrAuthRowsAfter === checks.bQrAuthRowsBefore
  mark('db.after-expire', {
    bWebRtBefore: checks.bWebRtBefore,
    bWebRtAfterDeny: checks.bWebRtAfterDeny,
    bWebRtAfterExpire: checks.bWebRtAfterExpire,
    bQrAuthRowsBefore: checks.bQrAuthRowsBefore,
    bQrAuthRowsAfterDeny: checks.bQrAuthRowsAfterDeny,
    bQrAuthRowsAfter: checks.bQrAuthRowsAfter,
    webStillOnAuth: checks.webStillOnAuth,
  })
  if (!checks.mobileDeniedSeen || !checks.webDeniedSeen || !checks.expiredSeen)
    throw new Error('拒绝/过期主流程未完整通过')
  if (!checks.dbNoNewWebSession)
    throw new Error('拒绝/过期流程产生了新的 Web RT 或 qrcode 成功审计')
  if (!checks.deniedReplayBlocked || !checks.expiredReplayBlocked)
    throw new Error(
      `终态票重放未被拒绝：denied=${checks.deniedReplayCode} expired=${checks.expiredReplayCode}`,
    )

  if (checks.expiredReplayCode !== 40051)
    throw new Error(
      `过期票 exchange 期望 40051，实际 ${checks.expiredReplayCode}：${expiredReplay.msg}`,
    )

  writeFileSync(path.join(LOG_DIR, 'web-qr-network.json'), `${JSON.stringify(qrNet, null, 2)}\n`)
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
  const targetDevice = handles.target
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

  // 清理二维码图片（不再保留任何可用票面），保留 SHA256 于 checks
  if (qrRemotePath !== '') {
    adbShell(`rm -f ${qrRemotePath}`)
    adbShell(
      `am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file://${qrRemotePath}`,
    )
    mark('qr.device.removed', { remote: qrRemotePath })
  }
  if (qrLocalPath !== '' && existsSync(qrLocalPath)) {
    rmSync(qrLocalPath, { force: true })
    mark('qr.local.removed')
  }
  if (webDeviceId !== '') await cleanupWebDevice(webDeviceId)
  const cleanupCdp = handles.cdp
  if (cleanupCdp) {
    try {
      const state = await mobileState(cleanupCdp)
      mark('mobile.final.state', {
        hash: state.hash,
        home: state.home,
        scanApprovedBanner: state.scanApprovedBanner,
      })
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
