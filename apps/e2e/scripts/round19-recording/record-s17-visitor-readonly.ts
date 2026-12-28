/**
 * Round19 S17：visitor 只读两端对照（非因果）。
 * 左 Web visitor A（真实 OPAQUE+TOTP）：全菜单可见但角色页无写操作、设备页只读提示；
 *   协议客户端（同账号 admin-desktop）验证写端点：角色 PUT/资料 PUT/设备 list 40105、lock 40106。
 * 右 Android AVD（非真机）同账号 visitor A：OPAQUE+TOTP 登录 → 资料保存 PUT 40105 →
 *   会话/RT 不撤，返回首页后重进资料 GET 20000。两端只读能力独立对照，无跨端因果，不打绿色联动标。
 * 录后清理 Web/协议客户端设备行与缓存；手机保留登录态。口令/TOTP/token 不入事件/checks/成片。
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
import { chromium } from '@playwright/test'
import { isWalnutAdminVisitorReadOnlyPermission } from '@walnut/contract'
import { newBrowserContext, resolveDeviceId, uniqueLocalIp } from '../../lib/device-fixtures.ts'
import { deleteDeviceRow, withPg } from '../../lib/pg.ts'
import { WalnutProtocolClient, WalnutProtocolRequestError } from '../../lib/protocol/client.ts'
import { SIGN_USER_AGENT } from '../../lib/protocol/sign.ts'
import { deleteDeviceScopedKeys, deleteRiskDeviceState, withRedis } from '../../lib/redis.ts'
import { freshTotpCode } from '../../lib/totp-step.ts'
import { loginViaUI, navigateInApp, SIDEBAR_MENU_ITEM_SELECTOR } from '../../lib/ui.ts'
import { WEB_ORIGIN } from '../../scripts/env.ts'
import { installRecordingRedaction } from './redaction.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s17-visitor-readonly')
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
const REMOTE_RECORDING = '/sdcard/r19-s17-visitor-readonly.mp4'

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

// ── Android WebView CDP（adb forward + WebSocket）──────────────────────────────────────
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
async function mobileSessionUser(): Promise<string> {
  if (cdp === null) throw new Error('mobile cdp not ready')
  return cdp.evaluate<string>(
    `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
  )
}
async function mobileHasSelector(selector: string): Promise<boolean> {
  if (cdp === null) throw new Error('mobile cdp not ready')
  return cdp.evaluate<boolean>(`!!document.querySelector(${JSON.stringify(selector)})`)
}
async function mobileProfileStatus(): Promise<{ loaded: boolean; error: string }> {
  if (cdp === null) throw new Error('mobile cdp not ready')
  for (let i = 0; i < 30; i += 1) {
    const status = await cdp.evaluate<{ loading: boolean; error: string; screen: boolean }>(
      `(() => ({
        loading: !!document.querySelector('[data-testid=profile-loading]'),
        error: (document.querySelector('[data-testid=profile-error]')?.textContent || '').trim(),
        screen: !!document.querySelector('[data-testid=profile-screen]'),
      }))()`,
    )
    if (status.screen && !status.loading) {
      return { loaded: status.screen && status.error === '', error: status.error.slice(0, 160) }
    }
    await sleep(300)
  }
  return { loaded: false, error: 'profile not settled' }
}
async function waitMobileSaveEnabled(): Promise<boolean> {
  if (cdp === null) throw new Error('mobile cdp not ready')
  for (let i = 0; i < 24; i += 1) {
    const enabled = await cdp.evaluate<boolean>(
      `(() => { const b = document.querySelector('[data-testid=profile-save]'); return !!b && !b.disabled })()`,
    )
    if (enabled) return true
    await sleep(250)
  }
  return false
}
async function readMobileProfileError(): Promise<string> {
  if (cdp === null) throw new Error('mobile cdp not ready')
  return cdp.evaluate<string>(
    `(document.querySelector('[data-testid=profile-error]')?.textContent || '').trim()`,
  )
}

// ── Mobile 网络观测 tap（只记 URL / 方法 / 业务码，不记 token/body）──────────────────────
interface NetEntry {
  at: number
  method: string
  url: string
  status: number
  code: number | null
  msg: string
}
async function installNetworkTap(): Promise<void> {
  if (cdp === null) throw new Error('mobile cdp not ready')
  await cdp.evaluate(`(() => {
    if (window.__s17Tap) return true
    const orig = window.fetch.bind(window)
    window.__s17Net = []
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
          window.__s17Net.push({
            at: Date.now(), method, url, status: resp.status,
            code: j && typeof j.code === 'number' ? j.code : null,
            msg: j && typeof j.msg === 'string' ? j.msg : '',
          })
          if (window.__s17Net.length > 160) window.__s17Net.shift()
        }).catch(() => {})
      }
      return resp
    }
    window.__s17Tap = true
    return true
  })()`)
}
async function resetNetworkTap(): Promise<void> {
  if (cdp === null) return
  await cdp.evaluate('window.__s17Net = []')
}
async function readNetworkTap(): Promise<NetEntry[]> {
  if (cdp === null) return []
  return cdp.evaluate<NetEntry[]>('window.__s17Net || []')
}
function apiPath(url: string): string {
  const i = url.indexOf('/w/v1/')
  return i >= 0 ? url.slice(i + 5) : url
}
async function waitForNetEntry(
  predicate: (entry: NetEntry) => boolean,
  timeoutMs: number,
  label: string,
): Promise<NetEntry> {
  const started = Date.now()
  let last: NetEntry[] = []
  while (Date.now() - started < timeoutMs) {
    last = await readNetworkTap()
    const hit = last.find(predicate)
    if (hit !== undefined) return hit
    await sleep(250)
  }
  throw new Error(
    `timeout waiting for network entry ${label}; last=${JSON.stringify(last.slice(-10).map((e) => `${e.method} ${apiPath(e.url)} code=${e.code}`))}`,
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

// ── 账号 / DB / 协议客户端辅助 ─────────────────────────────────────────────────────────
interface StoredAccount {
  userName: string
  password: string
  userId: string
  roleId: string
  totpSecret: string
}
const accounts = JSON.parse(
  readFileSync(path.join(REPO, 'verification-artifacts/round19/recording/accounts.json'), 'utf8'),
) as { s17: StoredAccount; s09: StoredAccount }
const acc = accounts.s17
const targetRoleId = accounts.s09.roleId

interface ApiResult {
  code: number
  message: string
}
async function probeApiCall(run: () => Promise<unknown>): Promise<ApiResult> {
  try {
    await run()
    return { code: 0, message: 'unexpected success' }
  } catch (error) {
    if (error instanceof WalnutProtocolRequestError) {
      return { code: error.code, message: error.message.replace(/\s+/g, ' ').slice(0, 160) }
    }
    return {
      code: -1,
      message: error instanceof Error ? error.message.slice(0, 160) : String(error).slice(0, 160),
    }
  }
}
async function activeMobileRtIds(): Promise<string[]> {
  return withPg(async (pg) => {
    const rows = await pg.query<{ id: string }>(
      "SELECT id FROM auth_refresh_token WHERE user_id = $1 AND client_type = 'mobile-app' AND revoked = false ORDER BY created_at",
      [acc.userId],
    )
    return rows.rows.map((row) => row.id)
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

// ── Web 辅助 ─────────────────────────────────────────────────────────────────────────
interface WebPermissions {
  permissionStrings: string[]
  permissionMenuTree: unknown[]
}
let webPermissions: WebPermissions | null = null
let webRoleListCode = 0
async function waitForWebPermissions(): Promise<WebPermissions | null> {
  for (let i = 0; i < 40; i += 1) {
    if (webPermissions !== null) return webPermissions
    await sleep(250)
  }
  return null
}
async function waitForRoleListCode(): Promise<number> {
  for (let i = 0; i < 20; i += 1) {
    if (webRoleListCode !== 0) return webRoleListCode
    await sleep(200)
  }
  return webRoleListCode
}
function attachWebListeners(page: Page): void {
  page.on('response', (resp) => {
    const url = resp.url()
    if (resp.request().method() === 'GET' && url.includes('/auth/permissions')) {
      void resp
        .json()
        .then((json) => {
          const env = json as {
            data?: { permissionStrings?: string[]; permissionMenuTree?: unknown[] }
          }
          if (env.data?.permissionStrings !== undefined) {
            webPermissions = {
              permissionStrings: env.data.permissionStrings,
              permissionMenuTree: env.data.permissionMenuTree ?? [],
            }
          }
        })
        .catch(() => undefined)
    }
    if (resp.request().method() === 'POST' && url.includes('/system/role/list')) {
      void resp
        .json()
        .then((json) => {
          webRoleListCode = (json as { code?: number }).code ?? 0
        })
        .catch(() => undefined)
    }
  })
}
// ── 主流程 ─────────────────────────────────────────────────────────────────────────────
interface S17Checks {
  visitorUserName: string
  visitorUserId: string
  visitorRoleId: string
  webLoginUrl: string
  webLoginMfaVerified: boolean
  webLoginCapSolved: boolean
  webDeviceId: string
  webPermissionCount: number
  webPermissionNonReadonly: string[]
  webPermissionAllReadonly: boolean
  webPermissionStsPresent: boolean
  webMenuRootCount: number
  webMenuLabels: string[]
  webRoleListCode: number
  webRoleRowCount: number
  webRoleCreateButtonVisible: boolean
  webRoleRowActionButtons: number
  webRoleTableReadable: boolean
  webDeviceNotice: string
  webDeviceNoticeShown: boolean
  webDeviceTableRows: number
  apiClientType: string
  apiRoleUpdateCode: number
  apiRoleUpdateMsg: string
  apiProfilePutCode: number
  apiProfilePutMsg: string
  apiDeviceListCode: number
  apiDeviceListMsg: string
  apiDeviceLockCode: number
  apiDeviceLockMsg: string
  writeEndpointsRejected: boolean
  mobileDeviceId: string
  mobileUserName: string
  mobileLoginHome: boolean
  mobileMfaStepSeen: boolean
  mobileMfaVerifyCode: number
  mobilePermissionsCode: number
  mobileProfileLoaded: boolean
  mobileSaveResponseCode: number
  mobileSaveUiError: string
  mobileProfileErrorShown: boolean
  mobileAppRtBeforeCount: number
  mobileAppRtAfterCount: number
  mobileAppRtIdsUnchanged: boolean
  mobileAppRtNotRevoked: boolean
  mobileHomeAfter40105: boolean
  mobileRetryProfileCode: number
  mobileRetryProfileLoaded: boolean
  mobileUserNameAfterRetry: string
  mobileHomeFinalOk: boolean
  webRawBytes: number
  mobileRawBytes: number
  cleanupWebDevice: boolean
  cleanupProtocolDevice: boolean
}
const checks: S17Checks = {
  visitorUserName: acc.userName,
  visitorUserId: acc.userId,
  visitorRoleId: acc.roleId,
  webLoginUrl: '',
  webLoginMfaVerified: false,
  webLoginCapSolved: false,
  webDeviceId: '',
  webPermissionCount: 0,
  webPermissionNonReadonly: [],
  webPermissionAllReadonly: false,
  webPermissionStsPresent: false,
  webMenuRootCount: 0,
  webMenuLabels: [],
  webRoleListCode: 0,
  webRoleRowCount: 0,
  webRoleCreateButtonVisible: false,
  webRoleRowActionButtons: 0,
  webRoleTableReadable: false,
  webDeviceNotice: '',
  webDeviceNoticeShown: false,
  webDeviceTableRows: 0,
  apiClientType: 'admin-desktop',
  apiRoleUpdateCode: 0,
  apiRoleUpdateMsg: '',
  apiProfilePutCode: 0,
  apiProfilePutMsg: '',
  apiDeviceListCode: 0,
  apiDeviceListMsg: '',
  apiDeviceLockCode: 0,
  apiDeviceLockMsg: '',
  writeEndpointsRejected: false,
  mobileDeviceId: '',
  mobileUserName: '',
  mobileLoginHome: false,
  mobileMfaStepSeen: false,
  mobileMfaVerifyCode: 0,
  mobilePermissionsCode: 0,
  mobileProfileLoaded: false,
  mobileSaveResponseCode: 0,
  mobileSaveUiError: '',
  mobileProfileErrorShown: false,
  mobileAppRtBeforeCount: 0,
  mobileAppRtAfterCount: 0,
  mobileAppRtIdsUnchanged: false,
  mobileAppRtNotRevoked: false,
  mobileHomeAfter40105: false,
  mobileRetryProfileCode: 0,
  mobileRetryProfileLoaded: false,
  mobileUserNameAfterRetry: '',
  mobileHomeFinalOk: false,
  webRawBytes: 0,
  mobileRawBytes: 0,
  cleanupWebDevice: false,
  cleanupProtocolDevice: false,
}

let browser: Browser | null = null
let context: BrowserContext | null = null
let page: Page | null = null
let mobileRecording: ChildProcess | null = null
let webDeviceId = ''
let protocolDeviceId = ''
let protocolDeviceRowId = ''
let protocolClient: WalnutProtocolClient | null = null
let hadFailure = false

async function main(): Promise<void> {
  for (const dir of [WEB_RAW_DIR, MOBILE_RAW_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  mark('run.start', { scenario: 'S17-visitor-readonly', adb: ADB, serial: SERIAL })

  // ── 1. Web visitor 登录（录制 context）→ 权限串 / 菜单 / 只读页面预热 ───────────────────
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
  attachWebListeners(web)
  const login = await loginViaUI(web, {
    userName: acc.userName,
    password: acc.password,
    totpSecret: acc.totpSecret,
  })
  webDeviceId = await resolveDeviceId(web)
  checks.webDeviceId = webDeviceId
  checks.webLoginUrl = login.url
  checks.webLoginMfaVerified = login.mfaVerified
  checks.webLoginCapSolved = login.capSolved
  mark('web.login.done', {
    url: login.url,
    mfaVerified: login.mfaVerified,
    capSolved: login.capSolved,
    deviceIdMasked: `${webDeviceId.slice(0, 6)}…`,
  })
  const capturedPermissions = await waitForWebPermissions()
  if (capturedPermissions === null) throw new Error('未捕获 visitor /auth/permissions 响应')
  const permissionStrings = capturedPermissions.permissionStrings
  checks.webPermissionCount = permissionStrings.length
  checks.webPermissionNonReadonly = permissionStrings.filter(
    (permission) => !isWalnutAdminVisitorReadOnlyPermission(permission),
  )
  checks.webPermissionAllReadonly = checks.webPermissionNonReadonly.length === 0
  checks.webPermissionStsPresent = permissionStrings.includes('app:shared:ali:sts')
  checks.webMenuRootCount = capturedPermissions.permissionMenuTree.length
  mark('web.permissions', {
    count: checks.webPermissionCount,
    allReadonly: checks.webPermissionAllReadonly,
    sts: checks.webPermissionStsPresent,
    menuRoots: checks.webMenuRootCount,
  })
  // 预热懒加载页面（不录制）：角色页 / 设备页；随后回到首页作为 flow 起点
  await navigateInApp(web, '/system/role')
  await web.locator('tbody tr:visible').first().waitFor({ state: 'visible', timeout: 25_000 })
  await web.waitForTimeout(400)
  await navigateInApp(web, '/system/device')
  await web
    .locator('.w-alert:visible')
    .filter({ hasText: '访客账号（只读）' })
    .first()
    .waitFor({ state: 'visible', timeout: 20_000 })
  await navigateInApp(web, '/home')
  await web
    .locator(SIDEBAR_MENU_ITEM_SELECTOR)
    .first()
    .waitFor({ state: 'visible', timeout: 20_000 })
  await web.waitForTimeout(600)

  // ── 2. 协议客户端（同 visitor 账号，admin-desktop 不与 Web admin-web 顶号）────────────
  protocolClient = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
  await protocolClient.bootstrap()
  await protocolClient.login(acc.userName, acc.password, { clientType: 'admin-desktop' })
  await protocolClient.verifyTotpForDevice(acc.totpSecret)
  protocolDeviceId = protocolClient.deviceId
  const verifiedAt = Date.now()
  const probeDevice = await withPg(async (pg) => {
    const r = await pg.query<{ id: string }>('SELECT id FROM sys_device WHERE device_id = $1', [
      protocolDeviceId,
    ])
    return r.rows[0] ?? null
  })
  if (probeDevice === null) throw new Error('协议客户端设备行未写入')
  protocolDeviceRowId = probeDevice.id
  mark('protocol.login.done', { clientType: 'admin-desktop' })

  // ── 3. 手机清数据重开 → 登录页；等待下一个 TOTP 时间步，避免录制中等待 ─────────────────
  await launchMobileFresh()
  await waitForMobile(
    (state) =>
      state.testids.includes('login-password-tab') || state.testids.includes('password-identifier'),
    30_000,
    'mobile login screen',
  )
  await refreshScreenY()
  await installNetworkTap()
  const nextTotpWindow = (Math.floor(verifiedAt / 30_000) + 1) * 30_000 + 1_500
  const waitMs = nextTotpWindow - Date.now()
  mark('preflow.totp.wait', { waitMs: Math.max(0, waitMs) })
  if (waitMs > 0) await sleep(waitMs)

  // ── 4. 开始双录（手机 screenrecord + Web 录制）→ flow.start ───────────────────────────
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
  await sleep(500)

  // ── 5. Web：首页（全菜单）→ 角色管理只读（可读无写操作）────────────────────────────────
  await web.waitForTimeout(500)
  await shotWeb(web, '01-web-home-sidebar')
  await sleep(500)
  await navigateInApp(web, '/system/role')
  await web.locator('tbody tr:visible').first().waitFor({ state: 'visible', timeout: 25_000 })
  await waitForRoleListCode()
  await web.waitForTimeout(500)
  checks.webRoleRowCount = await web.locator('tbody tr:visible').count()
  checks.webRoleCreateButtonVisible =
    (await web.locator('[data-testid="role-create-btn"]:visible').count()) > 0
  checks.webRoleRowActionButtons = await web.locator('tbody tr:visible button:visible').count()
  checks.webRoleTableReadable = checks.webRoleRowCount > 0 && webRoleListCode === 20000
  checks.webRoleListCode = webRoleListCode
  const menuTexts = (await web.locator(SIDEBAR_MENU_ITEM_SELECTOR).allTextContents()).map((text) =>
    text.replace(/\s+/g, ' ').trim(),
  )
  checks.webMenuLabels = [...new Set(menuTexts.filter((text) => text !== ''))]
  mark('web.role.readonly', {
    listCode: checks.webRoleListCode,
    rows: checks.webRoleRowCount,
    createVisible: checks.webRoleCreateButtonVisible,
    rowActionButtons: checks.webRoleRowActionButtons,
    menus: checks.webMenuLabels.length,
  })
  await shotWeb(web, '02-web-role-readonly')
  await sleep(600)
  if (
    !checks.webRoleTableReadable ||
    checks.webRoleCreateButtonVisible ||
    checks.webRoleRowActionButtons > 0
  ) {
    throw new Error('Web 角色页未呈现预期只读态（列表可读且无写操作）')
  }

  // ── 6. Web：设备管理只读提示（数据不对访客开放）────────────────────────────────────────
  await navigateInApp(web, '/system/device')
  const notice = web.locator('.w-alert:visible').filter({ hasText: '访客账号（只读）' }).first()
  await notice.waitFor({ state: 'visible', timeout: 20_000 })
  await web.waitForTimeout(400)
  checks.webDeviceNotice = ((await notice.textContent()) ?? '').replace(/\s+/g, ' ').trim()
  checks.webDeviceNoticeShown = checks.webDeviceNotice.includes('访客账号（只读）')
  checks.webDeviceTableRows = await web.locator('tbody tr:visible').count()
  mark('web.device.readonly', {
    notice: checks.webDeviceNotice,
    rows: checks.webDeviceTableRows,
  })
  await shotWeb(web, '03-web-device-readonly')
  await sleep(600)
  if (!checks.webDeviceNoticeShown || checks.webDeviceTableRows !== 0) {
    throw new Error('Web 设备页未呈现 visitor 只读提示')
  }

  // ── 7. 协议客户端（同账号）真实写端点：角色/资料/设备 list 40105，设备 lock 40106 ───────
  if (protocolClient === null) throw new Error('protocol client not ready')
  const pc = protocolClient
  const roleUpdate = await probeApiCall(() => pc.root('PUT', `/system/role/${targetRoleId}`, {}))
  checks.apiRoleUpdateCode = roleUpdate.code
  checks.apiRoleUpdateMsg = roleUpdate.message
  const profilePut = await probeApiCall(() =>
    pc.root('PUT', '/system/user/me/profile', { nickName: 'visitor-readonly-probe' }),
  )
  checks.apiProfilePutCode = profilePut.code
  checks.apiProfilePutMsg = profilePut.message
  const deviceList = await probeApiCall(() => pc.root('POST', '/system/device/list', {}))
  checks.apiDeviceListCode = deviceList.code
  checks.apiDeviceListMsg = deviceList.message
  const deviceLock = await probeApiCall(() =>
    pc.root('PATCH', `/system/device/${protocolDeviceRowId}/lock`),
  )
  checks.apiDeviceLockCode = deviceLock.code
  checks.apiDeviceLockMsg = deviceLock.message
  checks.writeEndpointsRejected =
    checks.apiRoleUpdateCode === 40105 &&
    checks.apiProfilePutCode === 40105 &&
    checks.apiDeviceListCode === 40105
  mark('api.write.rejected', {
    roleUpdate: checks.apiRoleUpdateCode,
    profilePut: checks.apiProfilePutCode,
    deviceList: checks.apiDeviceListCode,
    deviceLock: checks.apiDeviceLockCode,
  })
  if (!checks.writeEndpointsRejected) {
    throw new Error(
      `写端点未按预期 40105 拒绝：role=${checks.apiRoleUpdateCode} profile=${checks.apiProfilePutCode} deviceList=${checks.apiDeviceListCode}`,
    )
  }
  await sleep(500)

  // ── 8. 手机 visitor 登录（OPAQUE + TOTP）→ 首页 ─────────────────────────────────────────
  if (await mobileHasSelector('[data-testid=login-password-tab]')) {
    await tapMobile('[data-testid=login-password-tab]', 'login-password-tab')
  }
  await waitForMobile(
    (state) => state.testids.includes('password-identifier'),
    10_000,
    'password form',
  )
  await typeIntoMobile('[data-testid=password-identifier]', acc.userName, 'password-identifier')
  await typeIntoMobile('[data-testid=password-input]', acc.password, 'password-input')
  await sleep(350)
  await tapMobile('[data-testid=password-login-submit]', 'password-login-submit')
  let m = await waitForMobile(
    (state) => state.home || state.testids.includes('mfa-code') || state.loginError !== '',
    45_000,
    'mobile after password login',
  )
  if (m.loginError !== '') throw new Error(`手机 OPAQUE 登录失败：${m.loginError}`)
  checks.mobileMfaStepSeen = m.testids.includes('mfa-step')
  if (checks.mobileMfaStepSeen) {
    const totp = await freshTotpCode(acc.totpSecret)
    await typeIntoMobile('[data-testid=mfa-code]', totp, 'mfa-code')
    await tapMobile('[data-testid=mfa-submit]', 'mfa-submit')
    m = await waitForMobile(
      (state) => state.home || state.loginError !== '',
      45_000,
      'mobile home after mfa',
    )
    if (m.loginError !== '') throw new Error(`手机会话 MFA 失败：${m.loginError}`)
  }
  if (!m.home) throw new Error('手机 visitor 登录未到首页')
  checks.mobileLoginHome = true
  checks.mobileDeviceId = m.deviceId
  await waitForMobile((state) => state.home, 10_000, 'home stable')
  await sleep(500)
  checks.mobileUserName = await mobileSessionUser()
  const loginNets = await readNetworkTap()
  checks.mobileMfaVerifyCode =
    loginNets
      .filter((entry) => apiPath(entry.url) === '/system/user/mfa/totp/verify')
      .map((entry) => entry.code ?? 0)
      .pop() ?? 0
  checks.mobilePermissionsCode =
    loginNets
      .filter((entry) => apiPath(entry.url) === '/auth/permissions')
      .map((entry) => entry.code ?? 0)
      .pop() ?? 0
  mark('mobile.login.visitor', {
    mfaStepSeen: checks.mobileMfaStepSeen,
    mfaVerifyCode: checks.mobileMfaVerifyCode,
    permissionsCode: checks.mobilePermissionsCode,
    sessionUser: checks.mobileUserName,
    deviceIdMasked: checks.mobileDeviceId.slice(0, 10),
  })
  await shotMobile('01-mobile-home-visitor')
  await sleep(500)

  // ── 9. Web 回到角色页（左栏保持只读列表）→ 手机 资料保存 40105 ──────────────────────────
  await navigateInApp(web, '/system/role')
  await web.locator('tbody tr:visible').first().waitFor({ state: 'visible', timeout: 20_000 })
  await web.waitForTimeout(500)
  await tapMobile('[data-testid=profile-entry]', 'profile-entry')
  m = await waitForMobile((state) => state.profile || state.login, 20_000, 'mobile profile')
  if (!m.profile) throw new Error('手机进入资料页失败')
  const profileBefore = await mobileProfileStatus()
  checks.mobileProfileLoaded = profileBefore.loaded
  if (!profileBefore.loaded) throw new Error(`手机资料页未加载：${profileBefore.error}`)
  await sleep(400)
  await shotMobile('02-mobile-profile-visitor')
  await resetNetworkTap()
  const rtBefore = await activeMobileRtIds()
  checks.mobileAppRtBeforeCount = rtBefore.length
  await typeIntoMobile('[data-testid=profile-bio]', 'visitor-readonly-probe', 'profile-bio')
  const saveEnabled = await waitMobileSaveEnabled()
  if (!saveEnabled) throw new Error('手机保存资料按钮未启用（bio 未触发 dirty）')
  await sleep(400)
  await tapMobile('[data-testid=profile-save]', 'profile-save')
  const saveEntry = await waitForNetEntry(
    (entry) =>
      entry.method === 'PUT' &&
      apiPath(entry.url) === '/system/user/me/profile' &&
      entry.code === 40105,
    20_000,
    'mobile updateProfile 40105',
  )
  checks.mobileSaveResponseCode = saveEntry.code ?? 0
  let saveError = ''
  for (let i = 0; i < 30; i += 1) {
    saveError = await readMobileProfileError()
    if (saveError !== '') break
    await sleep(250)
  }
  checks.mobileSaveUiError = saveError.slice(0, 120)
  checks.mobileProfileErrorShown = saveError !== ''
  mark('mobile.profile.save.40105', {
    code: checks.mobileSaveResponseCode,
    uiError: checks.mobileSaveUiError,
  })
  await sleep(500)
  await shotMobile('03-mobile-profile-40105')
  const rtAfter = await activeMobileRtIds()
  checks.mobileAppRtAfterCount = rtAfter.length
  checks.mobileAppRtIdsUnchanged =
    rtBefore.length > 0 &&
    rtBefore.length === rtAfter.length &&
    rtBefore.every((id) => rtAfter.includes(id))
  checks.mobileAppRtNotRevoked = checks.mobileAppRtIdsUnchanged && rtAfter.length > 0
  mark('mobile.rt.unchanged', {
    before: rtBefore.length,
    after: rtAfter.length,
    sameIds: checks.mobileAppRtIdsUnchanged,
  })
  if (checks.mobileSaveResponseCode !== 40105) {
    throw new Error(`手机 updateProfile 未收到 40105：${checks.mobileSaveResponseCode}`)
  }
  if (!checks.mobileProfileErrorShown) throw new Error('手机资料保存 40105 后未显示错误提示')
  if (!checks.mobileAppRtNotRevoked)
    throw new Error('手机资料 40105 后 mobile-app RT 发生变化/被撤销')
  await sleep(500)

  // ── 10. 手机保持登录：返回首页 → 重进资料 GET 20000 → 回首页 ────────────────────────────
  await tapMobile('[aria-label="返回首页"]', 'back-home-after-40105')
  m = await waitForMobile((state) => state.home || state.login, 15_000, 'home after 40105')
  checks.mobileHomeAfter40105 = m.home
  if (!m.home) throw new Error('手机 40105 后返回首页失败（会话被登出？）')
  await sleep(400)
  await shotMobile('04-mobile-home-after-40105')
  await resetNetworkTap()
  await tapMobile('[data-testid=profile-entry]', 'profile-retry-entry')
  m = await waitForMobile((state) => state.profile || state.login, 20_000, 'profile retry')
  if (!m.profile) throw new Error('手机重进资料页失败')
  const retryEntry = await waitForNetEntry(
    (entry) =>
      entry.method === 'GET' &&
      apiPath(entry.url) === '/system/user/me/profile' &&
      entry.code === 20000,
    15_000,
    'mobile profile GET after 40105',
  )
  checks.mobileRetryProfileCode = retryEntry.code ?? 0
  const profileAfter = await mobileProfileStatus()
  checks.mobileRetryProfileLoaded = profileAfter.loaded
  await sleep(400)
  await shotMobile('05-mobile-profile-retry-20000')
  const rtRetry = await activeMobileRtIds()
  checks.mobileAppRtAfterCount = rtRetry.length
  mark('mobile.profile.retry', {
    code: checks.mobileRetryProfileCode,
    loaded: checks.mobileRetryProfileLoaded,
    rtActive: rtRetry.length,
  })
  await tapMobile('[aria-label="返回首页"]', 'back-home-final')
  m = await waitForMobile((state) => state.home || state.login, 15_000, 'final home')
  checks.mobileHomeFinalOk = m.home
  checks.mobileUserNameAfterRetry = await mobileSessionUser()
  await sleep(500)
  await shotMobile('06-mobile-home-final')
  if (!checks.mobileRetryProfileLoaded || checks.mobileRetryProfileCode !== 20000) {
    throw new Error('手机 40105 后重进资料页未恢复 20000')
  }
  if (!checks.mobileHomeFinalOk || checks.mobileUserNameAfterRetry !== acc.userName) {
    throw new Error('手机最终未保持 visitor 登录态')
  }
  await sleep(600)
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
  protocolDeviceId: string
}
function cleanupHandles(): CleanupHandles {
  return { browser, context, page, mobileRecording, cdp, webDeviceId, protocolDeviceId }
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
      const target = path.join(WEB_RAW_DIR, 'web-1440x900.webm')
      if (rawPath && existsSync(rawPath) && rawPath !== target) {
        try {
          copyFileSync(rawPath, target)
        } catch {
          /* keep existing */
        }
      }
      checks.webRawBytes = existsSync(target) ? statSync(target).size : 0
    }
    mark('web.record.stop', { bytes: checks.webRawBytes })
  }
  if (handles.browser) await handles.browser.close().catch(() => undefined)
  if (handles.webDeviceId !== '') {
    try {
      await cleanupDevice(handles.webDeviceId)
      checks.cleanupWebDevice = true
      mark('web.device.cleanup', { deviceIdMasked: `${handles.webDeviceId.slice(0, 6)}…` })
    } catch (error) {
      mark('web.device.cleanup.failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  if (handles.protocolDeviceId !== '') {
    try {
      await cleanupDevice(handles.protocolDeviceId)
      checks.cleanupProtocolDevice = true
      mark('protocol.device.cleanup', {
        deviceIdMasked: `${handles.protocolDeviceId.slice(0, 6)}…`,
      })
    } catch (error) {
      mark('protocol.device.cleanup.failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  if (handles.cdp) handles.cdp.close()
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        ok: !hadFailure,
        scenario: 'S17-visitor-readonly',
        startedAt: new Date(scriptStart).toISOString(),
        finishedAt: new Date().toISOString(),
        account: {
          userName: acc.userName,
          userId: acc.userId,
          roleId: acc.roleId,
          role: 'visitor',
        },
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
          runtime: 'Android AVD 模拟器（非真机）· 同账号 visitor A 真实 OPAQUE+TOTP 登录',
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
