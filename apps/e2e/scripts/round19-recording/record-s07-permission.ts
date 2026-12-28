import type { BrowserContext, Page } from '@playwright/test'
/**
 * Round19 · S07 跨端分栏真实联动录制（Web 真实 UI × Android AVD 自定义角色账号 B2）：
 * Web 角色管理移除 system:user:updateProfile → 手机保存资料 40105（会话保留）→ Web 恢复 → 手机保存 20000。
 * 前置：AVD 已登录首页；default E2E 后端 3001、静态代理 4173 在跑；`.auth/credentials.json` 就绪。
 * 运行：`node apps/e2e/scripts/round19-recording/record-s07-permission.ts`（前置：accounts.json 的 s07 账号）
 * 输出：`verification-artifacts/round19/recording/s07-permission/`。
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
import { captureEnvelopes, loginViaUI, navigateInApp, waitForEnvelope } from '../../lib/ui.ts'
import { WEB_ORIGIN } from '../../scripts/env.ts'
import { installRecordingRedaction } from './redaction.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s07-permission')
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
const REMOTE_RECORDING = '/sdcard/r19-s07-permission.mp4'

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

interface S07Account {
  userName: string
  password: string
  userId: string
  roleId: string
  roleName: string
  menuId: string
}

interface S07Checks {
  webPermissionRemoved: boolean
  dbPermissionRemoved: boolean
  webPermissionRestored: boolean
  dbPermissionRestored: boolean
  mobileSaveBeforeOk: boolean
  mobileSaveDeniedError: string
  mobileSessionKept: boolean
  mobileSessionKeptUser: string
  mobileSaveAfterOk: boolean
  target: { userName: string; roleId: string; roleName: string; menuId: string }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

async function roleHasMenu(roleId: string, menuId: string): Promise<boolean> {
  return withPg(async (pg) => {
    const result = await pg.query<{ role_id: string }>(
      'SELECT role_id FROM sys_role_menu WHERE role_id = $1 AND menu_id = $2',
      [roleId, menuId],
    )
    return result.rows.length > 0
  })
}

async function main(): Promise<void> {
  for (const dir of [WEB_RAW_DIR, MOBILE_RAW_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  rmSync(REMOTE_RECORDING, { force: true })

  const accounts = JSON.parse(
    readFileSync(path.join(REPO, 'verification-artifacts/round19/recording/accounts.json'), 'utf8'),
  ) as { s07: S07Account }
  const account = accounts.s07
  const permission = 'system:user:updateProfile'
  const checks: S07Checks = {
    webPermissionRemoved: false,
    dbPermissionRemoved: false,
    webPermissionRestored: false,
    dbPermissionRestored: false,
    mobileSaveBeforeOk: false,
    mobileSaveDeniedError: '',
    mobileSessionKept: false,
    mobileSessionKeptUser: '',
    mobileSaveAfterOk: false,
    target: {
      userName: account.userName,
      roleId: account.roleId,
      roleName: account.roleName,
      menuId: account.menuId,
    },
  }
  mark('run.start', { webOrigin: WEB_ORIGIN, scenario: 'S07-permission-revoke' })

  // ── 0. 手机 CDP：确保已登录账号 B2（自定义角色，仅 updateProfile + MFA 豁免）并停在首页 ──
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
  if (target.banned) throw new Error('前置失败：AVD 设备仍处于封禁态')
  mark('target.device', { id: target.id, deviceName: target.device_name, banned: target.banned })

  if (mobile.profile) {
    await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'pre-roll-profile-back')
    mobile = await waitForMobile(cdp, (state) => state.home, 12_000, 'home before pre-roll')
  }
  let currentUser = ''
  if (mobile.home) {
    currentUser = await cdp.evaluate<string>(
      `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
    )
  }
  if (!mobile.home || currentUser !== account.userName) {
    if (mobile.home) {
      mark('pre-roll.logout-current', { currentUser })
      await tapMobileByText(cdp, screenY, '.actions button', '退出登录', 'pre-roll-logout')
      mobile = await waitForMobile(cdp, (state) => state.login, 15_000, 'login after logout')
      await sleep(1000)
    }
    await loginMobileWithPassword(cdp, screenY, account, 'pre-roll')
    mark('pre-roll.login.ready', { userName: account.userName })
    await sleep(800)
  } else {
    mark('pre-roll.already-logged-in', { userName: currentUser })
  }
  mobile = await waitForMobile(cdp, (state) => state.home, 12_000, 'home for preflight')
  const sessionUser = await cdp.evaluate<string>(
    `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
  )
  if (sessionUser !== account.userName)
    throw new Error(`前置失败：AVD 当前用户 ${sessionUser} ≠ 目标账号 B2 ${account.userName}`)
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'preflight-profile-entry')
  mobile = await waitForMobile(
    cdp,
    (state) => state.testids.includes('profile-nickname') || state.login,
    20_000,
    'preflight profile loaded',
  )
  if (!mobile.testids.includes('profile-nickname'))
    throw new Error('前置失败：账号 B2 手机资料页加载失败')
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

  // ── 2. Web：登录 → 角色管理 → 打开 B2 的角色编辑抽屉 → 展开「个人设置」───────────────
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

  const table = page.getByTestId('role-list-table')
  const treeText = (drawer: ReturnType<Page['locator']>, text: string) =>
    drawer
      .locator('.w-tree-node-content__text')
      .filter({ hasText: new RegExp(`^${escapeRegExp(text)}$`) })
      .first()
  async function expandTree(drawer: ReturnType<Page['locator']>, label: string): Promise<void> {
    if (label !== '个人设置') return
    // 幂等 + 容忍树数据异步加载：子节点已可见直接返回；否则尝试点击 switcher，最多 4 轮。
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if ((await treeText(drawer, permission).count()) > 0) return
      const t = treeText(drawer, label)
      if ((await t.count()) === 0) {
        await page.waitForTimeout(700)
        continue
      }
      const node = t.locator(
        'xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " w-tree-node ")][1]',
      )
      const switcher = node.locator('.w-tree-node-switcher').first()
      const cls = (await switcher.getAttribute('class')) ?? ''
      if (!cls.includes('--hide') && (await switcher.count()) > 0) {
        await switcher.click({ timeout: 5000 }).catch(() => undefined)
      }
      await page.waitForTimeout(700)
    }
  }
  // 「个人设置」菜单下仅有 system:user:updateProfile 一个 element：勾选/取消该父节点即
  // 授予/收回该唯一权限点（树为级联勾选；直接点未勾选子节点只会带上父节点，不会落子 ID）。
  async function permissionCheckbox(
    drawer: ReturnType<Page['locator']>,
  ): Promise<ReturnType<Page['locator']>> {
    await expandTree(drawer, '个人设置')
    await page.waitForTimeout(450)
    const child = treeText(drawer, permission)
    await expect(child, '菜单权限树缺少 system:user:updateProfile').toBeVisible({ timeout: 15_000 })
    const parent = treeText(drawer, '个人设置')
    const node = parent.locator(
      'xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " w-tree-node ")][1]',
    )
    return node.locator('[role=checkbox]').first()
  }
  const childCheckboxState = async (drawer: ReturnType<Page['locator']>): Promise<string> => {
    const child = treeText(drawer, permission)
    const node = child.locator(
      'xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " w-tree-node ")][1]',
    )
    return (await node.locator('[role=checkbox]').first().getAttribute('aria-checked')) ?? 'unknown'
  }
  async function openRoleEdit(): Promise<ReturnType<Page['locator']>> {
    const cell = table.getByText(account.roleName, { exact: true }).first()
    await expect(cell, '角色列表中找不到 B2 角色').toBeVisible({ timeout: 20_000 })
    const row = cell.locator('xpath=ancestor::tr[1]')
    await row.locator('button').filter({ hasText: '编辑' }).first().click()
    const drawer = page.locator('.w-drawer').first()
    await expect(drawer.getByText('更新角色')).toBeVisible({ timeout: 15_000 })
    return drawer
  }
  async function setPermission(
    drawer: ReturnType<Page['locator']>,
    want: boolean,
    label: string,
  ): Promise<void> {
    const cb = await permissionCheckbox(drawer)
    const state = await cb.getAttribute('aria-checked')
    if ((state === 'true') !== want) {
      await cb.click()
      await page.waitForTimeout(500)
    }
    const after = await cb.getAttribute('aria-checked')
    if ((after === 'true') !== want)
      throw new Error(`${label}: 勾选状态未达预期 ${want}，实际 ${after}`)
    const childState = await childCheckboxState(drawer)
    if ((childState === 'true') !== want)
      throw new Error(`${label}: updateProfile 子节点勾选状态未达预期 ${want}，实际 ${childState}`)
  }
  async function confirmDrawer(drawer: ReturnType<Page['locator']>, label: string): Promise<void> {
    // 只等待本次点击之后新增的响应：captured.entries 累积全量，不能命中上一次 PUT 20000。
    const startIndex = captured.entries.length
    await drawer.locator('.w-drawer-footer button').filter({ hasText: '确定' }).first().click()
    await waitForEnvelope(
      captured.entries,
      (entry) =>
        entry.method === 'PUT' &&
        entry.url.endsWith(`/system/role/${account.roleId}`) &&
        entry.code === 20000,
      30_000,
      startIndex,
    )
    mark(`${label}.put.success`)
  }

  const listResponse = page
    .waitForResponse(
      (response) =>
        response.url().includes('/system/role/list') && response.request().method() === 'POST',
      { timeout: 45_000 },
    )
    .catch(() => null)
  await navigateInApp(page, '/system/role')
  await listResponse
  await expect(table, '角色表未渲染').toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(1200)
  let drawer = await openRoleEdit()
  const checkboxBefore = await permissionCheckbox(drawer)
  const beforeChecked = await checkboxBefore.getAttribute('aria-checked')
  if (beforeChecked !== 'true')
    throw new Error(`前置失败：B2 角色初始未勾选 ${permission}（aria=${beforeChecked}）`)
  mark('web.role.drawer.open', { permissionChecked: beforeChecked })
  await page.waitForTimeout(1600)

  // ── 3. 手机：打开资料页 → 保存 1（20000）──────────────────────────────────────────
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'profile-entry')
  mobile = await waitForMobile(
    cdp,
    (state) => state.testids.includes('profile-nickname'),
    20_000,
    'profile loaded',
  )
  mark('mobile.profile.open', { hash: mobile.hash })
  await sleep(1300)
  await screenshot('01-mobile-profile-before')

  const cdpLive: Cdp = cdp as Cdp
  const appendNickname = async (suffix: string, label: string): Promise<void> => {
    await tapMobile(cdpLive, screenY, '[data-testid=profile-nickname]', `${label}-focus`)
    await sleep(250)
    await cdpLive.send('Input.insertText', { text: suffix })
    await sleep(450)
    const state = await cdpLive.evaluate<{ value: string; disabled: boolean }>(
      `(() => { const i = document.querySelector('[data-testid=profile-nickname]'); const b = document.querySelector('[data-testid=profile-save]'); return { value: i ? i.value : '', disabled: b ? b.disabled : true } })()`,
    )
    mark(`${label}.edited`, { nicknameLength: state.value.length, saveDisabled: state.disabled })
    if (state.disabled) throw new Error(`${label}: 编辑昵称后保存按钮仍禁用`)
  }
  const ensureBio = async (): Promise<void> => {
    // 服务端 DTO 对可选字符串仍加 IsNotEmpty：空 bio 会发 '' 触发 40099；录制前在界面里填一段非空简介。
    const current = await cdpLive.evaluate<string>(
      `(document.querySelector('[data-testid=profile-bio]')?.value || '').trim()`,
    )
    if (current !== '') return
    await tapMobile(cdpLive, screenY, '[data-testid=profile-bio]', 'bio-focus')
    await sleep(250)
    await cdpLive.send('Input.insertText', { text: 'Walnut 资料演示' })
    await sleep(400)
    const value = await cdpLive.evaluate<string>(
      `(document.querySelector('[data-testid=profile-bio]')?.value || '').trim()`,
    )
    if (value === '') throw new Error('bio 输入未生效')
    mark('mobile.bio.filled')
  }
  const waitProfileInfo = async (label: string): Promise<void> => {
    const started = Date.now()
    let text = ''
    while (Date.now() - started < 20_000) {
      text = await cdpLive.evaluate<string>(
        `(document.querySelector('[data-testid=profile-info]')?.textContent || '').trim()`,
      )
      if (text === '个人资料已更新') return
      await sleep(300)
    }
    throw new Error(`${label}: 未见到「个人资料已更新」，最后 info=${text}`)
  }
  const waitProfileError = async (label: string): Promise<string> => {
    const started = Date.now()
    let text = ''
    while (Date.now() - started < 25_000) {
      text = await cdpLive.evaluate<string>(
        `(document.querySelector('[data-testid=profile-error]')?.textContent || '').trim()`,
      )
      if (text !== '') return text
      await sleep(300)
    }
    throw new Error(`${label}: 未见到资料保存错误提示`)
  }

  await ensureBio()
  await appendNickname('A', 'save1')
  await tapMobile(cdp, screenY, '[data-testid=profile-save]', 'profile-save')
  await waitProfileInfo('save1')
  checks.mobileSaveBeforeOk = true
  mark('mobile.save1.ok', { info: '个人资料已更新' })
  await sleep(1200)
  await screenshot('02-mobile-save-ok')

  // ── 4. Web：取消勾选 updateProfile → 确定 → PUT 20000 → DB 校验 ────────────────────
  await setPermission(drawer, false, 'remove')
  mark('web.permission.unchecked')
  await page.waitForTimeout(500)
  await confirmDrawer(drawer, 'web.permission.remove')
  checks.webPermissionRemoved = true
  await page.waitForTimeout(1200)
  const removed = !(await roleHasMenu(account.roleId, account.menuId))
  checks.dbPermissionRemoved = removed
  mark('db.permission.removed', { removed })
  if (!removed) throw new Error('取消勾选并保存后 DB sys_role_menu 仍存在 updateProfile')
  await sleep(600)

  // ── 5. 手机：再保存（40120 自动刷新 → 40105）→ 不清会话 ────────────────────────────
  await ensureBio()
  await appendNickname('B', 'save2')
  await tapMobile(cdp, screenY, '[data-testid=profile-save]', 'profile-save')
  const deniedError = await waitProfileError('save2')
  checks.mobileSaveDeniedError = deniedError
  mark('mobile.save2.denied', { error: deniedError.slice(0, 120) })
  await sleep(1200)
  await screenshot('03-mobile-save-denied')
  await sleep(800)

  await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'back-home-after-denied')
  mobile = await waitForMobile(cdp, (state) => state.home, 12_000, 'home after denied')
  const keptUser = await cdp.evaluate<string>(
    `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
  )
  checks.mobileSessionKept = keptUser === account.userName
  checks.mobileSessionKeptUser = keptUser
  mark('mobile.session.kept', { user: keptUser })
  if (!checks.mobileSessionKept) throw new Error('40105 后手机会话丢失')
  await sleep(1400)
  await screenshot('04-mobile-home-still-logged-in')

  // ── 6. Web：重新编辑角色 → 恢复勾选 → PUT 20000 → DB 校验 ─────────────────────────
  drawer = await openRoleEdit()
  const checkboxRestore = await permissionCheckbox(drawer)
  const uncheckedNow = await checkboxRestore.getAttribute('aria-checked')
  mark('web.restore.checkbox.state', { ariaChecked: uncheckedNow })
  if (uncheckedNow === 'true') throw new Error('恢复前权限仍为已勾选，取消未持久化')
  await setPermission(drawer, true, 'restore')
  mark('web.restore.unchecked-to-checked')
  await page.waitForTimeout(500)
  await confirmDrawer(drawer, 'web.permission.restore')
  checks.webPermissionRestored = true
  await page.waitForTimeout(1200)
  const restored = await roleHasMenu(account.roleId, account.menuId)
  checks.dbPermissionRestored = restored
  mark('db.permission.restored', { restored })
  if (!restored) throw new Error('恢复勾选并保存后 DB sys_role_menu 仍缺少 updateProfile')
  await sleep(600)

  // ── 7. 手机：重新进入资料页 → 保存 3（20000）──────────────────────────────────────
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'profile-entry-after-restore')
  mobile = await waitForMobile(
    cdp,
    (state) => state.testids.includes('profile-nickname'),
    20_000,
    'profile reloaded after restore',
  )
  mark('mobile.profile.reloaded', { hash: mobile.hash })
  await sleep(700)
  await ensureBio()
  await appendNickname('C', 'save3')
  await tapMobile(cdp, screenY, '[data-testid=profile-save]', 'profile-save')
  await waitProfileInfo('save3')
  checks.mobileSaveAfterOk = true
  mark('mobile.save3.ok', { info: '个人资料已更新' })
  await sleep(1400)
  await screenshot('05-mobile-save-restored')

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
  // 失败补偿：若权限在流程中断时仍处于移除状态，恢复 sys_role_menu 的 updateProfile 授权。
  const accountsForCleanup = JSON.parse(
    readFileSync(path.join(REPO, 'verification-artifacts/round19/recording/accounts.json'), 'utf8'),
  ) as { s07: S07Account }
  const targetRole = accountsForCleanup.s07
  try {
    const stillHas = await roleHasMenu(targetRole.roleId, targetRole.menuId)
    if (!stillHas) {
      await withPg(async (pg) => {
        await pg.query(
          'INSERT INTO sys_role_menu (role_id, menu_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [targetRole.roleId, targetRole.menuId],
        )
      })
      mark('recovery.role-permission-restored', { roleId: targetRole.roleId })
    }
  } catch (error) {
    mark('recovery.role-permission.failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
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
