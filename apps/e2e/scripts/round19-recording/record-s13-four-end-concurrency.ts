/**
 * Round19 · S13 跨端真实联动录制：同账号四端并发 + 同端顶号边界。
 * 同账号 B（app-user，无 TOTP）：前置 Desktop(admin-desktop) + Miniapp(微信开发者工具模拟器) +
 * 旧 Web(admin-web) + Mobile(mobile-app) 各 1 个有效会话；录制时左新 Web 重新登录（同 admin-web，
 * 默认 replace/same_client）→ 旧 Web 被替换（旧 RT 撤销、旧页被踢登录）；新 Web AppSelfService
 * 会话页列出 4 条（admin-web 新 + admin-desktop + miniapp + mobile-app）；右手机仍可点资料。
 * 前置：development 模式后端 :3001（Miniapp UA 豁免）、静态代理 4173、AVD、Desktop/admin/miniapp dist 就绪。
 * 安全边界：凭据只读入内存；事件/日志不写口令或 token；失败收尾关闭 Web/Desktop/DevTools 并清 Web 设备。
 * LINK: verification-artifacts/round19/recording/SCENARIO-LIST.md（S13）
 */
import type { BrowserContext, Page } from '@playwright/test'
import type { ChildProcess } from 'node:child_process'
import { Buffer } from 'node:buffer'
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
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium, _electron as electron, expect } from '@playwright/test'
import { newBrowserContext, resolveDeviceId, uniqueLocalIp } from '../../lib/device-fixtures.ts'
import { deleteDeviceRow, withPg } from '../../lib/pg.ts'
import { SIGN_USER_AGENT } from '../../lib/protocol/sign.ts'
import { deleteDeviceScopedKeys, deleteRiskDeviceState, withRedis } from '../../lib/redis.ts'
import { loginViaUI, SIDEBAR_MENU_SELECTOR } from '../../lib/ui.ts'
import { WEB_ORIGIN } from '../../scripts/env.ts'
import { installRecordingRedaction } from './redaction.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s13-four-end-concurrency')
const WEB_RAW_DIR = path.join(OUT, 'web-raw')
const MOBILE_RAW_DIR = path.join(OUT, 'mobile-raw')
const SHOTS_DIR = path.join(OUT, 'screenshots')
const LOG_DIR = path.join(OUT, 'logs')
const ELECTRON_USER_DATA = path.join(OUT, 'electron-userdata')
const ACCOUNTS_PATH = path.join(REPO, 'verification-artifacts/round19/recording/accounts.json')
const MINIAPP_PROJECT = path.join(REPO, 'apps/miniapp')
for (const dir of [OUT, SHOTS_DIR, LOG_DIR]) mkdirSync(dir, { recursive: true })
rmSync(SHOTS_DIR, { recursive: true, force: true })
mkdirSync(SHOTS_DIR, { recursive: true })
rmSync(WEB_RAW_DIR, { recursive: true, force: true })
mkdirSync(WEB_RAW_DIR, { recursive: true })
rmSync(MOBILE_RAW_DIR, { recursive: true, force: true })
mkdirSync(MOBILE_RAW_DIR, { recursive: true })
rmSync(ELECTRON_USER_DATA, { recursive: true, force: true })
mkdirSync(ELECTRON_USER_DATA, { recursive: true })

const ADB = path.join(
  process.env.ANDROID_HOME ?? 'C:/Users/tron/AppData/Local/walnut-android/sdk',
  'platform-tools',
  'adb.exe',
)
const SERIAL = process.env.ANDROID_SERIAL ?? 'emulator-5554'
const CDP_PORT = 9222
const APP_ID = 'com.walnut.mobile'
const REMOTE_RECORDING = '/sdcard/r19-s13-four-end.mp4'
const DEVTOOLS_CLI = [
  process.env.MINIAPP_DEVTOOLS_CLI,
  'C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat',
  'C:/Program Files/Tencent/微信web开发者工具/cli.bat',
].find((candidate): candidate is string => typeof candidate === 'string' && candidate !== '')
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

const accounts = JSON.parse(readFileSync(ACCOUNTS_PATH, 'utf8')) as {
  s13b: { userName: string; password: string; userId: string }
}
const b = accounts.s13b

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
async function screenshotMobile(name: string): Promise<void> {
  const result = spawnSync(ADB, ['-s', SERIAL, 'exec-out', 'screencap', '-p'], {
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  })
  if (result.status !== 0 || !Buffer.isBuffer(result.stdout) || result.stdout.length < 1000) {
    throw new Error(`screencap failed: status=${result.status}`)
  }
  const local = path.join(SHOTS_DIR, `${name}.png`)
  writeFileSync(local, result.stdout)
  mark('mobile.screenshot', { name, bytes: result.stdout.length })
}

interface Cdp {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>
  evaluate: <T = unknown>(expression: string) => Promise<T>
  close: () => void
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
  let localScreenY = 128
  try {
    const desc = JSON.parse(target.description ?? '{}') as { screenY?: number }
    if (typeof desc.screenY === 'number' && desc.screenY > 0) localScreenY = desc.screenY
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
  return { cdp: { send, evaluate, close: () => ws.close() }, screenY: localScreenY }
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
async function mobileState(cdp: Cdp): Promise<MobileUiState> {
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
      /* route transition */
    }
    await sleep(350)
  }
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last)?.slice(0, 500)}`)
}
async function tapMobile(
  cdp: Cdp,
  screenYValue: number,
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
  const y = Math.round(screenYValue + (rect.y + rect.h / 2) * rect.dpr)
  mark('mobile.tap', { label, x, y })
  adbShell(`input tap ${x} ${y}`)
  await sleep(700)
}
async function typeIntoMobile(
  cdp: Cdp,
  screenYValue: number,
  selector: string,
  value: string,
  label: string,
): Promise<void> {
  await tapMobile(cdp, screenYValue, selector, label)
  await sleep(200)
  await cdp.send('Input.insertText', { text: value })
  await sleep(300)
  const length = await cdp.evaluate<number>(
    `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e ? e.value.length : -1 })()`,
  )
  if (length !== value.length) throw new Error(`mobile type mismatch for ${selector}: ${length}`)
}
async function loginMobileWithPassword(
  cdp: Cdp,
  screenYValue: number,
  tag: string,
): Promise<MobileUiState> {
  await waitForMobile(
    cdp,
    (s) => s.testids.includes('login-password-tab'),
    20_000,
    `${tag}: password tab`,
  )
  await tapMobile(cdp, screenYValue, '[data-testid=login-password-tab]', `${tag}-password-tab`)
  await waitForMobile(
    cdp,
    (s) => s.testids.includes('password-identifier'),
    10_000,
    `${tag}: password form`,
  )
  await typeIntoMobile(
    cdp,
    screenYValue,
    '[data-testid=password-identifier]',
    b.userName,
    `${tag}-identifier`,
  )
  await typeIntoMobile(
    cdp,
    screenYValue,
    '[data-testid=password-input]',
    b.password,
    `${tag}-password`,
  )
  await sleep(400)
  await tapMobile(cdp, screenYValue, '[data-testid=password-login-submit]', `${tag}-submit`)
  const result = await waitForMobile(
    cdp,
    (s) => s.home || s.loginError !== '',
    45_000,
    `${tag}: home after login`,
  )
  if (!result.home)
    throw new Error(`${tag}: mobile login failed: ${result.loginError.slice(0, 200)}`)
  await waitForMobile(cdp, (s) => s.home, 15_000, `${tag}: home settled`)
  return result
}
async function mobileSessionUser(cdp: Cdp): Promise<string> {
  return cdp.evaluate<string>(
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

interface MiniPage {
  data: () => Promise<Record<string, unknown>>
}
interface MiniProgram {
  evaluate: <T>(fn: (...args: never[]) => T, ...args: unknown[]) => Promise<T>
  currentPage: () => Promise<MiniPage>
  callWxMethod: (name: string, ...args: unknown[]) => Promise<unknown>
  reLaunch: (url: string) => Promise<void>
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
async function readMiniRoute(mini: MiniProgram): Promise<string> {
  const route = await mini.evaluate(() => {
    const pages = getCurrentPages()
    return pages.length > 0 ? ((pages[pages.length - 1]?.route as string | undefined) ?? '') : ''
  })
  return String(route).replace(/^\/+|\/+$/g, '')
}
async function waitMiniRoute(
  mini: MiniProgram,
  expected: string,
  timeoutMs: number,
): Promise<string> {
  const started = Date.now()
  let last = ''
  while (Date.now() - started < timeoutMs) {
    try {
      last = await readMiniRoute(mini)
      if (last === expected) return last
    } catch {
      /* page transition */
    }
    await sleep(250)
  }
  throw new Error(`miniapp route timeout: expected=${expected} got=${last}`)
}
async function waitMiniPageData(
  mini: MiniProgram,
  predicate: (data: Record<string, unknown>) => boolean,
  description: string,
  timeoutMs = 45_000,
): Promise<Record<string, unknown>> {
  const started = Date.now()
  let last: Record<string, unknown> = {}
  while (Date.now() - started < timeoutMs) {
    try {
      const page = await mini.currentPage()
      last = ((await page.data()) ?? {}) as Record<string, unknown>
      if (predicate(last)) return last
    } catch {
      /* page transition */
    }
    await sleep(250)
  }
  throw new Error(
    `miniapp page data timeout (${description}): ${JSON.stringify(last).slice(0, 500)}`,
  )
}
async function callMiniPageMethod(
  mini: MiniProgram,
  method: string,
  ...args: unknown[]
): Promise<void> {
  await mini.evaluate(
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
async function miniStorageValue(mini: MiniProgram, key: string): Promise<string> {
  const value = await mini.callWxMethod('getStorageSync', key)
  return typeof value === 'string' ? value : ''
}

interface SessionItem {
  sid?: string
  deviceId?: string
  deviceName?: string
  clientType?: string
  current?: boolean
}
async function readSessionsViaRefresh(
  page: Page,
  tag: string,
): Promise<{
  code: number
  items: SessionItem[]
  text: string
}> {
  const card = page.locator('.w-card').filter({ hasText: '登录会话' }).first()
  await expect(card, `${tag}: 登录会话卡片未出现`).toBeVisible({ timeout: 25_000 })
  const refresh = card.locator('button').filter({ hasText: '刷新' }).first()
  await expect(refresh, `${tag}: 会话刷新按钮未出现`).toBeVisible({ timeout: 10_000 })
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/auth/sessions') && response.request().method() === 'GET',
    { timeout: 30_000 },
  )
  await refresh.click()
  const response = await responsePromise
  await page.waitForTimeout(650)
  const body = (await response.json()) as {
    code?: number
    data?: { items?: SessionItem[] }
  }
  const text = ((await card.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ')
  return { code: body.code ?? 0, items: body.data?.items ?? [], text }
}

/** 把「登录会话」卡片滚动到滚动容器顶部附近，让标题、刷新按钮与四行会话同屏可见。 */
async function focusSessionsCard(page: Page): Promise<number> {
  const card = page.locator('.w-card').filter({ hasText: '登录会话' }).first()
  await expect(card, '登录会话卡片未出现').toBeVisible({ timeout: 25_000 })
  await card.evaluate((element) => {
    let node = element.parentElement
    while (node) {
      const style = getComputedStyle(node)
      if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 20) {
        const delta = element.getBoundingClientRect().top - node.getBoundingClientRect().top
        node.scrollTop += delta - 26
        return
      }
      node = node.parentElement
    }
    element.scrollIntoView({ block: 'start' })
  })
  await page.waitForTimeout(700)
  return card.locator('.w-list-item').evaluateAll(
    (items) =>
      items.filter((item) => {
        const rect = item.getBoundingClientRect()
        return rect.top >= 74 && rect.bottom <= 874
      }).length,
  )
}

interface S13Checks {
  accountUserName: string
  accountUserId: string
  desktopLoggedIn: boolean
  desktopUrl: string
  miniLoggedInHome: boolean
  miniAccessStored: boolean
  miniRefreshStored: boolean
  oldWebLoggedIn: boolean
  oldWebDeviceId: string
  mobileLoggedInHome: boolean
  mobileDeviceId: string
  mobileUserName: string
  preSessionsCode: number
  preSessionsCount: number
  preSessionsClientTypes: string[]
  preActiveRt: Record<string, number>
  preActiveRtTotal: number
  oldWebRtId: string
  newWebDeviceId: string
  newWebUrl: string
  newSessionsCode: number
  newSessionsCount: number
  newSessionsClientTypes: string[]
  newSessionsCurrentDeviceId: string
  newSessionsDomHasAllClientTypes: boolean
  newSessionsVisibleRows: number
  oldWebRtRevoked: boolean
  adminWebRtReplaced: boolean
  newWebRtId: string
  postActiveRt: Record<string, number>
  postActiveRtTotal: number
  oldWebKicked: boolean
  oldWebKickedUrl: string
  mobileStillOperable: boolean
  finalSessionsCount: number
  fourClientTypesCoexist: boolean
}
const checks: S13Checks = {
  accountUserName: b.userName,
  accountUserId: b.userId,
  desktopLoggedIn: false,
  desktopUrl: '',
  miniLoggedInHome: false,
  miniAccessStored: false,
  miniRefreshStored: false,
  oldWebLoggedIn: false,
  oldWebDeviceId: '',
  mobileLoggedInHome: false,
  mobileDeviceId: '',
  mobileUserName: '',
  preSessionsCode: 0,
  preSessionsCount: 0,
  preSessionsClientTypes: [],
  preActiveRt: {},
  preActiveRtTotal: 0,
  oldWebRtId: '',
  newWebDeviceId: '',
  newWebUrl: '',
  newSessionsCode: 0,
  newSessionsCount: 0,
  newSessionsClientTypes: [],
  newSessionsCurrentDeviceId: '',
  newSessionsDomHasAllClientTypes: false,
  newSessionsVisibleRows: 0,
  oldWebRtRevoked: false,
  adminWebRtReplaced: false,
  newWebRtId: '',
  postActiveRt: {},
  postActiveRtTotal: 0,
  oldWebKicked: false,
  oldWebKickedUrl: '',
  mobileStillOperable: false,
  finalSessionsCount: 0,
  fourClientTypesCoexist: false,
}
const EXPECTED_CLIENTS = ['admin-desktop', 'admin-web', 'miniapp', 'mobile-app']

let hadFailure = false
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null
let oldContext: BrowserContext | null = null
let newContext: BrowserContext | null = null
let oldPage: Page | null = null
let newPage: Page | null = null
let desktopApp: Awaited<ReturnType<typeof electron.launch>> | null = null
let miniProgram: MiniProgram | null = null
let mobileRecording: ChildProcess | null = null
let oldWebDeviceId = ''
let newWebDeviceId = ''

async function cleanupWebDevice(deviceId: string): Promise<void> {
  if (!deviceId) return
  try {
    await withRedis(async (client) => {
      await deleteDeviceScopedKeys(client, deviceId)
      await deleteRiskDeviceState(client, deviceId)
    })
    await withPg(async (pg) => deleteDeviceRow(pg, deviceId))
    mark('web.device.cleanup', { deviceId })
  } catch (error) {
    mark('web.device.cleanup.failed', {
      deviceId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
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
async function activeRtIds(userId: string, clientType: string): Promise<string[]> {
  return withPg(async (pg) => {
    const result = await pg.query<{ id: string }>(
      'SELECT id FROM auth_refresh_token WHERE user_id = $1 AND client_type = $2 AND revoked = false ORDER BY created_at DESC',
      [userId, clientType],
    )
    return result.rows.map((row) => row.id)
  })
}
async function rtRevoked(rtId: string): Promise<boolean> {
  return withPg(async (pg) => {
    const result = await pg.query<{ revoked: boolean }>(
      'SELECT revoked FROM auth_refresh_token WHERE id = $1',
      [rtId],
    )
    return result.rows[0]?.revoked === true
  })
}
function clientTypesOf(items: SessionItem[]): string[] {
  return items
    .map((item) => item.clientType ?? '')
    .filter((value) => value !== '')
    .sort()
}

async function main(): Promise<void> {
  if (DEVTOOLS_CLI === undefined) throw new Error('未找到微信开发者工具 CLI')
  mark('run.start', {
    scenario: 'S13-four-end-concurrency',
    webOrigin: WEB_ORIGIN,
    userName: b.userName,
  })

  // ── 1. Desktop（Electron，admin-desktop）：先登录，避免 DevTools 前台导致后台节流 ─────────
  const electronExecutable = createRequire(path.join(REPO, 'apps/desktop/package.json'))(
    'electron',
  ) as string
  desktopApp = await electron.launch({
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
  const desktopPage = await desktopApp.firstWindow()
  await desktopPage.waitForLoadState('domcontentloaded')
  const desktopOrigin = new URL(desktopPage.url()).origin
  await desktopApp.evaluate(async ({ BrowserWindow, session }, targetOrigin) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.setBounds({ x: 320, y: 116, width: 1280, height: 800 })
    win?.setAlwaysOnTop(true)
    win?.show()
    win?.focus()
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
  const realGoto = desktopPage.goto.bind(desktopPage)
  desktopPage.goto = ((url: string, options?: Parameters<typeof realGoto>[1]) =>
    realGoto(new URL(url, desktopPage.url()).href, options)) as typeof desktopPage.goto
  await desktopPage.waitForTimeout(600)
  await loginViaUI(desktopPage, { userName: b.userName, password: b.password })
  checks.desktopLoggedIn = true
  checks.desktopUrl = desktopPage.url()
  mark('desktop.logged.in', { url: checks.desktopUrl, user: b.userName })

  // ── 2. Miniapp（微信开发者工具模拟器，非真微信；miniapp）：密码登录同账号 B ─────────────
  const requireFromMiniapp = createRequire(path.join(MINIAPP_PROJECT, 'package.json'))
  const automatorPkg = requireFromMiniapp.resolve('@weapp-vite/miniprogram-automator/package.json')
  const { Automator } = (await import(
    pathToFileURL(path.join(path.dirname(automatorPkg), 'dist/index.mjs')).href
  )) as { Automator: AutomatorCtor }
  mark('miniapp.launch.start')
  const miniappLaunchStarted = Date.now()
  const program = await new Automator().launch({
    cliPath: DEVTOOLS_CLI,
    projectPath: MINIAPP_PROJECT,
    timeout: 180_000,
  })
  miniProgram = program
  mark('miniapp.launched', { ms: Date.now() - miniappLaunchStarted })
  await program.callWxMethod('clearStorageSync')
  await program.reLaunch('/pages/login/index')
  await waitMiniRoute(program, 'pages/login/index', 20_000)
  await waitMiniPageData(
    program,
    (data) => data.capabilitiesState === 'ready',
    'miniapp login capabilities',
    45_000,
  )
  await callMiniPageMethod(program, 'switchLoginMode', 'password')
  await sleep(450)
  await waitMiniPageData(
    program,
    (data) => data.loginMode === 'password',
    'miniapp password mode',
    10_000,
  )
  await callMiniPageMethod(program, 'handleIdentifierInput', { detail: { value: b.userName } })
  await sleep(250)
  await callMiniPageMethod(program, 'handlePasswordInput', { detail: { value: b.password } })
  await sleep(250)
  await callMiniPageMethod(program, 'toggleAgreement')
  await sleep(350)
  await waitMiniPageData(
    program,
    (data) => data.canSubmitPassword === true,
    'miniapp canSubmitPassword',
    10_000,
  )
  await callMiniPageMethod(program, 'handlePasswordLogin')
  await waitMiniRoute(program, 'pages/home/index', 60_000)
  await sleep(900)
  checks.miniLoggedInHome = true
  checks.miniAccessStored = (await miniStorageValue(program, 'WALNUT_ACCESS_TOKEN')) !== ''
  checks.miniRefreshStored = (await miniStorageValue(program, 'WALNUT_REFRESH_TOKEN')) !== ''
  mark('miniapp.logged.in', {
    route: await readMiniRoute(program),
    accessStored: checks.miniAccessStored,
    refreshStored: checks.miniRefreshStored,
  })

  // ── 3. 旧 Web（admin-web，离屏不录制）：登录同账号 B ──────────────────────────────────
  browser = await chromium.launch({ headless: true, args: [`--user-agent=${SIGN_USER_AGENT}`] })
  oldContext = await newBrowserContext(browser, {
    realIp: uniqueLocalIp(),
    viewport: { width: 1440, height: 900 },
  })
  await installRecordingRedaction(oldContext)
  oldPage = await oldContext.newPage()
  await loginViaUI(oldPage, { userName: b.userName, password: b.password })
  oldWebDeviceId = await resolveDeviceId(oldPage)
  checks.oldWebLoggedIn = oldPage.url().includes('/self-service')
  checks.oldWebDeviceId = oldWebDeviceId
  mark('web.old.logged.in', { url: oldPage.url(), deviceId: oldWebDeviceId })

  // ── 4. Mobile（Android AVD，mobile-app）：清一次数据后登录同账号 B ────────────────────
  await launchMobileFresh()
  if (cdp === null) throw new Error('mobile cdp missing')
  await waitForMobile(
    cdp,
    (s) => s.testids.includes('login-password-tab'),
    30_000,
    'mobile fresh login capabilities',
  )
  await refreshScreenY()
  const mobile = await loginMobileWithPassword(cdp, screenY, 's13-mobile-login')
  checks.mobileLoggedInHome = mobile.home
  checks.mobileDeviceId = mobile.deviceId
  checks.mobileUserName = await mobileSessionUser(cdp)
  mark('mobile.logged.in', { deviceId: mobile.deviceId, user: checks.mobileUserName })
  if (checks.mobileUserName !== b.userName) throw new Error('Mobile 登录用户不是账号 B')

  // ── 5. 四端会话就绪校验：1 个旧 Web + Desktop + Miniapp + Mobile = 4 条 active RT ───────
  let preRt: Record<string, number> = {}
  for (let i = 0; i < 40; i++) {
    preRt = await activeRtByClient(b.userId)
    const expected = EXPECTED_CLIENTS.every((client) => preRt[client] === 1)
    if (expected && Object.values(preRt).reduce((sum, n) => sum + n, 0) === 4) break
    await sleep(250)
  }
  checks.preActiveRt = preRt
  checks.preActiveRtTotal = Object.values(preRt).reduce((sum, n) => sum + n, 0)
  mark('db.pre.active.rt', { rt: preRt, total: checks.preActiveRtTotal })
  if (checks.preActiveRtTotal !== 4 || !EXPECTED_CLIENTS.every((client) => preRt[client] === 1)) {
    throw new Error(`前置失败：四端 active RT 不是各 1（${JSON.stringify(preRt)}）`)
  }
  const preAdminWebIds = await activeRtIds(b.userId, 'admin-web')
  const oldRtId = preAdminWebIds[0]
  if (oldRtId === undefined) throw new Error('未找到旧 Web active RT')
  checks.oldWebRtId = oldRtId
  const preSessions = await readSessionsViaRefresh(oldPage, 'oldWeb-pre')
  checks.preSessionsCode = preSessions.code
  checks.preSessionsCount = preSessions.items.length
  checks.preSessionsClientTypes = clientTypesOf(preSessions.items)
  mark('web.pre.sessions', {
    code: preSessions.code,
    count: checks.preSessionsCount,
    clientTypes: checks.preSessionsClientTypes,
  })
  if (
    preSessions.code !== 20000 ||
    preSessions.items.length !== 4 ||
    JSON.stringify(checks.preSessionsClientTypes) !== JSON.stringify(EXPECTED_CLIENTS)
  ) {
    throw new Error(
      `前置失败：旧 Web 会话页应为四端 4 条（${JSON.stringify(checks.preSessionsClientTypes)}）`,
    )
  }
  await focusSessionsCard(oldPage)
  await oldPage.screenshot({ path: path.join(SHOTS_DIR, '00-old-web-four-sessions.png') })
  await oldPage.waitForTimeout(600)

  // ── 6. 开始手机录屏 → 新 Web（admin-web，录制）重新登录；旧 Web 同端被替换 ──────────────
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
  await sleep(1200)
  newContext = await newBrowserContext(browser, {
    realIp: uniqueLocalIp(),
    viewport: { width: 1440, height: 900 },
    video: { dir: WEB_RAW_DIR, size: { width: 1440, height: 900 } },
  })
  newPage = await newContext.newPage()
  await installRecordingRedaction(newContext)
  mark('web.record.start', { wall: new Date().toISOString() })
  await newPage.goto(`${WEB_ORIGIN}/auth`, { waitUntil: 'domcontentloaded' })
  await newPage
    .locator('[data-testid="login-username"], input[autocomplete="username"]')
    .first()
    .waitFor({ state: 'visible', timeout: 30_000 })
  mark('flow.start')
  await loginViaUI(newPage, { userName: b.userName, password: b.password })
  await newPage
    .locator(SIDEBAR_MENU_SELECTOR)
    .first()
    .waitFor({ state: 'visible', timeout: 30_000 })
  newWebDeviceId = await resolveDeviceId(newPage)
  checks.newWebDeviceId = newWebDeviceId
  checks.newWebUrl = newPage.url()
  mark('web.new.logged.in', {
    url: checks.newWebUrl,
    deviceId: newWebDeviceId,
    oldWebDeviceId,
  })
  await newPage.waitForTimeout(900)

  const afterSessions = await readSessionsViaRefresh(newPage, 'newWeb')
  checks.newSessionsCode = afterSessions.code
  checks.newSessionsCount = afterSessions.items.length
  checks.newSessionsClientTypes = clientTypesOf(afterSessions.items)
  checks.newSessionsDomHasAllClientTypes = EXPECTED_CLIENTS.every((client) =>
    afterSessions.text.includes(client),
  )
  const currentItem = afterSessions.items.find((item) => item.current === true)
  checks.newSessionsCurrentDeviceId = currentItem?.deviceId ?? ''
  mark('web.new.sessions', {
    code: checks.newSessionsCode,
    count: checks.newSessionsCount,
    clientTypes: checks.newSessionsClientTypes,
    currentDeviceId: checks.newSessionsCurrentDeviceId,
    domHasAll: checks.newSessionsDomHasAllClientTypes,
  })
  if (checks.newSessionsCode !== 20000 || checks.newSessionsCount !== 4) {
    throw new Error(
      `新 Web 会话页应为 4 条：code=${checks.newSessionsCode} count=${checks.newSessionsCount}`,
    )
  }
  if (JSON.stringify(checks.newSessionsClientTypes) !== JSON.stringify(EXPECTED_CLIENTS)) {
    throw new Error(`新 Web 会话端类型不符：${JSON.stringify(checks.newSessionsClientTypes)}`)
  }
  if (checks.newSessionsCurrentDeviceId !== newWebDeviceId) {
    throw new Error('新 Web 会话列表 current 不是本次新登录设备')
  }
  checks.newSessionsVisibleRows = await focusSessionsCard(newPage)
  mark('web.new.sessions.visible', { rowsInViewport: checks.newSessionsVisibleRows })
  if (checks.newSessionsVisibleRows !== 4) {
    throw new Error(`新 Web 会话四行未全部进入视口：visible=${checks.newSessionsVisibleRows}`)
  }
  await newPage.screenshot({ path: path.join(SHOTS_DIR, '01-web-four-sessions.png') })
  await newPage.waitForTimeout(2400)

  // ── 7. DB：旧 Web RT 撤销、新 Web RT 生效、其余三端仍 active（同端替换、仅同客户端）────────
  let postRt: Record<string, number> = {}
  for (let i = 0; i < 40; i++) {
    postRt = await activeRtByClient(b.userId)
    if (
      postRt['admin-web'] === 1 &&
      postRt['admin-desktop'] === 1 &&
      postRt.miniapp === 1 &&
      postRt['mobile-app'] === 1 &&
      Object.values(postRt).reduce((sum, n) => sum + n, 0) === 4
    ) {
      break
    }
    await sleep(250)
  }
  checks.postActiveRt = postRt
  checks.postActiveRtTotal = Object.values(postRt).reduce((sum, n) => sum + n, 0)
  checks.oldWebRtRevoked = await rtRevoked(oldRtId)
  const postAdminWebIds = await activeRtIds(b.userId, 'admin-web')
  checks.newWebRtId = postAdminWebIds[0] ?? ''
  checks.adminWebRtReplaced =
    checks.newWebRtId !== '' &&
    checks.newWebRtId !== oldRtId &&
    postAdminWebIds.length === 1 &&
    checks.oldWebRtRevoked
  mark('db.post.active.rt', {
    rt: postRt,
    total: checks.postActiveRtTotal,
    oldRtId,
    newRtId: checks.newWebRtId,
    oldRtRevoked: checks.oldWebRtRevoked,
  })
  checks.fourClientTypesCoexist =
    checks.postActiveRtTotal === 4 && EXPECTED_CLIENTS.every((client) => postRt[client] === 1)

  // ── 8. 旧 Web 下一次受保护请求被踢（离屏，不录制）──────────────────────────────────────
  await oldPage.waitForTimeout(500)
  const oldSessionCard = oldPage.locator('.w-card').filter({ hasText: '登录会话' }).first()
  const oldRefresh = oldSessionCard.locator('button').filter({ hasText: '刷新' }).first()
  if (await oldRefresh.isVisible().catch(() => false)) {
    await oldRefresh.click().catch(() => undefined)
  }
  await oldPage
    .waitForURL((url) => url.pathname === '/auth', { timeout: 12_000 })
    .catch(async () => {
      await oldPage?.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined)
      await oldPage
        ?.waitForURL((url) => url.pathname === '/auth', { timeout: 12_000 })
        .catch(() => undefined)
    })
  await oldPage.waitForTimeout(700)
  checks.oldWebKickedUrl = oldPage.url()
  checks.oldWebKicked =
    new URL(oldPage.url()).pathname === '/auth' ||
    (await oldPage
      .locator('[data-testid="login-username"], input[autocomplete="username"]')
      .first()
      .isVisible()
      .catch(() => false))
  mark('web.old.kicked', { url: checks.oldWebKickedUrl, kicked: checks.oldWebKicked })
  if (!checks.oldWebKicked) throw new Error('旧 Web 在新 Web 登录后未被踢回登录页')

  // ── 9. 手机仍可操作：点个人资料 → 返回首页 ─────────────────────────────────────────────
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'mobile-profile-after-web-relogin')
  let mobileNow = await waitForMobile(cdp, (s) => s.profile, 15_000, 'profile after web relogin')
  checks.mobileStillOperable = mobileNow.profile
  mark('mobile.profile.still.operable', { hash: mobileNow.hash })
  await sleep(1500)
  await screenshotMobile('02-mobile-profile-after-web-relogin')
  await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'mobile-back-home')
  mobileNow = await waitForMobile(cdp, (s) => s.home, 15_000, 'home after web relogin')
  mark('mobile.home.after.web.relogin', { deviceId: mobileNow.deviceId })
  await sleep(1100)
  await screenshotMobile('03-mobile-home-after-web-relogin')

  // ── 10. 新 Web 再刷新会话：仍 4 条（手机点资料未增删会话）────────────────────────────
  const finalSessions = await readSessionsViaRefresh(newPage, 'newWeb-final')
  checks.finalSessionsCount = finalSessions.items.length
  mark('web.final.sessions', {
    code: finalSessions.code,
    count: checks.finalSessionsCount,
    clientTypes: clientTypesOf(finalSessions.items),
  })
  const finalVisibleRows = await focusSessionsCard(newPage)
  mark('web.final.sessions.visible', { rowsInViewport: finalVisibleRows })
  await newPage.screenshot({ path: path.join(SHOTS_DIR, '02-web-four-sessions-final.png') })
  await newPage.waitForTimeout(1600)
  if (!checks.fourClientTypesCoexist) throw new Error('四端 clientType 未并存（见 DB checks）')
  if (!checks.oldWebRtRevoked) throw new Error('旧 Web RT 未撤销')
  mark('run.flow.complete')
}

function cleanupHandles(): {
  browser: Awaited<ReturnType<typeof chromium.launch>> | null
  oldContext: BrowserContext | null
  newContext: BrowserContext | null
  oldPage: Page | null
  newPage: Page | null
  desktopApp: Awaited<ReturnType<typeof electron.launch>> | null
  miniProgram: MiniProgram | null
  mobileRecording: ChildProcess | null
  cdp: Cdp | null
} {
  return {
    browser,
    oldContext,
    newContext,
    oldPage,
    newPage,
    desktopApp,
    miniProgram,
    mobileRecording,
    cdp,
  }
}

try {
  await main()
} catch (error) {
  hadFailure = true
  mark('run.failed', { error: error instanceof Error ? error.message : String(error) })
  console.error(error)
}

try {
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
} catch (error) {
  console.error('checks write failed', error)
  hadFailure = true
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
  if (handles.newPage) {
    const video = handles.newPage.video()
    if (handles.newContext) await handles.newContext.close().catch(() => undefined)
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
          /* keep existing */
        }
      }
      webVideoOut = path.join(WEB_RAW_DIR, 'web-1440x900.webm')
    }
    mark('web.record.stop', { bytes: existsSync(webVideoOut) ? statSync(webVideoOut).size : 0 })
  }
  if (handles.oldContext) await handles.oldContext.close().catch(() => undefined)
  if (handles.browser) await handles.browser.close().catch(() => undefined)
  if (handles.desktopApp) await handles.desktopApp.close().catch(() => undefined)
  // 不保留 Desktop 会话存储与设备密钥（含 token / IndexedDB）
  try {
    rmSync(ELECTRON_USER_DATA, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    /* ignore */
  }
  if (handles.miniProgram) await handles.miniProgram.close().catch(() => undefined)
  if (handles.cdp) {
    try {
      handles.cdp.close()
    } catch {
      /* ignore */
    }
  }
  if (oldWebDeviceId) await cleanupWebDevice(oldWebDeviceId)
  if (newWebDeviceId) await cleanupWebDevice(newWebDeviceId)
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        ok: !hadFailure,
        scenario: 'S13-four-end-concurrency',
        startedAt: new Date(scriptStart).toISOString(),
        finishedAt: new Date().toISOString(),
        account: { userName: b.userName, userId: b.userId },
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
        clients: {
          oldWeb: { deviceId: oldWebDeviceId, clientType: 'admin-web' },
          newWeb: { deviceId: newWebDeviceId, clientType: 'admin-web' },
          desktop: { clientType: 'admin-desktop' },
          miniapp: { clientType: 'miniapp', runtime: '微信开发者工具模拟器（非真微信）' },
          mobile: { clientType: 'mobile-app', deviceId: checks.mobileDeviceId },
        },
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
