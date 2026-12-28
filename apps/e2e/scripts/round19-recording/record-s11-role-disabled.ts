/**
 * Round19 S11：角色停用/无角色的准入与恢复（真实联动）。
 * 左 Web root A 在角色管理停用/恢复唯一角色 R（app-user 权限副本）；右 Android AVD 账号 B
 * 停用后点资料 → GET 40120 → refresh 40104（RT 仍 active、会话保留）→ 首页仍登录；恢复后
 * 再点资料 → 40120 → refresh 20000 → GET 20000 资料恢复。变体：无角色 B2 真实登录 → 40103。
 * 角色停用不是会话终态（与既有 role-mode-matrix / data-scope-matrix 测试一致）。
 * 前置：default E2E 后端 3001、静态代理 4173、AVD；先运行 gitignored setup-s11-fixtures.ts。
 * 运行：node apps/e2e/scripts/round19-recording/record-s11-role-disabled.ts
 * LINK: verification-artifacts/round19/recording/SCENARIO-LIST.md（S11）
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
import { rootClient } from '../../lib/protocol/root-client.ts'
import { SIGN_USER_AGENT } from '../../lib/protocol/sign.ts'
import { deleteDeviceScopedKeys, deleteRiskDeviceState, withRedis } from '../../lib/redis.ts'
import { captureEnvelopes, loginViaUI, navigateInApp, waitForEnvelope } from '../../lib/ui.ts'
import { WEB_ORIGIN } from '../../scripts/env.ts'
import { installRecordingRedaction } from './redaction.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s11-role-disabled')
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
const REMOTE_RECORDING = '/sdcard/r19-s11-role-disabled.mp4'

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
  login: boolean
  loginError: string
  profileError: string
  sessionUser: string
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
    profileError: (document.querySelector('[data-testid=profile-error]')?.textContent || '').trim(),
    sessionUser: (document.querySelector('[data-testid=session-user]')?.textContent || '').trim(),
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
    if (window.__s11Tap) return true
    const orig = window.fetch.bind(window)
    window.__s11Net = []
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
          window.__s11Net.push({
            at: Date.now(), method, url, status: resp.status,
            code: j && typeof j.code === 'number' ? j.code : null,
            msg: j && typeof j.msg === 'string' ? j.msg : '',
          })
          if (window.__s11Net.length > 160) window.__s11Net.shift()
        }).catch(() => {})
      }
      return resp
    }
    window.__s11Tap = true
    return true
  })()`)
}
async function resetNetworkTap(): Promise<void> {
  if (cdp === null) return
  await cdp.evaluate('window.__s11Net = []')
}
async function readNetworkTap(): Promise<NetEntry[]> {
  if (cdp === null) return []
  return cdp.evaluate<NetEntry[]>('window.__s11Net || []')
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

interface StoredAccount {
  userName: string
  password: string
  userId: string
  roleId: string
  roleName?: string
}
const accounts = JSON.parse(
  readFileSync(path.join(REPO, 'verification-artifacts/round19/recording/accounts.json'), 'utf8'),
) as { s11b: StoredAccount; s11b2: StoredAccount }
const acctB = accounts.s11b
const acctB2 = accounts.s11b2
const roleId = acctB.roleId
const roleName = acctB.roleName ?? ''
const evidence = (() => {
  try {
    return JSON.parse(readFileSync(path.join(OUT, 'role-toggle-evidence.json'), 'utf8')) as {
      calls?: { rolelessLogin?: { code?: number; msg?: string } }
    }
  } catch {
    return null
  }
})()

async function roleStatus(): Promise<boolean | null> {
  return withPg(async (pg) => {
    const { rows } = await pg.query<{ status: boolean }>(
      'SELECT status FROM sys_role WHERE id = $1',
      [roleId],
    )
    return rows[0]?.status ?? null
  })
}
async function activeMobileRts(userId: string): Promise<string[]> {
  return withPg(async (pg) => {
    const { rows } = await pg.query<{ id: string }>(
      "SELECT id FROM auth_refresh_token WHERE user_id = $1 AND client_type = 'mobile-app' AND revoked = false ORDER BY created_at",
      [userId],
    )
    return rows.map((row) => row.id)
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

interface S11Checks {
  roleName: string
  roleId: string
  roleIsAppUserClone: boolean
  rolelessLoginProbeCode: number
  webLoginUser: string
  webLoginMfaVerified: boolean
  webRoleStatusBefore: boolean
  webRoleRowBefore: string
  webDisablePutCode: number
  webRoleStatusAfterDisable: boolean
  webRoleRowAfterDisable: string
  mobileUserName: string
  mobileDeviceId: string
  mobileProfileDeniedSeen: boolean
  mobileProfileDeniedErrorText: string
  mobileProfileDeniedCode: number
  mobileProfileRefreshCode: number
  mobileProfileRefreshMsg: string
  mobileRtBeforeDisable: number
  mobileRtAfterDisable: number
  mobileRtIdsUnchangedAfterDisable: boolean
  mobileHomeAfterDenied: boolean
  mobileHomeStillLoggedIn: boolean
  webEnablePutCode: number
  webRoleStatusAfterEnable: boolean
  webRoleRowAfterEnable: string
  mobileRetryStaleCode: number
  mobileRetryRefreshCode: number
  mobileRetryProfileCode: number
  mobileProfileRecovered: boolean
  mobileRtAfterRecovery: number
  mobileRtIdRotated: boolean
  mobileLogoutOk: boolean
  mobileRolelessLoginCode: number
  mobileRolelessLoginErrorText: string
  mobileRolelessLoginRejected: boolean
  webRawBytes: number
  mobileRawBytes: number
}
const checks: S11Checks = {
  roleName,
  roleId,
  roleIsAppUserClone: true,
  rolelessLoginProbeCode: evidence?.calls?.rolelessLogin?.code ?? 0,
  webLoginUser: 'admin',
  webLoginMfaVerified: false,
  webRoleStatusBefore: false,
  webRoleRowBefore: '',
  webDisablePutCode: 0,
  webRoleStatusAfterDisable: true,
  webRoleRowAfterDisable: '',
  mobileUserName: '',
  mobileDeviceId: '',
  mobileProfileDeniedSeen: false,
  mobileProfileDeniedErrorText: '',
  mobileProfileDeniedCode: 0,
  mobileProfileRefreshCode: 0,
  mobileProfileRefreshMsg: '',
  mobileRtBeforeDisable: 0,
  mobileRtAfterDisable: 0,
  mobileRtIdsUnchangedAfterDisable: false,
  mobileHomeAfterDenied: false,
  mobileHomeStillLoggedIn: false,
  webEnablePutCode: 0,
  webRoleStatusAfterEnable: false,
  webRoleRowAfterEnable: '',
  mobileRetryStaleCode: 0,
  mobileRetryRefreshCode: 0,
  mobileRetryProfileCode: 0,
  mobileProfileRecovered: false,
  mobileRtAfterRecovery: 0,
  mobileRtIdRotated: false,
  mobileLogoutOk: false,
  mobileRolelessLoginCode: 0,
  mobileRolelessLoginErrorText: '',
  mobileRolelessLoginRejected: false,
  webRawBytes: 0,
  mobileRawBytes: 0,
}

let browser: Browser | null = null
let context: BrowserContext | null = null
let page: Page | null = null
let webDeviceId = ''
let mobileRecording: ChildProcess | null = null
let hadFailure = false
type Captured = ReturnType<typeof captureEnvelopes>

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

async function roleRowText(web: Page): Promise<string> {
  const row = web.locator('tbody tr').filter({ hasText: roleName }).first()
  return ((await row.textContent()) ?? '').replace(/\s+/g, ' ')
}

async function setRoleStatus(
  web: Page,
  captured: Captured,
  label: '启用' | '禁用',
  onSelected?: () => Promise<void>,
): Promise<number> {
  const row = web.locator('tbody tr').filter({ hasText: roleName }).first()
  await row.locator('button').filter({ hasText: '编辑' }).first().click()
  await web.locator('.w-drawer').waitFor({ state: 'visible', timeout: 15_000 })
  await web.waitForTimeout(1000)
  const radio = web.locator('.w-drawer .w-radio-button').filter({ hasText: label }).first()
  const cls = (await radio.getAttribute('class')) ?? ''
  if (!cls.includes('w-radio-button--checked')) {
    await radio.click()
    await web.waitForTimeout(450)
  }
  if (onSelected) await onSelected()
  const from = captured.entries.length
  await web.locator('.w-drawer button').filter({ hasText: '确定' }).first().click()
  const hit = await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.includes('/system/role') && entry.method === 'PUT',
    20_000,
    from,
  )
  await web.waitForTimeout(900)
  await expect(web.locator('.w-drawer'), '角色抽屉保存后未关闭').toBeHidden({ timeout: 15_000 })
  await web.waitForTimeout(600)
  return hit.code ?? 0
}

async function main(): Promise<void> {
  for (const dir of [WEB_RAW_DIR, MOBILE_RAW_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  mark('run.start', {
    scenario: 'S11-role-disabled',
    role: roleName,
    adb: ADB,
    serial: SERIAL,
  })

  // ── 1. 手机 B：清数据重开，真实 OPAQUE 登录（仅角色 R、无 TOTP）→ 首页/资料 preflight ──
  await launchMobileFresh()
  const initial = await waitForMobile(
    (state) =>
      state.testids.includes('login-password-tab') || state.testids.includes('password-identifier'),
    30_000,
    'mobile login screen',
  )
  if (initial.loginError !== '') throw new Error(`登录页初始错误：${initial.loginError}`)
  let m = await mobileLogin(acctB.userName, acctB.password)
  if (!m.home) throw new Error(`手机 B 登录失败：${m.loginError}`)
  if (!m.deviceId) throw new Error('WebView localStorage 没有 WALNUT_MOBILE_APP_DEVICE_ID')
  checks.mobileDeviceId = m.deviceId
  await installNetworkTap()
  await waitForMobile((state) => state.home, 10_000, 'home settled')
  checks.mobileUserName = (await mobileState()).sessionUser
  const rtBefore = await activeMobileRts(acctB.userId)
  checks.mobileRtBeforeDisable = rtBefore.length
  mark('mobile.login.done', {
    user: acctB.userName,
    deviceIdMasked: `${m.deviceId.slice(0, 10)}…`,
    sessionUser: checks.mobileUserName,
    rtActive: rtBefore.length,
  })
  await tapMobile('[data-testid=profile-entry]', 'preflight-profile-entry')
  m = await waitForMobile((state) => state.profile || state.login, 20_000, 'preflight profile')
  if (!m.profile) throw new Error('前置失败：手机 B 资料页不可用')
  await tapMobile('[aria-label="返回首页"]', 'preflight-profile-back')
  await waitForMobile((state) => state.home, 12_000, 'home after preflight')
  mark('mobile.session.preflight.ok', { userName: checks.mobileUserName })
  await sleep(400)

  // ── 2. Web root A：角色管理 → 搜索角色 R → 行状态「启用」 ────────────────────────────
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
  const captured = captureEnvelopes(web)
  await navigateInApp(web, '/system/role')
  await web.waitForTimeout(1500)
  await web.locator('form input').first().fill(roleName)
  await web.locator('[data-testid=table-query-search]').first().click()
  await web.waitForTimeout(1300)
  const row = web.locator('tbody tr').filter({ hasText: roleName }).first()
  await expect(row, '搜索后角色 R 行不可见').toBeVisible({ timeout: 20_000 })
  checks.webRoleRowBefore = await roleRowText(web)
  checks.webRoleStatusBefore = (await roleStatus()) === true
  mark('web.role.page', {
    role: roleName,
    row: checks.webRoleRowBefore.slice(0, 120),
    dbStatus: checks.webRoleStatusBefore,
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
  await shotWeb(web, '01-web-role-list-enabled')

  // ── 4. A 停用角色 R（编辑抽屉 → 禁用 → 确定 PUT 20000）────────────────────────────────
  checks.webDisablePutCode = await setRoleStatus(web, captured, '禁用', async () => {
    await shotWeb(web, '02-web-role-disable-selected')
  })
  checks.webRoleStatusAfterDisable = (await roleStatus()) === true
  checks.webRoleRowAfterDisable = await roleRowText(web)
  mark('web.role.disabled', {
    putCode: checks.webDisablePutCode,
    dbStatus: checks.webRoleStatusAfterDisable,
    row: checks.webRoleRowAfterDisable.slice(0, 120),
  })
  if (checks.webDisablePutCode !== 20000 || checks.webRoleStatusAfterDisable) {
    throw new Error(`停用角色失败：PUT=${checks.webDisablePutCode}`)
  }
  await shotWeb(web, '03-web-role-list-disabled')

  // ── 5. 手机 B：点个人资料 → 40120 → refresh 40104（RT 仍 active、会话保留、不强制登出）──
  await resetNetworkTap()
  await tapMobile('[data-testid=profile-entry]', 'profile-entry-disabled')
  const deniedGet = await waitForNetEntry(
    (entry) => apiPath(entry.url) === '/system/user/me/profile' && entry.method === 'GET',
    20_000,
    'profile GET after role disabled',
  )
  const deniedRefresh = await waitForNetEntry(
    (entry) => apiPath(entry.url) === '/auth/refresh' && entry.method === 'POST',
    20_000,
    'refresh after role disabled',
  )
  checks.mobileProfileDeniedCode = deniedGet.code ?? 0
  checks.mobileProfileRefreshCode = deniedRefresh.code ?? 0
  checks.mobileProfileRefreshMsg = (deniedRefresh.msg ?? '').slice(0, 120)
  const deniedState = await waitForMobile(
    (state) => state.profileError !== '' || state.login,
    20_000,
    'profile error after role disabled',
  )
  if (!deniedState.profile) throw new Error(`停用后手机未停留资料页：${deniedState.hash}`)
  checks.mobileProfileDeniedSeen = deniedState.profile
  checks.mobileProfileDeniedErrorText = deniedState.profileError.slice(0, 120)
  mark('mobile.profile.denied', {
    getCode: checks.mobileProfileDeniedCode,
    refreshCode: checks.mobileProfileRefreshCode,
    refreshMsg: checks.mobileProfileRefreshMsg,
    uiError: checks.mobileProfileDeniedErrorText,
    hash: deniedState.hash,
  })
  if (
    checks.mobileProfileDeniedCode !== 40120 ||
    checks.mobileProfileRefreshCode !== 40104 ||
    checks.mobileProfileDeniedErrorText === ''
  ) {
    throw new Error(
      `停用后手机未按预期拒绝：GET=${checks.mobileProfileDeniedCode} refresh=${checks.mobileProfileRefreshCode} ui=${checks.mobileProfileDeniedErrorText}`,
    )
  }
  await sleep(700)
  await shotMobile('02-mobile-profile-denied')
  const rtAfterDisable = await activeMobileRts(acctB.userId)
  checks.mobileRtAfterDisable = rtAfterDisable.length
  checks.mobileRtIdsUnchangedAfterDisable =
    rtBefore.length === rtAfterDisable.length && rtBefore.every((id, i) => id === rtAfterDisable[i])
  mark('db.rt.after.disable', {
    active: rtAfterDisable.length,
    idsUnchanged: checks.mobileRtIdsUnchangedAfterDisable,
  })
  if (!checks.mobileRtIdsUnchangedAfterDisable) {
    throw new Error('角色停用后 mobile-app RT 发生变化/被撤销')
  }
  await tapMobile('[aria-label="返回首页"]', 'back-home-after-denied')
  m = await waitForMobile((state) => state.home, 20_000, 'home after denied')
  checks.mobileHomeAfterDenied = m.home
  checks.mobileHomeStillLoggedIn = m.sessionUser === checks.mobileUserName
  mark('mobile.home.after.denied', {
    sessionUser: m.sessionUser,
    stillLoggedIn: checks.mobileHomeStillLoggedIn,
  })
  if (!checks.mobileHomeStillLoggedIn) throw new Error('停用后手机会话未保留/用户名变化')
  await sleep(900)
  await shotMobile('03-mobile-home-still-logged-in')

  // ── 6. A 恢复角色 R（编辑抽屉 → 启用 → 确定 PUT 20000）────────────────────────────────
  checks.webEnablePutCode = await setRoleStatus(web, captured, '启用', async () => {
    await shotWeb(web, '04-web-role-enable-selected')
  })
  checks.webRoleStatusAfterEnable = (await roleStatus()) === true
  checks.webRoleRowAfterEnable = await roleRowText(web)
  mark('web.role.enabled', {
    putCode: checks.webEnablePutCode,
    dbStatus: checks.webRoleStatusAfterEnable,
    row: checks.webRoleRowAfterEnable.slice(0, 120),
  })
  if (checks.webEnablePutCode !== 20000 || !checks.webRoleStatusAfterEnable) {
    throw new Error(`恢复角色失败：PUT=${checks.webEnablePutCode}`)
  }
  await shotWeb(web, '05-web-role-list-restored')

  // ── 7. 手机 B：再次点资料 → 40120 → refresh 20000 → 重放 GET 20000 → 资料恢复 ─────────
  await resetNetworkTap()
  await tapMobile('[data-testid=profile-entry]', 'profile-entry-restored')
  const retryStale = await waitForNetEntry(
    (entry) => apiPath(entry.url) === '/system/user/me/profile' && entry.method === 'GET',
    20_000,
    'profile stale GET after role restored',
  )
  const retryRefresh = await waitForNetEntry(
    (entry) => apiPath(entry.url) === '/auth/refresh' && entry.method === 'POST',
    20_000,
    'refresh after role restored',
  )
  const retryOk = await waitForNetEntry(
    (entry) =>
      apiPath(entry.url) === '/system/user/me/profile' &&
      entry.method === 'GET' &&
      (entry.code ?? 0) === 20000,
    20_000,
    'profile GET 20000 after role restored',
  )
  checks.mobileRetryStaleCode = retryStale.code ?? 0
  checks.mobileRetryRefreshCode = retryRefresh.code ?? 0
  checks.mobileRetryProfileCode = retryOk.code ?? 0
  m = await waitForMobile(
    (state) => state.profile && state.profileError === '',
    20_000,
    'profile recovered after role restored',
  )
  checks.mobileProfileRecovered = m.profile
  mark('mobile.profile.recovered', {
    staleGetCode: checks.mobileRetryStaleCode,
    refreshCode: checks.mobileRetryRefreshCode,
    profileGetCode: checks.mobileRetryProfileCode,
    hash: m.hash,
  })
  if (
    checks.mobileRetryStaleCode !== 40120 ||
    checks.mobileRetryRefreshCode !== 20000 ||
    checks.mobileRetryProfileCode !== 20000
  ) {
    throw new Error(
      `恢复后手机未自愈：stale=${checks.mobileRetryStaleCode} refresh=${checks.mobileRetryRefreshCode} get=${checks.mobileRetryProfileCode}`,
    )
  }
  await sleep(1000)
  await shotMobile('04-mobile-profile-recovered')
  const rtAfterRecovery = await activeMobileRts(acctB.userId)
  checks.mobileRtAfterRecovery = rtAfterRecovery.length
  checks.mobileRtIdRotated = rtAfterRecovery.length === 1 && rtAfterRecovery[0] !== rtBefore[0]
  mark('db.rt.after.recovery', {
    active: rtAfterRecovery.length,
    rotated: checks.mobileRtIdRotated,
  })
  if (checks.mobileRtAfterRecovery !== 1) throw new Error('恢复后 mobile-app RT 数量异常')
  await tapMobile('[aria-label="返回首页"]', 'back-home-after-recovery')
  m = await waitForMobile((state) => state.home, 20_000, 'home after recovery')
  if (m.sessionUser !== checks.mobileUserName) throw new Error('恢复后手机会话用户名不一致')
  await sleep(900)
  await shotMobile('05-mobile-home-recovered')

  // ── 8. 变体：退出登录 → 无角色账号 B2 真实 OPAQUE 登录 → 40103（不签发会话）───────────
  await tapMobile('button.danger', 'mobile-logout')
  m = await waitForMobile((state) => state.login, 20_000, 'login screen after logout')
  checks.mobileLogoutOk = m.login
  mark('mobile.logged.out', { hash: m.hash })
  await sleep(900)
  await resetNetworkTap()
  await waitForMobile(
    (state) =>
      state.testids.includes('login-password-tab') || state.testids.includes('password-identifier'),
    15_000,
    'login screen before roleless attempt',
  )
  if (await mobileHasSelector('[data-testid=login-password-tab]')) {
    await tapMobile('[data-testid=login-password-tab]', 'roleless-login-password-tab')
  }
  await waitForMobile(
    (state) => state.testids.includes('password-identifier'),
    10_000,
    'roleless password form',
  )
  await typeIntoMobile(
    '[data-testid=password-identifier]',
    acctB2.userName,
    'roleless-password-identifier',
  )
  await typeIntoMobile('[data-testid=password-input]', acctB2.password, 'roleless-password-input')
  await sleep(300)
  await tapMobile('[data-testid=password-login-submit]', 'roleless-login-submit')
  const rolelessNet = await waitForNetEntry(
    (entry) => entry.url.includes('/auth/opaque/') && (entry.code ?? 0) !== 20000,
    30_000,
    'roleless OPAQUE login rejection',
  )
  m = await waitForMobile(
    (state) => state.loginError !== '' || state.home,
    30_000,
    'roleless login error',
  )
  if (m.home) throw new Error('无角色账号 B2 竟然登录成功')
  checks.mobileRolelessLoginCode = rolelessNet.code ?? 0
  checks.mobileRolelessLoginErrorText = m.loginError.slice(0, 120)
  checks.mobileRolelessLoginRejected = m.login && m.loginError !== ''
  mark('mobile.roleless.login.rejected', {
    code: checks.mobileRolelessLoginCode,
    uiError: checks.mobileRolelessLoginErrorText,
    login: m.login,
  })
  if (checks.mobileRolelessLoginCode !== 40103 || !checks.mobileRolelessLoginRejected) {
    throw new Error(
      `无角色登录未按实测 40103 拒绝：code=${checks.mobileRolelessLoginCode} ui=${checks.mobileRolelessLoginErrorText}`,
    )
  }
  await sleep(700)
  await shotMobile('06-mobile-roleless-login-rejected')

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
  // 失败兜底：确保角色 R 恢复启用（走真实 root API → 版本 bump，避免遗留停用状态）
  try {
    if ((await roleStatus()) === false) {
      const root = await rootClient()
      await root.root('PUT', `/system/role/${roleId}`, { status: true })
      mark('recovery.role-enabled', { role: roleName })
    }
  } catch (error) {
    mark('recovery.role-enabled.failed', {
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
        scenario: 'S11-role-disabled',
        startedAt: new Date(scriptStart).toISOString(),
        finishedAt: new Date().toISOString(),
        role: { id: roleId, name: roleName, description: 'app-user 权限副本（唯一角色 R）' },
        accountB: { userName: acctB.userName, userId: acctB.userId },
        accountB2: { userName: acctB2.userName, userId: acctB2.userId, roleless: true },
        evidence: 'role-toggle-evidence.json',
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
          runtime: 'Android AVD 模拟器（非真机）· 账号 B（仅角色 R）/ B2（无角色）',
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
