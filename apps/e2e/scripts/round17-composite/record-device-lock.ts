import type { BrowserContext, Page } from '@playwright/test'
/**
 * Round17 · 跨端分栏真实联动录制（Web 真实 UI × Android AVD 已登录会话）：
 * Web 设备管理锁定设备 → 手机受保护请求 40606 进入锁定页 → Web 解锁 → 手机重新检测恢复。
 * 前置：AVD 已登录首页；default E2E 后端 3001、静态代理 4173 在跑；`.auth/credentials.json` 就绪。
 * 运行：`node apps/e2e/scripts/round17-composite/record-device-lock.ts`
 * 输出：`verification-artifacts/round17/composite-video/real-linkage/`。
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
import { deleteDeviceScopedKeys, deleteRiskDeviceState, withRedis } from '../../lib/redis.ts'
import {
  captureEnvelopes,
  completeSensitiveVerifyWithTotp,
  loginViaUI,
  SIDEBAR_MENU_SELECTOR,
  waitForEnvelope,
} from '../../lib/ui.ts'
import { readCredentials, WEB_ORIGIN } from '../../scripts/env.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round17/composite-video/real-linkage')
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
const REMOTE_RECORDING = '/sdcard/r17-composite-device-lock.mp4'
const DEVICE_NAME_FALLBACK = process.env.COMPOSITE_DEVICE_NAME ?? ''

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

async function main(): Promise<void> {
  // 清掉上一次原始录制，避免合成时拿错文件。
  for (const dir of [WEB_RAW_DIR, MOBILE_RAW_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  rmSync(REMOTE_RECORDING, { force: true })

  const credentials = readCredentials()
  mark('run.start', { webOrigin: WEB_ORIGIN, adb: ADB, serial: SERIAL })

  // ── 0. 手机 WebView CDP：读 deviceId，定位 DB 行，确保停在首页 ─────────────────────
  const appPid = adbShell(`pidof ${APP_ID}`).trim()
  if (!appPid) throw new Error(`${APP_ID} 未在前台运行；请先用 AVD 登录到已登录首页`)
  try {
    runAdb(['forward', '--remove', `tcp:${CDP_PORT}`])
  } catch {
    /* 没有旧 forward 时 adb 可能返回非零 */
  }
  runAdb(['forward', `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${appPid}`])
  await sleep(600)
  const connected = await connectCdp()
  cdp = connected.cdp
  const screenY = connected.screenY
  let mobile = await waitForMobile(
    cdp,
    (state) => state.home || state.profile || state.lockedPage,
    20_000,
    'mobile app shell',
  )
  if (!mobile.deviceId) throw new Error('WebView localStorage 没有 WALNUT_MOBILE_APP_DEVICE_ID')
  target = await loadDeviceRow(mobile.deviceId)
  if (!target) throw new Error(`sys_device 没有 AVD 设备行：${mobile.deviceId}`)
  if (target.locked)
    throw new Error(`前置失败：AVD 设备 ${target.device_name} 已处于锁定态，请先恢复`)
  if (DEVICE_NAME_FALLBACK && target.device_name !== DEVICE_NAME_FALLBACK) {
    throw new Error(
      `AVD 设备名 ${target.device_name} 与预期 ${DEVICE_NAME_FALLBACK} 不一致（deviceId=${mobile.deviceId}）`,
    )
  }
  mark('target.device', {
    id: target.id,
    deviceId: target.device_id,
    deviceName: target.device_name,
    locked: target.locked,
  })

  // 手机回到已登录首页，作为录制起点（若在个人资料页，点真实「返回」按钮）。
  if (mobile.profile) {
    await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'profile-back')
    await waitForMobile(cdp, (state) => state.home, 12_000, 'home before recording')
  } else if (mobile.lockedPage) {
    throw new Error('前置失败：手机当前停在设备锁定页，请先恢复首页')
  }

  // 前置探针：从首页点进个人资料再返回，确认手机端会话真的可用（避免录完才发现 401）。
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'preflight-profile-entry')
  mobile = await waitForMobile(
    cdp,
    (state) => state.profile || state.testids.includes('login-screen'),
    20_000,
    'preflight profile',
  )
  if (!mobile.profile) {
    throw new Error(
      '前置失败：AVD 手机会话已失效（点个人资料落到登录页）；先运行 prepare-mobile-session.ts',
    )
  }
  await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'preflight-profile-back')
  await waitForMobile(cdp, (state) => state.home, 12_000, 'home after preflight')
  mark('mobile.session.preflight.ok')
  await sleep(400)

  // ── 1. 开始手机屏幕录制（真机 adb screenrecord） ────────────────────────────────────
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

  // ── 2. Web：真实 UI 登录 + 设备管理搜索 / 详情 / 锁定（含 40119 TOTP step-up）─────
  browser = await chromium.launch({ headless: true })
  const webStartedAt = Date.now()
  mark('web.record.start', { wall: new Date(webStartedAt).toISOString() })
  context = await newBrowserContext(browser, {
    realIp: uniqueLocalIp(),
    viewport: { width: 1440, height: 900 },
    video: { dir: WEB_RAW_DIR, size: { width: 1440, height: 900 } },
  })
  const page = await context.newPage()
  webPage = page
  // 录制专用脱敏：TOTP / 备用码输入框按圆点显示（只在录制 context 生效，不改产品代码）。
  // 对应 round5 视频的同一手法；登录 MFA 输入与 40119 全局二次验证的验证码框都覆盖。
  await context.addInitScript(() => {
    const css =
      '[data-testid="mfa-code-input"],[data-testid="verify-auth-code"] input{-webkit-text-security:disc !important;letter-spacing:.28em !important}'
    const add = () => {
      if (document.querySelector('style[data-video-redact]')) return
      const style = document.createElement('style')
      style.setAttribute('data-video-redact', '1')
      style.textContent = css
      ;(document.head ?? document.documentElement).appendChild(style)
    }
    if (document.head) add()
    else document.addEventListener('DOMContentLoaded', add, { once: true })
  })

  await loginViaUI(page)
  webDeviceId = await resolveDeviceId(page)
  mark('web.login.done', { deviceId: webDeviceId })

  const captured = captureEnvelopes(page)
  const listResponse = page.waitForResponse(
    (response) =>
      response.url().includes('/system/device/list') && response.request().method() === 'POST',
    { timeout: 45_000 },
  )
  await page.goto('/system/device')
  const listBody = (await (await listResponse).json()) as { code?: number }
  await page.locator(SIDEBAR_MENU_SELECTOR).first().waitFor({ state: 'visible', timeout: 30_000 })
  mark('web.device.list', { code: listBody.code })
  await page.waitForTimeout(1000)

  const queryForm = page.locator('form').first()
  const nameInput = queryForm.locator('input').first()
  await nameInput.waitFor({ state: 'visible', timeout: 15_000 })
  await nameInput.fill(target.device_name)
  const searchedList = page.waitForResponse(
    (response) =>
      response.url().includes('/system/device/list') && response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await nameInput.press('Enter')
  await searchedList
  mark('web.device.search', { deviceName: target.device_name })
  const card = page.locator('.w-card').filter({ hasText: target.device_name }).first()
  await expect(card, '搜索后设备卡片不可见').toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(1400)

  // 打开详情抽屉（真实列表按钮 → GET /system/device/:id）
  const readResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/system/device/${target!.id}`) &&
      response.request().method() === 'GET',
    { timeout: 30_000 },
  )
  await card.locator('button').first().click()
  await readResponse
  const drawer = page.locator('.w-drawer')
  const footerButtons = drawer.locator('.w-drawer-footer button')
  await expect(footerButtons.first(), '详情抽屉 footer 按钮未出现').toBeVisible({ timeout: 20_000 })
  await expect(drawer.getByText(target.device_id, { exact: true }).first()).toBeVisible({
    timeout: 15_000,
  })
  const firstFooterText = ((await footerButtons.first().textContent()) ?? '').trim()
  mark('web.device.drawer', { firstFooterText })
  if (!firstFooterText.includes('锁定'))
    throw new Error(`详情抽屉首按钮不是「锁定」：${firstFooterText}`)
  await page.waitForTimeout(1600)

  // 锁定：footer 首按钮 → 确认框 → 40119 → TOTP step-up → 20000
  const lockPath = `/system/device/${target.id}/lock`
  await footerButtons.first().click()
  const confirmButton = page.locator('.w-dialog__action button:visible').last()
  await expect(confirmButton, '锁定确认框未出现').toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(900)
  await confirmButton.click()
  mark('web.lock.confirm.clicked')
  await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(lockPath) && entry.code === 40119,
    30_000,
  )
  mark('web.lock.40119')
  await completeSensitiveVerifyWithTotp(page, credentials.totpSecret)
  mark('web.lock.stepup.done')
  await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(lockPath) && entry.code === 20000,
    45_000,
  )
  mark('web.lock.success')
  await page.waitForTimeout(1200)

  const lockedRow = await loadDeviceRow(target.device_id)
  if (!lockedRow?.locked) throw new Error('UI 锁定后 DB sys_device.locked 仍为 false')
  mark('db.locked.verified', { locked: lockedRow.locked, banned: lockedRow.banned })

  // ── 3. 手机：点个人资料 → 真 40606 → /device-locked ───────────────────────────────
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'profile-entry')
  mobile = await waitForMobile(cdp, (state) => state.lockedPage, 25_000, 'device-locked page')
  mark('mobile.device-locked.visible', { hash: mobile.hash })
  await sleep(2600)
  await screenshot('01-mobile-device-locked')

  // ── 4. Web：重新打开详情 → 解锁（再次 40119 TOTP step-up）──────────────────────────
  await page.waitForTimeout(600)
  let cardAfterLock = page.locator('.w-card').filter({ hasText: target.device_name }).first()
  const cardVisible = await cardAfterLock
    .waitFor({ state: 'visible', timeout: 8_000 })
    .then(() => true)
    .catch(() => false)
  if (!cardVisible) {
    // 列表刷新后过滤条件可能被重置：重新按设备名搜索。
    await nameInput.fill(target.device_name)
    const again = page.waitForResponse(
      (response) =>
        response.url().includes('/system/device/list') && response.request().method() === 'POST',
      { timeout: 30_000 },
    )
    await nameInput.press('Enter')
    await again
    cardAfterLock = page.locator('.w-card').filter({ hasText: target.device_name }).first()
    await expect(cardAfterLock, '锁定后重新搜索不到设备卡片').toBeVisible({ timeout: 20_000 })
  }
  await page.waitForTimeout(700)
  const readAgain = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/system/device/${target!.id}`) &&
      response.request().method() === 'GET',
    { timeout: 30_000 },
  )
  await cardAfterLock.locator('button').first().click()
  await readAgain
  const drawer2 = page.locator('.w-drawer')
  const footerButtons2 = drawer2.locator('.w-drawer-footer button')
  await expect(footerButtons2.first(), '解锁抽屉 footer 按钮未出现').toBeVisible({
    timeout: 20_000,
  })
  await expect(drawer2.getByText(target.device_id, { exact: true }).first()).toBeVisible({
    timeout: 15_000,
  })
  const unlockText = ((await footerButtons2.first().textContent()) ?? '').trim()
  mark('web.unlock.drawer', { firstFooterText: unlockText })
  if (!unlockText.includes('解锁'))
    throw new Error(`已锁定设备的详情首按钮不是「解锁」：${unlockText}`)
  await page.waitForTimeout(1600)

  const unlockPath = `/system/device/${target.id}/unlock`
  await footerButtons2.first().click()
  const confirmUnlock = page.locator('.w-dialog__action button:visible').last()
  await expect(confirmUnlock, '解锁确认框未出现').toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(900)
  await confirmUnlock.click()
  mark('web.unlock.confirm.clicked')
  await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(unlockPath) && entry.code === 40119,
    30_000,
  )
  mark('web.unlock.40119')
  await completeSensitiveVerifyWithTotp(page, credentials.totpSecret)
  mark('web.unlock.stepup.done')
  await waitForEnvelope(
    captured.entries,
    (entry) => entry.url.endsWith(unlockPath) && entry.code === 20000,
    45_000,
  )
  mark('web.unlock.success')
  await page.waitForTimeout(1000)

  const unlockedRow = await loadDeviceRow(target.device_id)
  if (unlockedRow?.locked !== false) throw new Error('UI 解锁后 DB sys_device.locked 仍为 true')
  mark('db.unlocked.verified', { locked: unlockedRow.locked })

  // ── 5. 手机：点「重新检测」→ 受保护请求成功 → 回首页 → 个人资料恢复 ─────────────────
  await tapMobile(cdp, screenY, '[data-testid=device-locked-recheck]', 'device-locked-recheck')
  mobile = await waitForMobile(cdp, (state) => state.home, 25_000, 'home after recheck')
  mark('mobile.home.visible', { hash: mobile.hash })
  await sleep(1200)
  await screenshot('02-mobile-home-after-unlock')
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'profile-entry-after-unlock')
  mobile = await waitForMobile(cdp, (state) => state.profile, 20_000, 'profile after unlock')
  mark('mobile.profile.recovered', { hash: mobile.hash })
  await sleep(2400)
  await screenshot('03-mobile-profile-recovered')

  captured.stop()
  mark('run.flow.complete')
  writeFileSync(
    path.join(OUT, 'checks.json'),
    `${JSON.stringify(
      {
        lockedAfterWebLock: lockedRow.locked,
        bannedAfterWebLock: lockedRow.banned,
        unlockedAfterWebUnlock: unlockedRow.locked,
        mobileLockedPageSeen: true,
        mobileRecoveredToHome: true,
        mobileProfileRecovered: true,
        target: { id: target.id, deviceId: target.device_id, deviceName: target.device_name },
      },
      null,
      2,
    )}\n`,
  )
}

/** 收尾读取用：模块级 `let` 在顶层控制流里会被 TS 窄化成 null，用函数拿声明类型。 */
function cleanupHandles(): {
  target: TargetDeviceRow | null
  browser: Awaited<ReturnType<typeof chromium.launch>> | null
  context: BrowserContext | null
  webPage: Page | null
  mobileRecording: ChildProcess | null
  cdp: Cdp | null
} {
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
  // 收尾 1：停止手机录屏并拉回文件（失败也保留已有录制）。
  if (handles.mobileRecording) {
    mark('mobile.record.stop')
    await stopScreenrecord(handles.mobileRecording)
    try {
      const pulled = spawnSync(
        ADB,
        ['-s', SERIAL, 'pull', REMOTE_RECORDING, path.join(MOBILE_RAW_DIR, 'screenrecord.mp4')],
        {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 60_000,
        },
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
  // 收尾 2：关闭浏览器，让 Playwright 写完 WebM，并改名成稳定文件名。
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
  // 收尾 3：若流程中途失败且设备仍锁着，用 DB + Redis 缓存补偿恢复（非演示路径，只做清理）。
  const targetDevice = handles.target
  if (targetDevice) {
    const row = await loadDeviceRow(targetDevice.device_id).catch(() => null)
    if (row?.locked) {
      await withPg(async (pg) => {
        await pg.query('UPDATE sys_device SET locked = false WHERE device_id = $1', [
          targetDevice.device_id,
        ])
      })
      await withRedis(async (client) => {
        await client.del([`SYSTEM:DEVICE:${targetDevice.device_id}`])
      })
      mark('recovery.db-unlock', { deviceName: targetDevice.device_name })
    }
  }
  if (webDeviceId) await cleanupWebDevice(webDeviceId)
  const cleanupCdp = handles.cdp
  if (cleanupCdp) {
    try {
      const state = await mobileState(cleanupCdp)
      if (state.lockedPage) {
        // 手机还停在锁定页时，尽量通过真实「重新检测」恢复（仅补偿）。
        await tapMobile(cleanupCdp, 128, '[data-testid=device-locked-recheck]', 'recovery-recheck')
        await sleep(2000)
        mark('recovery.mobile-recheck', { testids: (await mobileState(cleanupCdp)).testids })
      }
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
