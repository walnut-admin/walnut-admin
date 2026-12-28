/**
 * Round19 · S08 跨端真实联动录制（Policy Center 全局 OPAQUE 开关 → Mobile 登录页）：
 * 左 Web 管理端 root（app.auth.opaque authEnable 1→0→1，原因 + 40119 TOTP + 20000 revision）；
 * 右 Android AVD 登录页（重开 App 后密码 tab 消失 / 恢复，capabilities opaque.enabled 同步）。
 * 证据补充：关闭期在 WebView 以有效 CAP 直提旧入口 /auth/opaque/login/start → 50301；基线 → 40103。
 * 前置：stage 后端 :3001、静态代理 :4173、AVD、APK 指向 10.0.2.2:3001、authEnable=1。
 * 安全边界：root 口令 / TOTP / CAP token 不入事件或日志；录后必须恢复 1，失败时 cleanup 先回滚。
 * LINK: verification-artifacts/round19/recording/SCENARIO-LIST.md（S08）
 */
import type { Browser, BrowserContext, Page } from '@playwright/test'
import type { ChildProcess } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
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
import { withPg } from '../../lib/pg.ts'
import { rootClient } from '../../lib/protocol/root-client.ts'
import { SIGN_USER_AGENT } from '../../lib/protocol/sign.ts'
import {
  captureEnvelopes,
  completeSensitiveVerifyWithTotp,
  loginViaUI,
  navigateInApp,
  waitForEnvelope,
} from '../../lib/ui.ts'
import { readCredentials, WEB_ORIGIN } from '../../scripts/env.ts'
import { installRecordingRedaction } from './redaction.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s08-policy-opaque')
const WEB_RAW_DIR = path.join(OUT, 'web-raw')
const MOBILE_RAW_DIR = path.join(OUT, 'mobile-raw')
const SHOTS_DIR = path.join(OUT, 'screenshots')
const LOG_DIR = path.join(OUT, 'logs')

const ADB = path.join(
  process.env.ANDROID_HOME ?? 'C:/Users/tron/AppData/Local/walnut-android/sdk',
  'platform-tools',
  'adb.exe',
)
const SERIAL = process.env.ANDROID_SERIAL ?? 'emulator-5554'
const CDP_PORT = 9222
const APP_ID = 'com.walnut.mobile'
const REMOTE_RECORDING = '/sdcard/r19-s08-policy-opaque.mp4'
const KEY = 'app.auth.opaque'
const ACCOUNTS_PATH = path.join(REPO, 'verification-artifacts/round19/recording/accounts.json')

const credentials = readCredentials()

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

/** WebView Chrome DevTools Protocol（adb forward + WebSocket）。 */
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

interface LoginSnapshot {
  login: boolean
  passwordTab: boolean
  footerOn: boolean
  footerOff: boolean
  footerText: string
  deviceId: string
}
async function loginSnapshot(cdp: Cdp): Promise<LoginSnapshot> {
  return cdp.evaluate<LoginSnapshot>(`(() => {
    const text = (document.body.textContent || '').replace(/\\s+/g, ' ')
    const footerOn = text.includes('支持验证码 / 密码登录')
    const footerOff = text.includes('支持验证码登录')
    return {
      login: !!document.querySelector('[data-testid=login-screen]'),
      passwordTab: !!document.querySelector('[data-testid=login-password-tab]'),
      footerOn,
      footerOff,
      footerText: footerOn ? '支持验证码 / 密码登录' : footerOff ? '支持验证码登录' : '',
      deviceId: localStorage.getItem('WALNUT_MOBILE_APP_DEVICE_ID') || '',
    }
  })()`)
}
async function waitLoginCapabilities(
  cdp: Cdp,
  expectOn: boolean,
  timeoutMs: number,
): Promise<LoginSnapshot> {
  const started = Date.now()
  let last: LoginSnapshot | undefined
  while (Date.now() - started < timeoutMs) {
    try {
      last = await loginSnapshot(cdp)
      const ok = expectOn
        ? last.login && last.passwordTab && last.footerOn
        : last.login && !last.passwordTab && last.footerOff
      if (ok) {
        // 登录页 onMounted 的 capabilities 是异步的：稳定后再确认一次，避免读到加载前状态
        await sleep(1600)
        last = await loginSnapshot(cdp)
        const stable = expectOn
          ? last.login && last.passwordTab && last.footerOn
          : last.login && !last.passwordTab && last.footerOff
        if (stable) return last
      }
    } catch {
      /* WebView 启动 / 路由切换瞬间 */
    }
    await sleep(350)
  }
  throw new Error(
    `timeout waiting for login capabilities (expectOn=${expectOn}); last=${JSON.stringify(last)}`,
  )
}

interface MobileCapabilitiesSnapshot {
  httpStatus: number
  code?: number
  opaque?: boolean | null
}
async function mobileCapabilities(cdp: Cdp): Promise<MobileCapabilitiesSnapshot> {
  return cdp.evaluate<MobileCapabilitiesSnapshot>(`(async () => {
    const base = 'http://10.0.2.2:3001/w/v1'
    const h = {
      'x-client-type': 'mobile-app',
      'x-device-id': localStorage.getItem('WALNUT_MOBILE_APP_DEVICE_ID') || '',
      'X-Fingerprint': localStorage.getItem('WALNUT_MOBILE_APP_FINGERPRINT') || '',
      'Accept-Language': 'zh_CN',
    }
    const r = await fetch(base + '/auth/capabilities', { headers: h })
    let j = null
    try { j = await r.json() } catch {}
    return { httpStatus: r.status, code: j?.code, opaque: j?.data?.channels?.opaque?.enabled ?? null }
  })()`)
}

interface OpaqueStartProbe {
  capTokenLen: number
  httpStatus: number
  code?: number
  msg?: string
}
/** 旧入口直接提交：在 WebView 内用自托管 cap widget 求有效 CAP token，再 POST 占位 OPAQUE 消息。 */
async function directOpaqueStart(cdp: Cdp, identifier: string): Promise<OpaqueStartProbe> {
  return cdp.evaluate<OpaqueStartProbe>(`(async () => {
    const base = 'http://10.0.2.2:3001/w/v1'
    const h = {
      'x-client-type': 'mobile-app',
      'x-device-id': localStorage.getItem('WALNUT_MOBILE_APP_DEVICE_ID') || '',
      'X-Fingerprint': localStorage.getItem('WALNUT_MOBILE_APP_FINGERPRINT') || '',
      'Accept-Language': 'zh_CN',
    }
    const out = { capTokenLen: 0, httpStatus: 0, code: 0, msg: '' }
    try {
      const origin = location.origin
      window.CAP_CUSTOM_WASM_URL = origin + '/vendor/cap/cap_wasm.js'
      if (typeof window.Cap !== 'function') {
        await new Promise((res, rej) => {
          const s = document.createElement('script')
          s.src = origin + '/vendor/cap/widget@0.1.25.js'
          s.onload = res
          s.onerror = () => rej(new Error('cap widget load failed'))
          document.head.appendChild(s)
        })
      }
      const el = document.createElement('cap-widget')
      el.style.display = 'none'
      document.documentElement.appendChild(el)
      const cap = new window.Cap({ apiEndpoint: base + '/security/cap/' }, el)
      const r = await cap.solve()
      const token = (typeof r?.token === 'string' && r.token) || cap.token || ''
      out.capTokenLen = token.length
      try { cap.reset?.() } catch {}
      el.remove()
      const resp = await fetch(base + '/auth/opaque/login/start', {
        method: 'POST',
        headers: { ...h, 'Content-Type': 'application/json', 'x-cap-token': token },
        body: JSON.stringify({ identifier: ${JSON.stringify(identifier)}, identifierType: 'userName', start: 'AAAA' }),
      })
      out.httpStatus = resp.status
      const j = await resp.json()
      out.code = typeof j?.code === 'number' ? j.code : 0
      out.msg = typeof j?.msg === 'string' ? j.msg : ''
    } catch (e) {
      out.msg = String(e)
    }
    return out
  })()`)
}

interface PolicyMutationResponse {
  code?: number
  msg?: string
  data?: {
    revision?: {
      id?: string
      kind?: string
      reason?: string
      version?: number
      actorName?: string
    }
    effective?: {
      value?: { authEnable?: number; register?: number; forget?: number; change?: number }
      version?: number
      source?: string
    }
  }
}

interface S08Checks {
  baselineAuthEnable: number
  baselinePolicyVersion: number
  baselinePolicySource: string
  baselinePolicyMode: string
  baselineDbVersion: number
  baselineCapabilitiesOpaque: boolean
  baselinePasswordTabVisible: boolean
  baselineFooterText: string
  baselineOpaqueStartCode: number
  baselineOpaqueStartMsg: string
  offFirstCode: number
  offSaveCode: number
  offRevisionId: string
  offRevisionVersion: number
  offRevisionReason: string
  offRevisionActor: string
  offEffectiveAuthEnable: number
  offEffectiveVersion: number
  offDbVersion: number
  offDbAuthEnable: number
  offCapabilitiesOpaque: boolean | null
  offPasswordTabVisible: boolean
  offFooterText: string
  offOpaqueStartCode: number
  offOpaqueStartMsg: string
  onFirstCode: number
  onSaveCode: number
  restoredRevisionId: string
  restoredRevisionVersion: number
  restoredEffectiveAuthEnable: number
  restoredEffectiveVersion: number
  restoredDbVersion: number
  restoredDbAuthEnable: number
  restoredCapabilitiesOpaque: boolean | null
  restoredPasswordTabVisible: boolean
  restoredFooterText: string
  mobileReloads: number
  policyRestored: boolean
  cleanupRestoreCode: number
  target: { id: string; deviceId: string; deviceName: string } | null
}

const checks: S08Checks = {
  baselineAuthEnable: -1,
  baselinePolicyVersion: -1,
  baselinePolicySource: '',
  baselinePolicyMode: '',
  baselineDbVersion: -1,
  baselineCapabilitiesOpaque: false,
  baselinePasswordTabVisible: false,
  baselineFooterText: '',
  baselineOpaqueStartCode: 0,
  baselineOpaqueStartMsg: '',
  offFirstCode: 0,
  offSaveCode: 0,
  offRevisionId: '',
  offRevisionVersion: 0,
  offRevisionReason: '',
  offRevisionActor: '',
  offEffectiveAuthEnable: -1,
  offEffectiveVersion: 0,
  offDbVersion: -1,
  offDbAuthEnable: -1,
  offCapabilitiesOpaque: null,
  offPasswordTabVisible: false,
  offFooterText: '',
  offOpaqueStartCode: 0,
  offOpaqueStartMsg: '',
  onFirstCode: 0,
  onSaveCode: 0,
  restoredRevisionId: '',
  restoredRevisionVersion: 0,
  restoredEffectiveAuthEnable: -1,
  restoredEffectiveVersion: 0,
  restoredDbVersion: -1,
  restoredDbAuthEnable: -1,
  restoredCapabilitiesOpaque: null,
  restoredPasswordTabVisible: false,
  restoredFooterText: '',
  mobileReloads: 0,
  policyRestored: false,
  cleanupRestoreCode: 0,
  target: null,
}

const policyResponses: PolicyMutationResponse[] = []
let browser: Browser | null = null
let context: BrowserContext | null = null
let webPage: Page | null = null
let captured: ReturnType<typeof captureEnvelopes> | null = null
let webDeviceId = ''
let mobileRecording: ChildProcess | null = null
let cdp: Cdp | null = null
let screenY = 128
let hadFailure = false

async function readPolicyDb(): Promise<{
  value: { authEnable?: number; register?: number; forget?: number; change?: number }
  version: number
} | null> {
  return withPg(async (pg) => {
    const { rows } = await pg.query<{
      value: { authEnable?: number; register?: number; forget?: number; change?: number }
      version: number
    }>('SELECT value, version FROM sys_policy_value WHERE policy_key = $1', [KEY])
    return rows[0] ?? null
  })
}

function installPolicyResponseCapture(page: Page): void {
  page.on('response', (response) => {
    if (
      !response.url().includes('/system/policy-center/app-settings') ||
      response.request().method() !== 'PATCH'
    ) {
      return
    }
    void response
      .json()
      .then((body: PolicyMutationResponse) => {
        policyResponses.push(body)
        mark('web.policy.response', {
          code: body.code ?? 0,
          revisionVersion: body.data?.revision?.version ?? null,
          effectiveVersion: body.data?.effective?.version ?? null,
          authEnable: body.data?.effective?.value?.authEnable ?? null,
        })
      })
      .catch(() => undefined)
  })
}

async function screenshotWeb(name: string): Promise<void> {
  if (!webPage) throw new Error('web page not ready')
  const local = path.join(SHOTS_DIR, `${name}.png`)
  await webPage.screenshot({ path: local })
  mark('web.screenshot', { name, bytes: existsSync(local) ? statSync(local).size : 0 })
}

async function filterPolicyKey(key: string): Promise<void> {
  if (!webPage) throw new Error('web page not ready')
  await webPage.locator('.w-base-selection').first().click()
  await webPage.waitForTimeout(500)
  await webPage.keyboard.type(key)
  await webPage.waitForTimeout(900)
  const option = webPage.locator('.w-base-select-option').filter({ hasText: key }).first()
  await expect(option).toBeVisible({ timeout: 10_000 })
  await option.click()
  await webPage.waitForTimeout(400)
  const effectiveResponse = webPage
    .waitForResponse((response) => response.url().includes('/system/policy-center/effective'), {
      timeout: 25_000,
    })
    .catch(() => null)
  await webPage.locator('button').filter({ hasText: '应用筛选' }).first().click()
  await effectiveResponse
  await webPage.waitForTimeout(1500)
  await expect(webPage.locator('tbody tr').filter({ hasText: key }).first()).toBeVisible({
    timeout: 15_000,
  })
}

/** 通过 Policy Center 真实 UI 把 authEnable 改为 value（1→0 或 0→1）：填原因 → 保存 → 40119 → TOTP → 20000。 */
async function setOpaqueViaUi(
  value: 0 | 1,
  reason: string,
): Promise<{ firstCode: number; response: PolicyMutationResponse }> {
  if (!webPage || !captured) throw new Error('web page not ready')
  const row = webPage.locator('tbody tr').filter({ hasText: KEY }).first()
  await expect(row).toBeVisible({ timeout: 15_000 })
  await row.locator('button').filter({ hasText: '编辑' }).first().click()
  const drawer = webPage.locator('.w-drawer')
  await expect(drawer).toBeVisible({ timeout: 15_000 })
  await webPage.waitForTimeout(600)
  const firstInput = drawer.locator('.w-input-number input').first()
  await firstInput.click()
  await firstInput.fill(String(value))
  await webPage.keyboard.press('Tab')
  await webPage.waitForTimeout(300)
  await drawer.locator('textarea').first().fill(reason)
  await webPage.waitForTimeout(500)
  mark('web.policy.edit', { value, reasonLength: reason.length, drawerOpen: true })
  const save = drawer.locator('.w-drawer-footer button').filter({ hasText: '保存' }).first()
  await expect(save).toBeEnabled({ timeout: 10_000 })
  const fromIndex = captured.entries.length
  const responseFrom = policyResponses.length
  await save.click()
  const firstEnvelope = await waitForEnvelope(
    captured.entries,
    (entry) =>
      entry.url.includes('/system/policy-center/app-settings') &&
      entry.method === 'PATCH' &&
      (entry.code === 40119 || entry.code === 20000),
    30_000,
    fromIndex,
  )
  mark('web.policy.first-response', { value, code: firstEnvelope.code })
  if (firstEnvelope.code === 40119) {
    await sleep(350)
    await completeSensitiveVerifyWithTotp(webPage, credentials.totpSecret)
    await waitForEnvelope(
      captured.entries,
      (entry) =>
        entry.url.includes('/system/policy-center/app-settings') &&
        entry.method === 'PATCH' &&
        entry.code === 20000,
      30_000,
      fromIndex,
    )
    mark('web.policy.totp.done', { value })
  }
  await expect(drawer).toBeHidden({ timeout: 20_000 })
  let finalResponse: PolicyMutationResponse | undefined
  for (let i = 0; i < 80; i++) {
    finalResponse = policyResponses
      .slice(responseFrom)
      .reverse()
      .find((body) => body.code === 20000)
    if (finalResponse !== undefined) break
    await sleep(250)
  }
  if (finalResponse === undefined) throw new Error('未采集到 app-settings PATCH 20000 响应')
  await expect
    .poll(
      async () =>
        (
          (await webPage!.locator('tbody tr').filter({ hasText: KEY }).first().textContent()) ?? ''
        ).replace(/\s+/g, ' '),
      { timeout: 15_000 },
    )
    .toMatch(new RegExp(`"authEnable"\\s*:\\s*${value}`))
  await webPage.waitForTimeout(900)
  return { firstCode: firstEnvelope.code ?? 0, response: finalResponse }
}

/** 重开 Android App（真实 force-stop → launcher 启动 → 重新连接 WebView CDP）。 */
async function relaunchMobile(tag: string): Promise<void> {
  mark('mobile.relaunch.start', { tag })
  try {
    cdp?.close()
  } catch {
    /* already closed */
  }
  cdp = null
  adbShell(`am force-stop ${APP_ID}`)
  await sleep(1200)
  mark('mobile.force-stopped', { tag })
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
  if (pid === '') throw new Error('App 重开后未取得 pid')
  await sleep(500)
  try {
    runAdb(['forward', '--remove', `tcp:${CDP_PORT}`])
  } catch {
    /* no existing forward */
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
  if (connected === null) throw new Error('App 重开后无法连接 WebView CDP')
  cdp = connected.cdp
  screenY = connected.screenY
  mark('mobile.relaunched', { tag, pid })
}

async function main(): Promise<void> {
  for (const dir of [WEB_RAW_DIR, MOBILE_RAW_DIR, SHOTS_DIR, LOG_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  try {
    adbShell(`rm -f ${REMOTE_RECORDING}`)
  } catch {
    /* ignore */
  }
  policyResponses.length = 0
  mark('run.start', { scenario: 'S08-policy-opaque', webOrigin: WEB_ORIGIN })
  const accounts = JSON.parse(readFileSync(ACCOUNTS_PATH, 'utf8')) as {
    s02: { userName: string; userId: string }
  }
  const account = accounts.s02

  // ── 0. 基线：root 协议读取 Policy Center effective（在 Web UI 登录前，避免同端会话替换）──
  const root = await rootClient()
  let baseline: {
    value?: { authEnable?: number }
    version?: number
    source?: string
    mode?: string
  } | null = null
  try {
    const effective = await root.root<{
      items: Array<{
        value?: { authEnable?: number }
        version?: number
        source?: string
        mode?: string
      }>
    }>('GET', `/system/policy-center/effective?key=${KEY}`)
    baseline = effective.items[0] ?? null
  } finally {
    await flushTrackedDevices()
  }
  if (baseline?.value?.authEnable !== 1) {
    throw new Error(`前置失败：${KEY}.authEnable 基线不是 1（${JSON.stringify(baseline)}）`)
  }
  checks.baselineAuthEnable = 1
  checks.baselinePolicyVersion = baseline.version ?? -1
  checks.baselinePolicySource = baseline.source ?? ''
  checks.baselinePolicyMode = baseline.mode ?? ''
  const dbBase = await readPolicyDb()
  checks.baselineDbVersion = dbBase?.version ?? -1
  mark('policy.baseline', {
    value: baseline.value,
    version: checks.baselinePolicyVersion,
    source: checks.baselinePolicySource,
    mode: checks.baselinePolicyMode,
    dbVersion: checks.baselineDbVersion,
  })

  // ── 1. 手机前置：确保未登录停在登录页，且密码 tab 可见（capabilities opaque.enabled=true）──
  const appPid = adbShell(`pidof ${APP_ID}`).trim()
  if (appPid === '') throw new Error(`${APP_ID} 未在前台运行`)
  try {
    runAdb(['forward', '--remove', `tcp:${CDP_PORT}`])
  } catch {
    /* no previous forward */
  }
  runAdb(['forward', `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${appPid}`])
  await sleep(700)
  const connected = await connectCdp()
  cdp = connected.cdp
  screenY = connected.screenY
  let mobile = await waitForMobile(
    cdp,
    (state) => state.home || state.login,
    20_000,
    'mobile shell',
  )
  if (mobile.home) {
    const currentUser = await cdp.evaluate<string>(
      `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
    )
    mark('pre-roll.mobile.logout', { currentUser })
    await tapMobileByText(cdp, screenY, '.actions button', '退出登录', 'pre-roll-logout')
    mobile = await waitForMobile(cdp, (state) => state.login, 15_000, 'login after logout')
  }
  if (!mobile.login) throw new Error('前置失败：手机不在登录页')
  const baseLogin = await waitLoginCapabilities(cdp, true, 30_000)
  checks.baselinePasswordTabVisible = baseLogin.passwordTab
  checks.baselineFooterText = baseLogin.footerText
  const target = await loadDeviceRow(baseLogin.deviceId)
  checks.target = target
    ? { id: target.id, deviceId: target.device_id, deviceName: target.device_name }
    : null
  mark('baseline.mobile.login', {
    passwordTabVisible: baseLogin.passwordTab,
    footerText: baseLogin.footerText,
    deviceId: baseLogin.deviceId,
  })
  const capsBase = await mobileCapabilities(cdp)
  checks.baselineCapabilitiesOpaque = capsBase.opaque === true
  mark('baseline.mobile.capabilities', {
    httpStatus: capsBase.httpStatus,
    code: capsBase.code,
    opaque: capsBase.opaque,
  })
  if (!checks.baselineCapabilitiesOpaque || !checks.baselinePasswordTabVisible) {
    throw new Error('前置失败：手机基线 capabilities / 密码 tab 未就绪')
  }
  const startBase = await directOpaqueStart(cdp, account.userName)
  checks.baselineOpaqueStartCode = startBase.code ?? 0
  checks.baselineOpaqueStartMsg = startBase.msg ?? ''
  mark('baseline.opaqueStart', {
    capTokenLen: startBase.capTokenLen,
    httpStatus: startBase.httpStatus,
    code: startBase.code,
    msg: startBase.msg,
  })
  if (startBase.code !== 40103) {
    throw new Error(
      `基线旧入口直提（有效 CAP + 占位 OPAQUE 消息）应 40103，实际 ${startBase.code} ${startBase.msg}`,
    )
  }
  await screenshotMobile('01-mobile-login-opaque-enabled')
  await sleep(600)

  // ── 2. Web：root 登录 → Policy Center → 筛选 app.auth.opaque ─────────────────────────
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
  webPage = await context.newPage()
  await installRecordingRedaction(context)
  await loginViaUI(webPage)
  webDeviceId = await resolveDeviceId(webPage)
  mark('web.login.done', { deviceId: webDeviceId })
  captured = captureEnvelopes(webPage)
  installPolicyResponseCapture(webPage)
  await navigateInApp(webPage, '/system/policy-center')
  await webPage.locator('#PolicyCenter-content').waitFor({ state: 'visible', timeout: 30_000 })
  await webPage.waitForTimeout(2200)
  await filterPolicyKey(KEY)
  await screenshotWeb('01-web-policy-opaque-enabled')
  mark('web.policy.filtered', { key: KEY })
  await sleep(800)

  // ── 3. 开始手机录屏 + 流程起点 ─────────────────────────────────────────────────────────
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
  mark('flow.start')

  // ── 4. Web：1→0（原因 + 保存 + 40119 TOTP + 20000 revision）──────────────────────────
  const off = await setOpaqueViaUi(0, 'S08 多端录制：全局关闭 OPAQUE 登录开关（authEnable 1→0）')
  checks.offFirstCode = off.firstCode
  checks.offSaveCode = off.response.code ?? 0
  checks.offRevisionId = off.response.data?.revision?.id ?? ''
  checks.offRevisionVersion = off.response.data?.revision?.version ?? 0
  checks.offRevisionReason = off.response.data?.revision?.reason ?? ''
  checks.offRevisionActor = off.response.data?.revision?.actorName ?? ''
  checks.offEffectiveAuthEnable = off.response.data?.effective?.value?.authEnable ?? -1
  checks.offEffectiveVersion = off.response.data?.effective?.version ?? 0
  const dbOff = await readPolicyDb()
  checks.offDbVersion = dbOff?.version ?? -1
  checks.offDbAuthEnable = dbOff?.value?.authEnable ?? -1
  await screenshotWeb('02-web-policy-disabled')
  mark('web.policy.off.done', {
    revisionId: checks.offRevisionId,
    revisionVersion: checks.offRevisionVersion,
    effectiveVersion: checks.offEffectiveVersion,
    effectiveAuthEnable: checks.offEffectiveAuthEnable,
    dbVersion: checks.offDbVersion,
  })
  await sleep(900)

  // ── 5. 手机重开 App：密码 tab 消失（capabilities opaque.enabled=false）─────────────────
  checks.mobileReloads = 1
  await relaunchMobile('off')
  const loginOff = await waitLoginCapabilities(cdp!, false, 30_000)
  checks.offPasswordTabVisible = loginOff.passwordTab
  checks.offFooterText = loginOff.footerText
  const capsOff = await mobileCapabilities(cdp!)
  checks.offCapabilitiesOpaque = capsOff.opaque ?? null
  mark('mobile.off.verified', {
    passwordTabVisible: loginOff.passwordTab,
    footerText: loginOff.footerText,
    capabilitiesOpaque: capsOff.opaque,
    code: capsOff.code,
  })
  await screenshotMobile('02-mobile-login-opaque-disabled')
  await sleep(900)
  const startOff = await directOpaqueStart(cdp!, account.userName)
  checks.offOpaqueStartCode = startOff.code ?? 0
  checks.offOpaqueStartMsg = startOff.msg ?? ''
  mark('mobile.off.opaqueStart', {
    capTokenLen: startOff.capTokenLen,
    httpStatus: startOff.httpStatus,
    code: startOff.code,
    msg: startOff.msg,
  })
  await sleep(1000)

  // ── 6. Web：恢复 0→1（同一会话；原因 + 保存 + 40119 TOTP + 20000 revision）─────────────
  const on = await setOpaqueViaUi(1, 'S08 多端录制：恢复全局 OPAQUE 登录开关（authEnable 0→1）')
  checks.onFirstCode = on.firstCode
  checks.onSaveCode = on.response.code ?? 0
  checks.restoredRevisionId = on.response.data?.revision?.id ?? ''
  checks.restoredRevisionVersion = on.response.data?.revision?.version ?? 0
  checks.restoredEffectiveAuthEnable = on.response.data?.effective?.value?.authEnable ?? -1
  checks.restoredEffectiveVersion = on.response.data?.effective?.version ?? 0
  const dbOn = await readPolicyDb()
  checks.restoredDbVersion = dbOn?.version ?? -1
  checks.restoredDbAuthEnable = dbOn?.value?.authEnable ?? -1
  checks.policyRestored = checks.restoredDbAuthEnable === 1
  await screenshotWeb('03-web-policy-restored')
  mark('web.policy.on.done', {
    revisionId: checks.restoredRevisionId,
    revisionVersion: checks.restoredRevisionVersion,
    effectiveVersion: checks.restoredEffectiveVersion,
    effectiveAuthEnable: checks.restoredEffectiveAuthEnable,
    dbVersion: checks.restoredDbVersion,
  })
  if (!checks.policyRestored) throw new Error('恢复后 DB authEnable 不是 1')
  await sleep(900)

  // ── 7. 手机再次重开 App：密码 tab 恢复（capabilities opaque.enabled=true）──────────────
  checks.mobileReloads = 2
  await relaunchMobile('on')
  const loginOn = await waitLoginCapabilities(cdp!, true, 30_000)
  checks.restoredPasswordTabVisible = loginOn.passwordTab
  checks.restoredFooterText = loginOn.footerText
  const capsOn = await mobileCapabilities(cdp!)
  checks.restoredCapabilitiesOpaque = capsOn.opaque ?? null
  mark('mobile.on.verified', {
    passwordTabVisible: loginOn.passwordTab,
    footerText: loginOn.footerText,
    capabilitiesOpaque: capsOn.opaque,
    code: capsOn.code,
  })
  await screenshotMobile('03-mobile-login-opaque-restored')
  await sleep(1400)
  mark('run.flow.complete')
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
}

function cleanupHandles() {
  return { webPage, captured, mobileRecording, cdp, context, browser }
}

try {
  await main()
} catch (error) {
  hadFailure = true
  mark('run.failed', { error: error instanceof Error ? error.message : String(error) })
  console.error(error)
}

// ── 清理：策略必须恢复 1（失败时用同一 Web 会话再走真实 UI）；停止录屏；关闭浏览器 / CDP ──
try {
  let dbNow: Awaited<ReturnType<typeof readPolicyDb>> = null
  try {
    dbNow = await readPolicyDb()
  } catch (error) {
    mark('cleanup.policy.db-read.failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
  if (dbNow !== null && dbNow.value.authEnable !== 1 && !checks.policyRestored) {
    mark('cleanup.policy.restore.attempt', { dbVersion: dbNow.version })
    try {
      const handles = cleanupHandles()
      const activePage = handles.webPage
      if (activePage === null || activePage.isClosed() || handles.captured === null) {
        throw new Error('Web 会话不可用，无法经 UI 恢复（请使用 recover-opaque 运维脚本）')
      }
      await activePage.keyboard.press('Escape').catch(() => undefined)
      await navigateInApp(activePage, '/system/policy-center')
      await activePage
        .locator('#PolicyCenter-content')
        .waitFor({ state: 'visible', timeout: 30_000 })
      await activePage.waitForTimeout(1800)
      const rowVisible = await activePage
        .locator('tbody tr')
        .filter({ hasText: KEY })
        .first()
        .isVisible()
        .catch(() => false)
      if (!rowVisible) await filterPolicyKey(KEY)
      const restored = await setOpaqueViaUi(
        1,
        'S08 录制失败清理：恢复全局 OPAQUE 登录开关（authEnable 0→1）',
      )
      checks.cleanupRestoreCode = restored.response.code ?? 0
      checks.policyRestored = true
      mark('cleanup.policy.restore.done', {
        code: restored.response.code ?? 0,
        revisionVersion: restored.response.data?.revision?.version ?? 0,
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
  if (handles.mobileRecording !== null) {
    mark('mobile.record.stop')
    await stopScreenrecord(handles.mobileRecording)
    const local = path.join(MOBILE_RAW_DIR, 'screenrecord.mp4')
    try {
      runAdb(['pull', REMOTE_RECORDING, local], 60_000)
      mark('mobile.record.pulled', { bytes: existsSync(local) ? statSync(local).size : 0 })
    } catch (error) {
      mark('mobile.record.pull.failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
    try {
      adbShell(`rm -f ${REMOTE_RECORDING}`)
    } catch {
      /* ignore */
    }
  }
  handles.cdp?.close()
  if (handles.context !== null) await handles.context.close().catch(() => undefined)
  if (handles.browser !== null) await handles.browser.close().catch(() => undefined)
} catch (error) {
  console.error('cleanup failed', error)
  hadFailure = true
}
try {
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
  const webRaw = existsSync(WEB_RAW_DIR)
    ? readdirSync(WEB_RAW_DIR).filter((name) => name.endsWith('.webm'))
    : []
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        ok: !hadFailure && checks.policyRestored,
        scenario: 'S08-policy-opaque',
        startedAt: new Date(scriptStart).toISOString(),
        finishedAt: new Date().toISOString(),
        web: {
          runtime: 'Playwright Chromium（真实 Web 管理端）1440×900',
          raw: webRaw.map((name) => `web-raw/${name}`),
        },
        mobile: {
          runtime: 'Android AVD（模拟器，非真机）· 1080×2400',
          serial: SERIAL,
          raw: 'mobile-raw/screenrecord.mp4',
        },
        policy: {
          key: KEY,
          baselineVersion: checks.baselinePolicyVersion,
          offRevisionVersion: checks.offRevisionVersion,
          restoredRevisionVersion: checks.restoredRevisionVersion,
          restored: checks.policyRestored,
          cleanupRestoreCode: checks.cleanupRestoreCode,
        },
        target: checks.target,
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
