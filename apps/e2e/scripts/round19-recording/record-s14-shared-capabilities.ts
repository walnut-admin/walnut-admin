/**
 * Round19 S14：共享能力跨端（区划 / vendor keys / Ali STS）真实联动。
 * 左 Web root A 编辑 `app-user` 角色：取消 4 个 `app:shared:*` 权限点保存（PUT 20000）→ 右 Android
 * AVD 账号 B（app-user）刷新原生「共享能力」页 → 4 项 40105；恢复 4 个权限点再刷新 → 4 项 20000。
 * vendor keys 的 B 与 STS 三字段由设备 RSA 私钥解密；STS 经隔离替身记录后端真实发出的 Policy
 * （仅 `u/<userId>/` 前缀），全程不触碰真实阿里云 STS。前置：default E2E 栈 + 隔离替身后端
 * （gitignored `start-e2e-backend-s14.ts`）、静态代理 4173、AVD、新版 APK、`setup-s14-fixtures.ts` /
 * `setup-s14-area.ts`。运行：node apps/e2e/scripts/round19-recording/record-s14-shared-capabilities.ts
 * LINK: verification-artifacts/round19/recording/SCENARIO-LIST.md（S14）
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
import {
  flushTrackedDevices,
  newBrowserContext,
  resolveDeviceId,
  uniqueLocalIp,
} from '../../lib/device-fixtures.ts'
import { deleteDeviceRow, withPg } from '../../lib/pg.ts'
import { SIGN_USER_AGENT } from '../../lib/protocol/sign.ts'
import {
  deleteDeviceScopedKeys,
  deleteRiskDeviceState,
  readLatestUserAuthzSnapshot,
  readRolePermissionsCache,
  readUserAuthzVersion,
  withRedis,
} from '../../lib/redis.ts'
import { captureEnvelopes, loginViaUI, navigateInApp, waitForEnvelope } from '../../lib/ui.ts'
import { WEB_ORIGIN } from '../../scripts/env.ts'
import { installRecordingRedaction } from './redaction.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s14-shared-capabilities')
const WEB_RAW_DIR = path.join(OUT, 'web-raw')
const MOBILE_RAW_DIR = path.join(OUT, 'mobile-raw')
const SHOTS_DIR = path.join(OUT, 'screenshots')
for (const dir of [OUT, WEB_RAW_DIR, MOBILE_RAW_DIR, SHOTS_DIR]) {
  mkdirSync(dir, { recursive: true })
}
const MOCK_CAPTURE = path.join(
  REPO,
  'verification-artifacts/round19/recording/s14-mock/sts-captured.json',
)

const ADB = path.join(
  process.env.ANDROID_HOME ?? 'C:/Users/tron/AppData/Local/walnut-android/sdk',
  'platform-tools',
  'adb.exe',
)
const SERIAL = process.env.ANDROID_SERIAL ?? 'emulator-5554'
const CDP_PORT = 9222
const APP_ID = 'com.walnut.mobile'
const REMOTE_RECORDING = '/sdcard/r19-s14-shared.mp4'
const ROLE_NAME = 'app-user'
const SHARED_PERMISSIONS = [
  'app:shared:ali:sts',
  'app:shared:area:children:list',
  'app:shared:area:feedback:list',
  'app:shared:vendor:keys',
] as const
const SHARED_GET_PATHS = [
  '/shared/area/children',
  '/shared/area/feedback',
  '/auth/keys',
  '/shared/ali/sts',
] as const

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
async function shotWeb(web: Page, name: string): Promise<void> {
  await web.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) })
  mark('web.screenshot', { name })
}

interface Cdp {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>
  evaluate: <T = unknown>(expression: string) => Promise<T>
  close: () => void
}
let cdp: Cdp | null = null
let screenY = 128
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
  shared: boolean
  login: boolean
  loginError: string
  sessionUser: string
  deviceId: string
  summary: string
  areaError: string
  areaCount: string
  areaNames: string
  feedbackError: string
  feedbackCount: string
  feedbackRoots: string
  vendorError: string
  vendorMasked: string
  vendorLength: string
  stsError: string
  stsRegion: string
  stsId: string
  stsSecret: string
  stsPrefix: string
}
async function mobileState(): Promise<MobileUiState> {
  if (cdp === null) throw new Error('mobile cdp not ready')
  return cdp.evaluate<MobileUiState>(`(() => {
    const pick = (id) => { const el = document.querySelector('[data-testid="' + id + '"]'); return el ? (el.textContent || '').trim() : '' }
    return {
      hash: location.hash,
      testids: [...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')),
      home: !!document.querySelector('[data-testid=home-screen]'),
      shared: !!document.querySelector('[data-testid=shared-screen]'),
      login: !!document.querySelector('[data-testid=login-screen]'),
      loginError: (document.querySelector('[data-testid=login-error]')?.textContent || '').trim(),
      sessionUser: (document.querySelector('[data-testid=session-user]')?.textContent || '').trim(),
      deviceId: localStorage.getItem('WALNUT_MOBILE_APP_DEVICE_ID') || '',
      summary: pick('shared-summary'),
      areaError: pick('shared-area-error'),
      areaCount: pick('shared-area-count'),
      areaNames: pick('shared-area-names'),
      feedbackError: pick('shared-feedback-error'),
      feedbackCount: pick('shared-feedback-count'),
      feedbackRoots: pick('shared-feedback-roots'),
      vendorError: pick('shared-vendor-error'),
      vendorMasked: pick('shared-vendor-masked'),
      vendorLength: pick('shared-vendor-length'),
      stsError: pick('shared-sts-error'),
      stsRegion: pick('shared-sts-region'),
      stsId: pick('shared-sts-id'),
      stsSecret: pick('shared-sts-secret'),
      stsPrefix: pick('shared-sts-prefix'),
    }
  })()`)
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
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last)?.slice(0, 500)}`)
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
    if (window.__s14Tap) return true
    const orig = window.fetch.bind(window)
    window.__s14Net = []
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
          window.__s14Net.push({
            at: Date.now(), method, url, status: resp.status,
            code: j && typeof j.code === 'number' ? j.code : null,
            msg: j && typeof j.msg === 'string' ? j.msg : '',
          })
          if (window.__s14Net.length > 200) window.__s14Net.shift()
        }).catch(() => {})
      }
      return resp
    }
    window.__s14Tap = true
    return true
  })()`)
}
async function resetNetworkTap(): Promise<void> {
  if (cdp === null) return
  await cdp.evaluate('window.__s14Net = []')
}
async function readNetworkTap(): Promise<NetEntry[]> {
  if (cdp === null) return []
  return cdp.evaluate<NetEntry[]>('window.__s14Net || []')
}
function apiPath(url: string): string {
  const i = url.indexOf('/w/v1/')
  const raw = i >= 0 ? url.slice(i + 5) : url
  const query = raw.indexOf('?')
  return query >= 0 ? raw.slice(0, query) : raw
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
    `timeout waiting for network entry ${label}; last=${JSON.stringify(last.slice(-12).map((e) => `${e.method} ${apiPath(e.url)} code=${e.code}`))}`,
  )
}
interface NetCall {
  method: string
  path: string
  code: number | null
  msg: string
}
function summarizeNetCalls(entries: NetEntry[]): NetCall[] {
  return entries.map((entry) => ({
    method: entry.method,
    path: apiPath(entry.url),
    code: entry.code,
    msg: entry.msg.slice(0, 100),
  }))
}

interface StoredAccount {
  userName: string
  password: string
  userId: string
  roleId?: string
  roleName?: string
}
const accounts = JSON.parse(
  readFileSync(path.join(REPO, 'verification-artifacts/round19/recording/accounts.json'), 'utf8'),
) as { s14b: StoredAccount }
const acct = accounts.s14b

interface StsCapturedRequest {
  receivedAt: string
  method: string
  path: string
  contentType: string
  keys: string[]
  action: string | null
  version: string | null
  roleArn: string | null
  roleSessionName: string | null
  policy: string | null
  policyParsed: unknown
  headerNames: string[]
}
interface StsCaptureFile {
  capturedAt: string
  requests: StsCapturedRequest[]
}
function readMockCapture(): StsCaptureFile {
  return JSON.parse(readFileSync(MOCK_CAPTURE, 'utf8')) as StsCaptureFile
}
interface StsPolicyStatement {
  Effect?: string
  Action?: string[]
  Resource?: string[]
  Condition?: { StringLike?: { 'oss:Prefix'?: string[] } }
}
interface StsPolicy {
  Version?: string
  Statement?: StsPolicyStatement[]
}

interface AuditRoleUpdate {
  found: boolean
  at: string
  requestShared: number
  requestMenus: number
  beforeShared: number
  afterShared: number
  beforeMenus: number
  afterMenus: number
}
interface AuditMobileLogin {
  found: boolean
  type: string
  clientType: string
  success: boolean
  at: string
}
interface AuthzSummary {
  version: number
  snapshotAv: number | null
  snapshotPermissions: number | null
  snapshotShared: number | null
  roleCachePermissions: number | null
  roleCacheShared: number | null
}
const emptyAuthz: AuthzSummary = {
  version: 0,
  snapshotAv: null,
  snapshotPermissions: null,
  snapshotShared: null,
  roleCachePermissions: null,
  roleCacheShared: null,
}
const emptyAudit: AuditRoleUpdate = {
  found: false,
  at: '',
  requestShared: 0,
  requestMenus: 0,
  beforeShared: 0,
  afterShared: 0,
  beforeMenus: 0,
  afterMenus: 0,
}

interface S14Checks {
  roleId: string
  roleName: string
  webLoginUser: string
  webLoginMfaVerified: boolean
  webRoleSharedPermissionsBefore: string[]
  webRoleMenusBefore: string[]
  webRemovePutCode: number
  webRoleMenusAfterRemove: string[]
  webRoleSharedRemainingAfterRemove: string[]
  webRestorePutCode: number
  webRoleMenusAfterRestore: string[]
  webRoleSharedRestored: string[]
  webRoleRestoredExactly: boolean
  auditRemove: AuditRoleUpdate
  auditRestore: AuditRoleUpdate
  auditMobileLogin: AuditMobileLogin
  authzBefore: AuthzSummary
  authzAfterRemove: AuthzSummary
  authzAfterRestore: AuthzSummary
  mobileUserName: string
  mobileUserId: string
  mobileDeviceId: string
  mobileInitialSummary: string
  mobileInitialAreaCount: string
  mobileInitialAreaNames: string
  mobileInitialFeedbackCount: string
  mobileInitialFeedbackRoots: string
  mobileInitialVendorMasked: string
  mobileInitialVendorLength: string
  mobileInitialStsRegion: string
  mobileInitialStsId: string
  mobileInitialStsSecret: string
  mobileInitialStsPrefix: string
  mobileBaselineSummary: string
  mobileBaselineCodes: Record<string, number>
  mobileBaselineRefreshCodes: number[]
  mobileDeniedSummary: string
  mobileDeniedAreaError: string
  mobileDeniedFeedbackError: string
  mobileDeniedVendorError: string
  mobileDeniedStsError: string
  mobileDeniedAllError40105: boolean
  mobileDeniedCodes: Record<string, number>
  mobileDeniedRefreshCodes: number[]
  mobileDeniedCalls: NetCall[]
  mobileRestoredSummary: string
  mobileRestoredAreaCount: string
  mobileRestoredAreaNames: string
  mobileRestoredFeedbackCount: string
  mobileRestoredFeedbackRoots: string
  mobileRestoredVendorMasked: string
  mobileRestoredVendorLength: string
  mobileRestoredStsRegion: string
  mobileRestoredStsId: string
  mobileRestoredStsSecret: string
  mobileRestoredStsPrefix: string
  mobileRestoredCodes: Record<string, number>
  mobileRestoredRefreshCodes: number[]
  mobileRestoredCalls: NetCall[]
  mobileRestoredAuthzSnapshotShared: number | null
  stsRequestsBeforeFlow: number
  stsRequestsAfterFlow: number
  stsMockRequestsTotal: number
  stsMockRoleArn: string
  stsMockRoleSessionName: string
  stsPolicyVersion: string
  stsPolicyActions: string[]
  stsPolicyObjectResource: string
  stsPolicyListPrefixes: string[]
  stsPolicyOwnPrefix: boolean
  stsPolicyNoForeignPrefix: boolean
  stsCapturedAt: string
  userPrefix: string
  webRawBytes: number
  mobileRawBytes: number
}
const checks: S14Checks = {
  roleId: '',
  roleName: ROLE_NAME,
  webLoginUser: 'admin',
  webLoginMfaVerified: false,
  webRoleSharedPermissionsBefore: [],
  webRoleMenusBefore: [],
  webRemovePutCode: 0,
  webRoleMenusAfterRemove: [],
  webRoleSharedRemainingAfterRemove: [],
  webRestorePutCode: 0,
  webRoleMenusAfterRestore: [],
  webRoleSharedRestored: [],
  webRoleRestoredExactly: false,
  auditRemove: { ...emptyAudit },
  auditRestore: { ...emptyAudit },
  auditMobileLogin: { found: false, type: '', clientType: '', success: false, at: '' },
  authzBefore: { ...emptyAuthz },
  authzAfterRemove: { ...emptyAuthz },
  authzAfterRestore: { ...emptyAuthz },
  mobileUserName: '',
  mobileUserId: acct.userId,
  mobileDeviceId: '',
  mobileInitialSummary: '',
  mobileInitialAreaCount: '',
  mobileInitialAreaNames: '',
  mobileInitialFeedbackCount: '',
  mobileInitialFeedbackRoots: '',
  mobileInitialVendorMasked: '',
  mobileInitialVendorLength: '',
  mobileInitialStsRegion: '',
  mobileInitialStsId: '',
  mobileInitialStsSecret: '',
  mobileInitialStsPrefix: '',
  mobileBaselineSummary: '',
  mobileBaselineCodes: {},
  mobileBaselineRefreshCodes: [],
  mobileDeniedSummary: '',
  mobileDeniedAreaError: '',
  mobileDeniedFeedbackError: '',
  mobileDeniedVendorError: '',
  mobileDeniedStsError: '',
  mobileDeniedAllError40105: false,
  mobileDeniedCodes: {},
  mobileDeniedRefreshCodes: [],
  mobileDeniedCalls: [],
  mobileRestoredSummary: '',
  mobileRestoredAreaCount: '',
  mobileRestoredAreaNames: '',
  mobileRestoredFeedbackCount: '',
  mobileRestoredFeedbackRoots: '',
  mobileRestoredVendorMasked: '',
  mobileRestoredVendorLength: '',
  mobileRestoredStsRegion: '',
  mobileRestoredStsId: '',
  mobileRestoredStsSecret: '',
  mobileRestoredStsPrefix: '',
  mobileRestoredCodes: {},
  mobileRestoredRefreshCodes: [],
  mobileRestoredCalls: [],
  mobileRestoredAuthzSnapshotShared: null,
  stsRequestsBeforeFlow: 0,
  stsRequestsAfterFlow: 0,
  stsMockRequestsTotal: 0,
  stsMockRoleArn: '',
  stsMockRoleSessionName: '',
  stsPolicyVersion: '',
  stsPolicyActions: [],
  stsPolicyObjectResource: '',
  stsPolicyListPrefixes: [],
  stsPolicyOwnPrefix: false,
  stsPolicyNoForeignPrefix: false,
  stsCapturedAt: '',
  userPrefix: `u/${acct.userId}/`,
  webRawBytes: 0,
  mobileRawBytes: 0,
}

let roleId = ''
let originalMenuIds: string[] = []
let sharedMenuIds: string[] = []
let browser: Browser | null = null
let context: BrowserContext | null = null
let page: Page | null = null
let webDeviceId = ''
let mobileRecording: ChildProcess | null = null
let hadFailure = false
type Captured = ReturnType<typeof captureEnvelopes>
let captured: Captured | null = null
const network: { baseline: NetEntry[]; remove: NetEntry[]; restore: NetEntry[] } = {
  baseline: [],
  remove: [],
  restore: [],
}
function persistNetwork(): void {
  writeFileSync(path.join(OUT, 'network.json'), `${JSON.stringify(network, null, 2)}\n`)
}

async function loadRoleId(): Promise<string> {
  return withPg(async (pg) => {
    const { rows } = await pg.query<{ id: string }>(
      'SELECT id FROM sys_role WHERE role_name = $1',
      [ROLE_NAME],
    )
    if (rows[0]?.id === undefined) throw new Error(`角色不存在：${ROLE_NAME}`)
    return rows[0].id
  })
}
async function roleMenuRows(): Promise<
  Array<{ id: string; permission: string | null; name: string | null }>
> {
  return withPg(async (pg) => {
    const { rows } = await pg.query<{ id: string; permission: string | null; name: string | null }>(
      'SELECT m.id, m.permission, m.name FROM sys_role_menu rm JOIN sys_menu m ON m.id = rm.menu_id WHERE rm.role_id = $1 ORDER BY m.permission NULLS FIRST, m.name',
      [roleId],
    )
    return rows
  })
}
async function roleMenuLabels(): Promise<string[]> {
  const rows = await roleMenuRows()
  return rows.map((row) => row.permission ?? row.name ?? '')
}
async function auditRoleUpdate(sinceMs: number): Promise<AuditRoleUpdate> {
  const since = new Date(sinceMs).toISOString()
  return withPg(async (pg) => {
    const { rows } = await pg.query<{
      operated_at: Date
      request_data: { menus?: string[] } | null
      snapshot_before: { menus?: string[] } | null
      snapshot_after: { menus?: string[] } | null
    }>(
      "SELECT operated_at, request_data, snapshot_before, snapshot_after FROM sys_log_operate WHERE title = '角色' AND method = 'PUT' AND url = $1 AND operated_at >= $2 ORDER BY operated_at DESC LIMIT 1",
      [`/w/v1/system/role/${roleId}`, since],
    )
    const row = rows[0]
    if (row === undefined) return { ...emptyAudit }
    const countShared = (menus?: string[]) =>
      (menus ?? []).filter((id) => sharedMenuIds.includes(id)).length
    const request = row.request_data?.menus ?? []
    const before = row.snapshot_before?.menus ?? []
    const after = row.snapshot_after?.menus ?? []
    return {
      found: true,
      at: new Date(row.operated_at).toISOString(),
      requestShared: countShared(request),
      requestMenus: request.length,
      beforeShared: countShared(before),
      afterShared: countShared(after),
      beforeMenus: before.length,
      afterMenus: after.length,
    }
  })
}
async function auditMobileLogin(sinceMs: number): Promise<AuditMobileLogin> {
  const since = new Date(sinceMs).toISOString()
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const result = await withPg(async (pg) => {
      const { rows } = await pg.query<{
        type: string
        client_type: string
        success: boolean
        authenticated_at: Date | null
      }>(
        'SELECT type, client_type, success, authenticated_at FROM sys_log_auth WHERE user_name = $1 AND client_type = $2 AND authenticated_at >= $3 ORDER BY authenticated_at DESC LIMIT 1',
        [acct.userName, 'mobile-app', since],
      )
      return rows[0] ?? null
    })
    if (result !== null) {
      return {
        found: true,
        type: result.type,
        clientType: result.client_type,
        success: result.success,
        at: result.authenticated_at === null ? '' : new Date(result.authenticated_at).toISOString(),
      }
    }
    await sleep(500)
  }
  return { found: false, type: '', clientType: '', success: false, at: '' }
}
async function authzSummary(): Promise<AuthzSummary> {
  return withRedis(async (client) => {
    const roleCache = await readRolePermissionsCache(client, roleId)
    const snapshot = await readLatestUserAuthzSnapshot(client, acct.userId)
    const version = await readUserAuthzVersion(client, acct.userId)
    const permissions =
      snapshot !== null && Array.isArray(snapshot.value.permissions)
        ? snapshot.value.permissions
        : null
    const isShared = (permission: string) =>
      (SHARED_PERMISSIONS as readonly string[]).includes(permission)
    return {
      version,
      snapshotAv: snapshot?.value.av ?? null,
      snapshotPermissions: permissions === null ? null : permissions.length,
      snapshotShared: permissions === null ? null : permissions.filter(isShared).length,
      roleCachePermissions: roleCache === null ? null : roleCache.length,
      roleCacheShared: roleCache === null ? null : roleCache.filter(isShared).length,
    }
  })
}
async function waitForAuthz(
  predicate: (summary: AuthzSummary) => boolean,
  timeoutMs: number,
  label: string,
): Promise<AuthzSummary> {
  const started = Date.now()
  let last: AuthzSummary | null = null
  while (Date.now() - started < timeoutMs) {
    last = await authzSummary()
    if (predicate(last)) return last
    await sleep(350)
  }
  throw new Error(`timeout waiting for authz ${label}; last=${JSON.stringify(last)}`)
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

function permNode(web: Page, perm: string) {
  return web
    .locator('.w-drawer .w-tree-node-content__text')
    .filter({ hasText: perm })
    .first()
    .locator('xpath=ancestor::*[contains(@class,"w-tree-node--checkable")][1]')
}
async function isPermChecked(web: Page, perm: string): Promise<boolean> {
  const cls = (await permNode(web, perm).locator('.w-checkbox').first().getAttribute('class')) ?? ''
  return cls.includes('w-checkbox--checked')
}
async function expandSharedTree(web: Page): Promise<void> {
  const drawer = web.locator('.w-drawer')
  const label = (text: string) =>
    drawer.locator('.w-tree-node-content__text').filter({ hasText: text }).first()
  const switcher = (text: string) =>
    label(text)
      .locator('xpath=ancestor::*[contains(@class,"w-tree-node--checkable")][1]')
      .locator('.w-tree-node-switcher')
      .first()
  if ((await label('共享权限').count()) === 0) {
    await switcher('系统管理').click()
    await web.waitForTimeout(800)
  }
  if (
    (await drawer
      .locator('.w-tree-node-content__text')
      .filter({ hasText: 'app:shared:ali:sts' })
      .count()) === 0
  ) {
    await switcher('共享权限').click()
    await web.waitForTimeout(800)
  }
  for (const perm of SHARED_PERMISSIONS) {
    await expect(
      drawer.locator('.w-tree-node-content__text').filter({ hasText: perm }).first(),
      `共享权限节点不可见: ${perm}`,
    ).toBeVisible({ timeout: 10_000 })
  }
}
async function focusSharedTree(web: Page): Promise<void> {
  const first = web
    .locator('.w-drawer .w-tree-node-content__text')
    .filter({ hasText: 'app:shared:ali:sts' })
    .first()
  await first.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await web.waitForTimeout(350)
}
async function roleRow(web: Page) {
  return web.locator('tbody tr').filter({ hasText: ROLE_NAME }).first()
}
async function openRoleDrawer(web: Page): Promise<void> {
  const row = await roleRow(web)
  await row.locator('button').filter({ hasText: '编辑' }).first().click()
  await web.locator('.w-drawer').waitFor({ state: 'visible', timeout: 15_000 })
  await web.waitForTimeout(900)
  await expandSharedTree(web)
  await focusSharedTree(web)
}
async function toggleSharedPermissions(
  web: Page,
  mode: 'remove' | 'restore',
  onReady?: () => Promise<void>,
): Promise<void> {
  const wanted = mode === 'restore'
  for (const perm of SHARED_PERMISSIONS) {
    if ((await isPermChecked(web, perm)) === wanted) continue
    await permNode(web, perm).locator('.w-checkbox').first().click()
    await web.waitForTimeout(350)
    if ((await isPermChecked(web, perm)) !== wanted) {
      throw new Error(`切换共享权限失败：${perm} wanted=${wanted}`)
    }
  }
  await focusSharedTree(web)
  if (onReady !== undefined) await onReady()
}
async function saveRoleDrawer(web: Page, envelopes: Captured): Promise<number> {
  const from = envelopes.entries.length
  await web.locator('.w-drawer button').filter({ hasText: '确定' }).first().click()
  const hit = await waitForEnvelope(
    envelopes.entries,
    (entry) => entry.url.includes('/system/role') && entry.method === 'PUT',
    20_000,
    from,
  )
  await web.waitForTimeout(900)
  await expect(web.locator('.w-drawer'), '角色抽屉保存后未关闭').toBeHidden({ timeout: 15_000 })
  await web.waitForTimeout(600)
  return hit.code ?? 0
}

async function mobileLogin(userName: string, password: string): Promise<MobileUiState> {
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
  await typeIntoMobile('[data-testid=password-identifier]', userName, 'password-identifier')
  await typeIntoMobile('[data-testid=password-input]', password, 'password-input')
  await sleep(350)
  await tapMobile('[data-testid=password-login-submit]', 'password-login-submit')
  return waitForMobile(
    (state) => state.home || state.loginError !== '',
    45_000,
    'mobile login result',
  )
}

async function main(): Promise<void> {
  for (const dir of [WEB_RAW_DIR, MOBILE_RAW_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  roleId = await loadRoleId()
  checks.roleId = roleId
  const menuRows = await roleMenuRows()
  originalMenuIds = menuRows.map((row) => row.id)
  checks.webRoleMenusBefore = menuRows.map((row) => row.permission ?? row.name ?? '')
  sharedMenuIds = menuRows
    .filter((row) => row.permission !== null && row.permission.startsWith('app:shared:'))
    .map((row) => row.id)
  mark('run.start', {
    scenario: 'S14-shared-capabilities',
    role: ROLE_NAME,
    roleId,
    originalMenus: originalMenuIds.length,
    sharedMenus: sharedMenuIds.length,
    serial: SERIAL,
  })

  // ── 1. 手机 B：清数据重开，真实 OPAQUE 登录（app-user，无 TOTP）→ 打开共享能力页 ─────────
  await launchMobileFresh()
  const initial = await waitForMobile(
    (state) =>
      state.testids.includes('login-password-tab') || state.testids.includes('password-identifier'),
    30_000,
    'mobile login screen',
  )
  if (initial.loginError !== '') throw new Error(`登录页初始错误：${initial.loginError}`)
  let m = await mobileLogin(acct.userName, acct.password)
  if (!m.home) throw new Error(`手机 B 登录失败：${m.loginError}`)
  if (!m.deviceId) throw new Error('WebView localStorage 没有 WALNUT_MOBILE_APP_DEVICE_ID')
  checks.mobileDeviceId = m.deviceId
  await installNetworkTap()
  await waitForMobile((state) => state.home, 10_000, 'home settled')
  checks.mobileUserName = (await mobileState()).sessionUser
  checks.auditMobileLogin = await auditMobileLogin(scriptStart)
  mark('mobile.login.done', {
    user: acct.userName,
    deviceIdMasked: `${m.deviceId.slice(0, 10)}…`,
    sessionUser: checks.mobileUserName,
    auditLoginFound: checks.auditMobileLogin.found,
    auditLoginClientType: checks.auditMobileLogin.clientType,
  })
  await tapMobile('[data-testid=shared-entry]', 'shared-entry-preflight')
  m = await waitForMobile(
    (state) =>
      state.shared &&
      state.summary === '共享能力已加载（4/4）' &&
      state.areaCount !== '' &&
      state.vendorMasked !== '' &&
      state.stsPrefix !== '',
    60_000,
    'shared page initial load',
  )
  checks.mobileInitialSummary = m.summary
  checks.mobileInitialAreaCount = m.areaCount
  checks.mobileInitialAreaNames = m.areaNames
  checks.mobileInitialFeedbackCount = m.feedbackCount
  checks.mobileInitialFeedbackRoots = m.feedbackRoots
  checks.mobileInitialVendorMasked = m.vendorMasked
  checks.mobileInitialVendorLength = m.vendorLength
  checks.mobileInitialStsRegion = m.stsRegion
  checks.mobileInitialStsId = m.stsId
  checks.mobileInitialStsSecret = m.stsSecret
  checks.mobileInitialStsPrefix = m.stsPrefix
  mark('mobile.shared.preflight.loaded', {
    summary: m.summary,
    areaCount: m.areaCount,
    feedbackCount: m.feedbackCount,
    vendorMasked: m.vendorMasked,
    stsRegion: m.stsRegion,
    stsPrefix: m.stsPrefix,
  })
  checks.stsRequestsBeforeFlow = readMockCapture().requests.length

  // ── 2. Web root A：角色管理 → 搜索 app-user → 编辑抽屉 → 展开共享权限（4 项已勾选）────────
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
  const login = await loginViaUI(web)
  checks.webLoginMfaVerified = login.mfaVerified
  webDeviceId = await resolveDeviceId(web)
  mark('web.login.done', {
    user: checks.webLoginUser,
    mfaVerified: login.mfaVerified,
    capSolved: login.capSolved,
    deviceIdMasked: `${webDeviceId.slice(0, 6)}…`,
  })
  captured = captureEnvelopes(web)
  await navigateInApp(web, '/system/role')
  await web.waitForTimeout(1500)
  await web.locator('form input').first().fill(ROLE_NAME)
  await web.locator('[data-testid=table-query-search]').first().click()
  await web.waitForTimeout(1300)
  await expect(await roleRow(web), '搜索后 app-user 行不可见').toBeVisible({ timeout: 20_000 })
  await openRoleDrawer(web)
  const checkedBefore: string[] = []
  for (const perm of SHARED_PERMISSIONS) {
    if (await isPermChecked(web, perm)) checkedBefore.push(perm)
  }
  checks.webRoleSharedPermissionsBefore = checkedBefore
  if (checkedBefore.length !== SHARED_PERMISSIONS.length) {
    throw new Error(`前置失败：app-user 共享权限未全部勾选：${JSON.stringify(checkedBefore)}`)
  }
  checks.authzBefore = await waitForAuthz(
    (summary) => summary.snapshotShared === 4 && summary.roleCacheShared === 4,
    15_000,
    'before flow (4 shared permissions)',
  )
  mark('web.role.page', {
    role: ROLE_NAME,
    checked: checkedBefore,
    menus: checks.webRoleMenusBefore.length,
    authzVersion: checks.authzBefore.version,
    snapshotShared: checks.authzBefore.snapshotShared,
    roleCacheShared: checks.authzBefore.roleCacheShared,
  })
  await web.waitForTimeout(500)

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
  await sleep(500)
  await shotWeb(web, '01-web-role-shared-checked')
  await shotMobile('01-mobile-shared-loaded')

  // ── 4. 手机刷新基线：4 项 20000（vendor keys / STS 走设备 RSA 解密）──────────────────
  await resetNetworkTap()
  await tapMobile('[data-testid=shared-refresh]', 'baseline-refresh')
  const baselineCodes: Record<string, number> = {}
  for (const pathName of SHARED_GET_PATHS) {
    const hit = await waitForNetEntry(
      (entry) =>
        apiPath(entry.url) === pathName && entry.method === 'GET' && (entry.code ?? 0) === 20000,
      30_000,
      `baseline ${pathName} 20000`,
    )
    baselineCodes[pathName] = hit.code ?? 0
  }
  m = await waitForMobile(
    (state) => state.summary === '共享能力已加载（4/4）' && state.areaCount !== '',
    20_000,
    'baseline refresh loaded',
  )
  network.baseline = await readNetworkTap()
  persistNetwork()
  checks.mobileBaselineSummary = m.summary
  checks.mobileBaselineCodes = baselineCodes
  checks.mobileBaselineRefreshCodes = network.baseline
    .filter((entry) => apiPath(entry.url) === '/auth/refresh')
    .map((entry) => entry.code ?? 0)
  mark('mobile.baseline.refresh.ok', {
    codes: baselineCodes,
    refreshCodes: checks.mobileBaselineRefreshCodes,
  })

  // ── 5. A 取消勾选 4 个共享权限点 → 保存（PUT 20000）→ DB 权限移除 ─────────────────────
  await toggleSharedPermissions(web, 'remove', async () => {
    await shotWeb(web, '02-web-shared-unchecked')
  })
  const removeSaveStarted = Date.now()
  checks.webRemovePutCode = await saveRoleDrawer(web, captured)
  const menusAfterRemove = await roleMenuLabels()
  checks.webRoleMenusAfterRemove = menusAfterRemove
  checks.webRoleSharedRemainingAfterRemove = menusAfterRemove.filter((label) =>
    label.startsWith('app:shared:'),
  )
  checks.auditRemove = await auditRoleUpdate(removeSaveStarted - 2000)
  mark('web.shared.removed', {
    putCode: checks.webRemovePutCode,
    menus: menusAfterRemove.length,
    sharedRemaining: checks.webRoleSharedRemainingAfterRemove.length,
    audit: checks.auditRemove,
  })
  if (checks.webRemovePutCode !== 20000 || checks.webRoleSharedRemainingAfterRemove.length !== 0) {
    throw new Error(
      `移除共享权限失败：PUT=${checks.webRemovePutCode} remaining=${JSON.stringify(checks.webRoleSharedRemainingAfterRemove)}`,
    )
  }
  await shotWeb(web, '03-web-role-saved-removed')

  // ── 6. 手机刷新 → 4 项 40105（首次 40120→refresh→重放 40105）；权限快照变为 0 ──────────
  await resetNetworkTap()
  await tapMobile('[data-testid=shared-refresh]', 'refresh-after-remove')
  const deniedCodes: Record<string, number> = {}
  for (const pathName of SHARED_GET_PATHS) {
    const hit = await waitForNetEntry(
      (entry) =>
        apiPath(entry.url) === pathName && entry.method === 'GET' && (entry.code ?? 0) === 40105,
      40_000,
      `denied ${pathName} 40105`,
    )
    deniedCodes[pathName] = hit.code ?? 0
  }
  m = await waitForMobile(
    (state) =>
      state.shared &&
      state.summary === '全部共享能力被拒绝（4 项）' &&
      [state.areaError, state.feedbackError, state.vendorError, state.stsError].every((text) =>
        text.includes('40105'),
      ),
    30_000,
    'all shared denied',
  )
  network.remove = await readNetworkTap()
  persistNetwork()
  checks.mobileDeniedSummary = m.summary
  checks.mobileDeniedAreaError = m.areaError
  checks.mobileDeniedFeedbackError = m.feedbackError
  checks.mobileDeniedVendorError = m.vendorError
  checks.mobileDeniedStsError = m.stsError
  checks.mobileDeniedCodes = deniedCodes
  checks.mobileDeniedRefreshCodes = network.remove
    .filter((entry) => apiPath(entry.url) === '/auth/refresh')
    .map((entry) => entry.code ?? 0)
  checks.mobileDeniedCalls = summarizeNetCalls(network.remove)
  checks.mobileDeniedAllError40105 = [
    m.areaError,
    m.feedbackError,
    m.vendorError,
    m.stsError,
  ].every((text) => text.includes('40105'))
  checks.authzAfterRemove = await waitForAuthz(
    (summary) =>
      summary.snapshotShared === 0 &&
      (summary.roleCacheShared === null || summary.roleCacheShared === 0),
    15_000,
    'after removal (0 shared permissions)',
  )
  mark('mobile.shared.denied', {
    summary: m.summary,
    codes: deniedCodes,
    refreshCodes: checks.mobileDeniedRefreshCodes,
    calls: checks.mobileDeniedCalls.map((call) => `${call.method} ${call.path}=${call.code}`),
    authzSnapshotShared: checks.authzAfterRemove.snapshotShared,
    authzRoleCacheShared: checks.authzAfterRemove.roleCacheShared,
    authzVersion: checks.authzAfterRemove.version,
  })
  if (
    Object.values(deniedCodes).some((code) => code !== 40105) ||
    !checks.mobileDeniedAllError40105
  ) {
    throw new Error(`移除共享权限后手机未全部 40105：${JSON.stringify(deniedCodes)}`)
  }
  await sleep(700)
  await shotMobile('02-mobile-shared-denied')

  // ── 7. A 重新打开抽屉、勾选 4 个共享权限点 → 保存（PUT 20000）→ DB 权限恢复 ────────────
  await openRoleDrawer(web)
  await toggleSharedPermissions(web, 'restore', async () => {
    await shotWeb(web, '05-web-shared-rechecked')
  })
  const restoreSaveStarted = Date.now()
  checks.webRestorePutCode = await saveRoleDrawer(web, captured)
  const menusAfterRestore = await roleMenuLabels()
  checks.webRoleMenusAfterRestore = menusAfterRestore
  checks.webRoleSharedRestored = menusAfterRestore.filter((label) =>
    label.startsWith('app:shared:'),
  )
  checks.webRoleRestoredExactly =
    JSON.stringify([...menusAfterRestore].sort()) ===
    JSON.stringify([...checks.webRoleMenusBefore].sort())
  checks.auditRestore = await auditRoleUpdate(restoreSaveStarted - 2000)
  mark('web.shared.restored', {
    putCode: checks.webRestorePutCode,
    menus: menusAfterRestore.length,
    sharedRestored: checks.webRoleSharedRestored.length,
    restoredExactly: checks.webRoleRestoredExactly,
    audit: checks.auditRestore,
  })
  if (checks.webRestorePutCode !== 20000 || checks.webRoleSharedRestored.length !== 4) {
    throw new Error(
      `恢复共享权限失败：PUT=${checks.webRestorePutCode} restored=${JSON.stringify(checks.webRoleSharedRestored)}`,
    )
  }
  await shotWeb(web, '06-web-role-saved-restored')

  // ── 8. 手机刷新 → 4 项 20000；数据恢复；STS 替身捕获的 Policy 仅本人前缀 ───────────────
  await resetNetworkTap()
  await tapMobile('[data-testid=shared-refresh]', 'refresh-after-restore')
  const restoredCodes: Record<string, number> = {}
  for (const pathName of SHARED_GET_PATHS) {
    const hit = await waitForNetEntry(
      (entry) =>
        apiPath(entry.url) === pathName && entry.method === 'GET' && (entry.code ?? 0) === 20000,
      40_000,
      `restored ${pathName} 20000`,
    )
    restoredCodes[pathName] = hit.code ?? 0
  }
  m = await waitForMobile(
    (state) =>
      state.summary === '共享能力已加载（4/4）' &&
      state.areaCount !== '' &&
      state.feedbackCount !== '' &&
      state.vendorMasked !== '' &&
      state.stsPrefix !== '',
    30_000,
    'all shared restored',
  )
  network.restore = await readNetworkTap()
  persistNetwork()
  checks.mobileRestoredSummary = m.summary
  checks.mobileRestoredAreaCount = m.areaCount
  checks.mobileRestoredAreaNames = m.areaNames
  checks.mobileRestoredFeedbackCount = m.feedbackCount
  checks.mobileRestoredFeedbackRoots = m.feedbackRoots
  checks.mobileRestoredVendorMasked = m.vendorMasked
  checks.mobileRestoredVendorLength = m.vendorLength
  checks.mobileRestoredStsRegion = m.stsRegion
  checks.mobileRestoredStsId = m.stsId
  checks.mobileRestoredStsSecret = m.stsSecret
  checks.mobileRestoredStsPrefix = m.stsPrefix
  checks.mobileRestoredCodes = restoredCodes
  checks.mobileRestoredRefreshCodes = network.restore
    .filter((entry) => apiPath(entry.url) === '/auth/refresh')
    .map((entry) => entry.code ?? 0)
  checks.mobileRestoredCalls = summarizeNetCalls(network.restore)
  checks.authzAfterRestore = await waitForAuthz(
    (summary) => summary.snapshotShared === 4 && summary.roleCacheShared === 4,
    15_000,
    'after restore (4 shared permissions)',
  )
  checks.mobileRestoredAuthzSnapshotShared = checks.authzAfterRestore.snapshotShared

  const mockCapture = readMockCapture()
  checks.stsRequestsAfterFlow = mockCapture.requests.length
  checks.stsMockRequestsTotal = mockCapture.requests.length
  const latestSts = mockCapture.requests[mockCapture.requests.length - 1]
  const policy = (latestSts?.policyParsed ?? null) as StsPolicy | null
  const statements = Array.isArray(policy?.Statement) ? policy.Statement : []
  const allResources = statements.flatMap((statement) => statement.Resource ?? [])
  const allPrefixes = statements.flatMap(
    (statement) => statement.Condition?.StringLike?.['oss:Prefix'] ?? [],
  )
  const objectStatement =
    statements.find((statement) => (statement.Action ?? []).includes('oss:GetObject')) ?? null
  const listStatement =
    statements.find((statement) => (statement.Action ?? []).includes('oss:ListObjects')) ?? null
  const listPrefixes = listStatement?.Condition?.StringLike?.['oss:Prefix'] ?? []
  const userId = acct.userId
  const expectedObjectResource = `acs:oss:*:*:walnut-s14-bucket/u/${userId}/*`
  const expectedListPrefixes = [`u/${userId}/`, `u/${userId}/*`]
  const noForeignPrefix = [...allResources, ...allPrefixes].every((value) => {
    const matched = /u\/([0-9a-f-]{36})/.exec(value)
    return matched === null || matched[1] === userId
  })
  checks.stsMockRoleArn = latestSts?.roleArn ?? ''
  checks.stsMockRoleSessionName = latestSts?.roleSessionName ?? ''
  checks.stsPolicyVersion = policy?.Version ?? ''
  checks.stsPolicyActions = objectStatement?.Action ?? []
  checks.stsPolicyObjectResource = objectStatement?.Resource?.[0] ?? ''
  checks.stsPolicyListPrefixes = listPrefixes
  checks.stsPolicyNoForeignPrefix = noForeignPrefix
  checks.stsPolicyOwnPrefix =
    checks.stsPolicyObjectResource === expectedObjectResource &&
    listPrefixes.length === expectedListPrefixes.length &&
    [...listPrefixes]
      .sort()
      .every((value, index) => value === [...expectedListPrefixes].sort()[index]) &&
    noForeignPrefix
  checks.stsCapturedAt = mockCapture.capturedAt
  writeFileSync(
    path.join(OUT, 'sts-evidence.json'),
    `${JSON.stringify(
      {
        capturedAt: mockCapture.capturedAt,
        requestCount: mockCapture.requests.length,
        latest: {
          receivedAt: latestSts?.receivedAt ?? '',
          method: latestSts?.method ?? '',
          path: latestSts?.path ?? '',
          contentType: latestSts?.contentType ?? '',
          keys: latestSts?.keys ?? [],
          roleArn: latestSts?.roleArn ?? '',
          roleSessionName: latestSts?.roleSessionName ?? '',
          policyParsed: latestSts?.policyParsed ?? null,
          headerNames: latestSts?.headerNames ?? [],
        },
        expected: {
          userPrefix: checks.userPrefix,
          objectResource: expectedObjectResource,
          listPrefixes: expectedListPrefixes,
        },
        verdict: {
          ownPrefix: checks.stsPolicyOwnPrefix,
          noForeignPrefix,
          actions: checks.stsPolicyActions,
        },
      },
      null,
      2,
    )}\n`,
  )
  mark('mobile.shared.restored', {
    summary: m.summary,
    codes: restoredCodes,
    refreshCodes: checks.mobileRestoredRefreshCodes,
    areaCount: m.areaCount,
    feedbackCount: m.feedbackCount,
    vendorMasked: m.vendorMasked,
    stsRegion: m.stsRegion,
    stsPrefix: m.stsPrefix,
    authzSnapshotShared: checks.authzAfterRestore.snapshotShared,
    stsMockDelta: checks.stsRequestsAfterFlow - checks.stsRequestsBeforeFlow,
    stsPolicyOwnPrefix: checks.stsPolicyOwnPrefix,
  })
  if (
    Object.values(restoredCodes).some((code) => code !== 20000) ||
    !checks.stsPolicyOwnPrefix ||
    checks.mobileRestoredStsPrefix !== checks.userPrefix
  ) {
    throw new Error(
      `恢复后校验失败：codes=${JSON.stringify(restoredCodes)} stsOwnPrefix=${checks.stsPolicyOwnPrefix} prefix=${checks.mobileRestoredStsPrefix}`,
    )
  }
  if (checks.stsRequestsAfterFlow - checks.stsRequestsBeforeFlow !== 2) {
    throw new Error(
      `STS 替身调用次数异常：before=${checks.stsRequestsBeforeFlow} after=${checks.stsRequestsAfterFlow}（应为 2：基线 + 恢复）`,
    )
  }
  await sleep(800)
  await shotMobile('03-mobile-shared-restored')
  await shotWeb(web, '07-web-role-restored-list')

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
}
function cleanupHandles(): CleanupHandles {
  return { browser, context, page, mobileRecording, cdp, webDeviceId }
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
          rmSync(rawPath, { force: true })
        } catch {
          /* keep existing */
        }
      }
      checks.webRawBytes = existsSync(targetVideo) ? statSync(targetVideo).size : 0
    }
    mark('web.record.stop', { bytes: checks.webRawBytes })
  }
  if (handles.browser) await handles.browser.close().catch(() => undefined)
  // 失败兜底：确保 app-user 恢复 4 个共享权限点与原始菜单集合（真实 root API → 版本 bump）
  try {
    if (roleId !== '') {
      const currentRows = await roleMenuRows()
      const currentIds = currentRows.map((row) => row.id)
      const sameSet =
        currentIds.length === originalMenuIds.length &&
        currentIds.every((id) => originalMenuIds.includes(id))
      if (!sameSet && originalMenuIds.length > 0) {
        const root = await (await import('../../lib/protocol/root-client.ts')).rootClient()
        await root.root('PUT', `/system/role/${roleId}`, { menus: originalMenuIds })
        mark('recovery.role-menus-restored-exact', {
          from: currentRows.length,
          to: originalMenuIds.length,
        })
      }
    }
  } catch (error) {
    mark('recovery.role-menus-restored.failed', {
      error: error instanceof Error ? error.message : String(error),
    })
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
      handles.cdp.close()
    } catch {
      /* ignore */
    }
  }
  await flushTrackedDevices()
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        ok: !hadFailure,
        scenario: 'S14-shared-capabilities',
        startedAt: new Date(scriptStart).toISOString(),
        finishedAt: new Date().toISOString(),
        role: { id: roleId, name: ROLE_NAME },
        accountB: { userName: acct.userName, userId: acct.userId },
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
          runtime: 'Android AVD 模拟器（非真机）· 账号 B（app-user）',
        },
        sts: {
          mock: 'https://127.0.0.1:18080（隔离替身，非真实阿里云 STS）',
          capture: 's14-mock/sts-captured.json',
          evidence: 'sts-evidence.json',
        },
        events: 'events.json',
        network: 'network.json',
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
