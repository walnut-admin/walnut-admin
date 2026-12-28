import type { BrowserContext, Page } from '@playwright/test'
/**
 * Round19 · S05 跨端分栏真实联动录制（Web 真实 UI × Android AVD 同账号 admin）：
 * Web 普通退出（手机仍可用）→ Web 重登后在会话管理撤销 Mobile 会话 → 手机下一次请求 40101→40102 回登录页。
 * 前置：AVD 已登录首页；default E2E 后端 3001、静态代理 4173 在跑；`.auth/credentials.json` 就绪。
 * 运行：`node apps/e2e/scripts/round19-recording/record-s05-session.ts`
 * 输出：`verification-artifacts/round19/recording/s05-session/`。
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
import { freshTotpCode } from '../../lib/totp-step.ts'
import { captureEnvelopes, loginViaUI, navigateInApp, waitForEnvelope } from '../../lib/ui.ts'
import { readCredentials, WEB_ORIGIN } from '../../scripts/env.ts'
import { installRecordingRedaction } from './redaction.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s05-session')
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
const REMOTE_RECORDING = '/sdcard/r19-s05-session.mp4'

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

interface S05Checks {
  sessionRowsBefore: number
  sessionRowTextsBefore: string[]
  webLogoutDone: boolean
  mobileProfileOkAfterWebLogout: boolean
  mobileRtActiveAfterWebLogout: boolean
  webRevokeMobileSent: boolean
  sessionRowsAfterRevoke: number
  mobileRtActiveAfterRevoke: boolean
  mobileKickedToLogin: boolean
  loginNotice: string
}

async function loginMobileAdminWithTotp(
  cdp: Cdp,
  screenY: number,
  credentials: { userName: string; password: string; totpSecret: string },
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
    credentials.userName,
    `${tag}-identifier`,
  )
  await typeIntoMobile(
    cdp,
    screenY,
    '[data-testid=password-input]',
    credentials.password,
    `${tag}-password`,
  )
  await tapMobile(cdp, screenY, '[data-testid=password-login-submit]', `${tag}-submit`)
  let state = await waitForMobile(
    cdp,
    (s) => s.home || s.loginError !== '' || s.testids.includes('mfa-code'),
    45_000,
    `${tag}: home / mfa step`,
  )
  if (state.loginError !== '')
    throw new Error(`${tag}: login failed: ${state.loginError.slice(0, 120)}`)
  if (!state.home) {
    await waitForMobile(
      cdp,
      (s) => s.testids.includes('mfa-code') || s.loginError !== '',
      20_000,
      `${tag}: mfa code input`,
    )
    await sleep(500)
    const code = await freshTotpCode(credentials.totpSecret)
    await tapMobile(cdp, screenY, '[data-testid=mfa-code]', `${tag}-mfa-code`)
    await cdp.send('Input.insertText', { text: code })
    await sleep(300)
    const length = await cdp.evaluate<number>(
      `document.querySelector('[data-testid=mfa-code]').value.length`,
    )
    if (length !== 6) throw new Error(`${tag}: mfa input length ${length}`)
    await tapMobile(cdp, screenY, '[data-testid=mfa-submit]', `${tag}-mfa-submit`)
    state = await waitForMobile(
      cdp,
      (s) => s.home || s.loginError !== '',
      30_000,
      `${tag}: home after MFA`,
    )
    if (state.loginError !== '')
      throw new Error(`${tag}: mfa failed: ${state.loginError.slice(0, 120)}`)
  }
  await waitForMobile(cdp, (s) => s.home, 15_000, `${tag}: home settled`)
  return state
}

async function main(): Promise<void> {
  for (const dir of [WEB_RAW_DIR, MOBILE_RAW_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  rmSync(REMOTE_RECORDING, { force: true })

  const credentials = readCredentials()
  const checks: S05Checks = {
    sessionRowsBefore: 0,
    sessionRowTextsBefore: [],
    webLogoutDone: false,
    mobileProfileOkAfterWebLogout: false,
    mobileRtActiveAfterWebLogout: false,
    webRevokeMobileSent: false,
    sessionRowsAfterRevoke: 0,
    mobileRtActiveAfterRevoke: false,
    mobileKickedToLogin: false,
    loginNotice: '',
  }
  mark('run.start', { webOrigin: WEB_ORIGIN, scenario: 'S05-logout-vs-kick' })

  const adminUserId = await withPg(async (pg) => {
    const result = await pg.query<{ id: string }>('SELECT id FROM sys_user WHERE user_name = $1', [
      credentials.userName,
    ])
    const id = result.rows[0]?.id
    if (id === undefined) throw new Error('找不到 admin 用户')
    return id
  })
  const activeClients = async (): Promise<Record<string, number>> =>
    withPg(async (pg) => {
      const result = await pg.query<{ client_type: string; n: number }>(
        'SELECT client_type, count(*)::int AS n FROM auth_refresh_token WHERE user_id = $1 AND revoked = false GROUP BY client_type',
        [adminUserId],
      )
      const out: Record<string, number> = {}
      for (const row of result.rows) out[row.client_type] = row.n
      return out
    })
  mark('db.clients.before', await activeClients())

  // ── 0. 手机 CDP：确保已登录 admin（root）并停在首页 ────────────────────────────────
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
  mark('target.device', { id: target.id, deviceName: target.device_name })

  if (mobile.profile) {
    await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'pre-roll-profile-back')
    mobile = await waitForMobile(cdp, (state) => state.home, 12_000, 'home before pre-roll')
  }
  // S05 前置：无论当前是否 admin，都先在真实 UI 里退出并用密码 + TOTP 重新登录，
  // 保证录制期间 AT 新鲜、mfaVerified=true、资料页可加载（AT TTL 15min 后需要重新验证）。
  {
    const currentUser = await cdp.evaluate<string>(
      `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
    )
    mark('pre-roll.logout-current', { currentUser })
    await tapMobileByText(cdp, screenY, '.actions button', '退出登录', 'pre-roll-logout')
    mobile = await waitForMobile(cdp, (state) => state.login, 15_000, 'login after logout')
    await sleep(1000)
    await loginMobileAdminWithTotp(cdp, screenY, credentials, 'pre-roll')
    mark('pre-roll.login.ready', { userName: credentials.userName })
    await sleep(800)
  }
  mobile = await waitForMobile(cdp, (state) => state.home, 12_000, 'home for preflight')
  const sessionUser = await cdp.evaluate<string>(
    `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
  )
  if (sessionUser !== credentials.userName)
    throw new Error(`前置失败：AVD 当前用户 ${sessionUser} ≠ admin`)
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'preflight-profile-entry')
  mobile = await waitForMobile(
    cdp,
    (state) => state.testids.includes('profile-nickname') || state.login,
    20_000,
    'preflight profile loaded',
  )
  if (!mobile.testids.includes('profile-nickname'))
    throw new Error('前置失败：admin 手机资料页加载失败')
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

  // ── 2. Web：登录 → /me 安全设置 → 打开「登录会话」弹层 → 显示 Web 当前 + Mobile 会话 ──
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
  const page = await context.newPage()
  webPage = page
  await installRecordingRedaction(context)
  await loginViaUI(page)
  webDeviceId = await resolveDeviceId(page)
  mark('web.login.done', { deviceId: webDeviceId })
  const captured = captureEnvelopes(page)

  const modal = page.getByRole('dialog').last()
  const openSecuritySessions = async (): Promise<void> => {
    await navigateInApp(page, '/me')
    const securityTab = page.getByText('安全设置', { exact: true }).first()
    await expect(securityTab, '「安全设置」tab 未出现').toBeVisible({ timeout: 20_000 })
    await page.waitForTimeout(400)
    await securityTab.click()
    const loginSecurityTab = page.getByText('登录安全', { exact: true }).first()
    await expect(loginSecurityTab, '「登录安全」子 tab 未出现').toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(400)
    await loginSecurityTab.click()
    await page.waitForTimeout(1000)
  }
  const openSessionsModal = async (): Promise<number> => {
    const item = page.getByRole('listitem').filter({ hasText: '登录态设置' }).first()
    await expect(item, '「登录会话」设置项未出现').toBeVisible({ timeout: 20_000 })
    await page.waitForTimeout(900)
    await item.locator('button').filter({ hasText: '设置' }).first().click()
    await expect(modal, '会话管理弹层未出现').toBeVisible({ timeout: 15_000 })
    for (let i = 0; i < 60; i += 1) {
      const count = await modal.getByRole('listitem').count()
      if (count >= 2) return count
      await page.waitForTimeout(300)
    }
    throw new Error('会话管理弹层 20s 内未出现 ≥2 条会话')
  }
  const closeSessionsModal = async (): Promise<void> => {
    const close = modal.getByRole('button', { name: 'close' }).first()
    if ((await close.count()) > 0) await close.click()
    else await page.keyboard.press('Escape')
    await expect(modal)
      .toBeHidden({ timeout: 10_000 })
      .catch(() => undefined)
    await page.waitForTimeout(500)
  }
  const confirmDialog = async (): Promise<void> => {
    const dialog = page.getByRole('dialog').last()
    await expect(dialog, '确认弹窗未出现').toBeVisible({ timeout: 10_000 })
    const yes = dialog.getByRole('button', { name: '确定' }).last()
    if ((await yes.count()) > 0) await yes.click()
    else await dialog.locator('.n-dialog__action button').last().click()
  }
  const sessionRowTexts = async (): Promise<string[]> =>
    (await modal.getByRole('listitem').allInnerTexts()).map((text) =>
      text.replace(/\s+/g, ' ').trim().slice(0, 140),
    )

  await openSecuritySessions()
  checks.sessionRowsBefore = await openSessionsModal()
  checks.sessionRowTextsBefore = await sessionRowTexts()
  mark('web.sessions.open', {
    count: checks.sessionRowsBefore,
    rows: checks.sessionRowTextsBefore,
  })
  await sleep(2400)
  await closeSessionsModal()

  // ── 3. Web：普通退出登录（只应撤 Web 会话）────────────────────────────────────────
  await page.locator('[data-testid=header-user-dropdown]').hover()
  // 下拉项未使用 .n-dropdown-option 类（自定义菜单），直接用可见文本定位最后一项。
  const logoutOption = page.getByText('退出登录', { exact: true }).last()
  await expect(logoutOption, '用户菜单未出现「退出登录」').toBeVisible({ timeout: 10_000 })
  await logoutOption.click()
  await confirmDialog()
  await page
    .waitForURL((url) => url.pathname.startsWith('/auth'), { timeout: 30_000 })
    .catch(() => undefined)
  await page.waitForTimeout(1500)
  checks.webLogoutDone = true
  mark('web.logout.done', { url: page.url() })
  await sleep(2200)

  // ── 4. 手机：Web 已退出 → 手机会话仍可用（个人资料页加载成功）──────────────────────
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'profile-entry-after-web-logout')
  mobile = await waitForMobile(
    cdp,
    (state) => state.testids.includes('profile-nickname') || state.login,
    20_000,
    'mobile profile after web logout',
  )
  checks.mobileProfileOkAfterWebLogout = mobile.testids.includes('profile-nickname')
  mark('mobile.profile.after.web.logout', { profileOk: checks.mobileProfileOkAfterWebLogout })
  if (!checks.mobileProfileOkAfterWebLogout)
    throw new Error('Web 普通退出后手机资料页不可用（应仅撤 Web 会话）')
  const clientsAfterLogout = await activeClients()
  checks.mobileRtActiveAfterWebLogout = (clientsAfterLogout['mobile-app'] ?? 0) > 0
  mark('db.clients.after.web.logout', clientsAfterLogout)
  await sleep(2200)
  await screenshot('01-mobile-profile-after-web-logout')
  await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'back-home-before-relogin')
  await waitForMobile(cdp, (state) => state.home, 12_000, 'home before web relogin')
  await sleep(600)

  // ── 5. Web：重新登录 → 会话管理撤销 Mobile 会话 ────────────────────────────────────
  await loginViaUI(page)
  mark('web.relogin.done')
  await openSecuritySessions()
  const rowsAfterLogin = await openSessionsModal()
  mark('web.sessions.reopen', { count: rowsAfterLogin, rows: await sessionRowTexts() })
  await page.waitForTimeout(1200)
  const mobileRow = modal.getByRole('listitem').filter({ hasText: target.device_name }).first()
  await expect(mobileRow, '会话弹层找不到手机会话行').toBeVisible({ timeout: 15_000 })
  const revokeButton = mobileRow.locator('button').filter({ hasText: '撤销会话' }).first()
  await revokeButton.scrollIntoViewIfNeeded()
  await revokeButton.click()
  await confirmDialog()
  await waitForEnvelope(
    captured.entries,
    (entry) =>
      entry.method === 'DELETE' && entry.url.includes('/auth/sessions/') && entry.code === 20000,
    30_000,
  )
  checks.webRevokeMobileSent = true
  mark('web.revoke.mobile.success')
  await page.waitForTimeout(1500)
  checks.sessionRowsAfterRevoke = await modal.getByRole('listitem').count()
  mark('web.sessions.after.revoke', { count: checks.sessionRowsAfterRevoke })
  const clientsAfterRevoke = await activeClients()
  checks.mobileRtActiveAfterRevoke = (clientsAfterRevoke['mobile-app'] ?? 0) > 0
  mark('db.clients.after.revoke', clientsAfterRevoke)
  await sleep(1200)

  // ── 6. 手机：手点个人资料 → 40101 → refresh 40102(userKickOther) → 登录页提示 ────────
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'profile-entry-after-kick')
  mobile = await waitForMobile(cdp, (state) => state.login, 25_000, 'login after mobile kicked')
  checks.mobileKickedToLogin = true
  await sleep(900)
  checks.loginNotice = await cdp.evaluate<string>(
    `(document.querySelector('[data-testid=login-notice]')?.textContent || '').replace(/\\s+/g, ' ').trim()`,
  )
  mark('mobile.kicked.to.login', { hash: mobile.hash, notice: checks.loginNotice.slice(0, 120) })
  await sleep(2400)
  await screenshot('02-mobile-login-after-kick')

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
  const targetDevice = handles.target
  if (webDeviceId) await cleanupWebDevice(webDeviceId)
  const cleanupCdp = handles.cdp
  if (cleanupCdp) cleanupCdp.close()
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
