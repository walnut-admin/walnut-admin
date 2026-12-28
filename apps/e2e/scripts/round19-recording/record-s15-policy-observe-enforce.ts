/**
 * Round19 S15：策略 observe ↔ enforce（非因果对照）。
 * 左 Web root（真实 UI）：候选值 120s/45d → observe → enforce → 恢复 10s/30d → 历史 4 条 revision。
 * 运行期（不入画，s09 另一真实浏览器上下文信任登录）：observe 基准 30 天 + would_apply；
 *   enforce 候选 45 天 + applied；恢复后 30 天 + applied(v2)。
 * 右 Android AVD（非真机）既有 s20b 会话仅展示点资料仍可用：无可见差异，不打真实联动绿标。
 * 录后 DB 清理 value/mode 行恢复默认（revision 保留为审计）；口令/TOTP/token 不入事件与 checks。
 */
import type {
  Browser,
  BrowserContext,
  Locator,
  Page,
  Response as PlaywrightResponse,
} from '@playwright/test'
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
import { newBrowserContext, resolveDeviceId, uniqueLocalIp } from '../../lib/device-fixtures.ts'
import { deleteDeviceRow, withPg } from '../../lib/pg.ts'
import { SIGN_USER_AGENT } from '../../lib/protocol/sign.ts'
import { deleteDeviceScopedKeys, deleteRiskDeviceState, withRedis } from '../../lib/redis.ts'
import { freshTotpCode } from '../../lib/totp-step.ts'
import {
  completeSensitiveVerifyWithTotp,
  LOGIN_PASSWORD_SELECTOR,
  LOGIN_USERNAME_SELECTOR,
  loginViaUI,
  markAppIntroSeen,
  navigateInApp,
  settlePostLoginCap,
  SIDEBAR_MENU_SELECTOR,
  solveCapWidget,
  VERIFY_AUTH_METHOD_TOTP_SELECTOR,
  waitForCapWidget,
} from '../../lib/ui.ts'
import { readCredentials, WEB_ORIGIN } from '../../scripts/env.ts'
import { installRecordingRedaction } from './redaction.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/s15-policy-observe-enforce')
const WEB_RAW_DIR = path.join(OUT, 'web-raw')
const MOBILE_RAW_DIR = path.join(OUT, 'mobile-raw')
const SHOTS_DIR = path.join(OUT, 'screenshots')
const LOG_DIR = path.join(OUT, 'logs')
for (const dir of [OUT, WEB_RAW_DIR, MOBILE_RAW_DIR, SHOTS_DIR, LOG_DIR]) {
  mkdirSync(dir, { recursive: true })
}

const POLICY_KEY = 'auth.session.runtime'
const BACKEND_LOG = path.join(REPO, 'verification-artifacts/round19/recording/backend-s15.log')
const ADB = path.join(
  process.env.ANDROID_HOME ?? 'C:/Users/tron/AppData/Local/walnut-android/sdk',
  'platform-tools',
  'adb.exe',
)
const SERIAL = process.env.ANDROID_SERIAL ?? 'emulator-5554'
const CDP_PORT = 9222
const APP_ID = 'com.walnut.mobile'
const REMOTE_RECORDING = '/sdcard/r19-s15-policy-observe-enforce.mp4'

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

// ── Android WebView CDP（与 S01/S20 同口径：adb forward + WebSocket）────────────────────
interface Cdp {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>
  evaluate: <T = unknown>(expression: string) => Promise<T>
  close: () => void
}
interface CdpEvent {
  method: string
  params: Record<string, unknown>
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
    if (typeof desc.screenY === 'number' && desc.screenY > 0) screenY = desc.screenY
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
  const events: CdpEvent[] = []
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data)) as {
      id?: number
      method?: string
      params?: Record<string, unknown>
      result?: Record<string, unknown>
      error?: unknown
    }
    if (typeof message.method === 'string') {
      events.push({ method: message.method, params: message.params ?? {} })
      return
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
  return { cdp: { send, evaluate, close: () => ws.close() }, screenY }
}

interface MobileUiState {
  hash: string
  testids: string[]
  home: boolean
  profile: boolean
  login: boolean
  deviceId: string
  dpr: number
}
async function mobileState(cdp: Cdp): Promise<MobileUiState> {
  return cdp.evaluate<MobileUiState>(`(() => ({
    hash: location.hash,
    testids: [...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')),
    home: !!document.querySelector('[data-testid=home-screen]'),
    profile: !!document.querySelector('[data-testid=profile-screen]'),
    login: !!document.querySelector('[data-testid=login-screen], [data-testid=password-login-submit]'),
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
    await sleep(300)
  }
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last)?.slice(0, 400)}`)
}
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
  await sleep(350)
  const x = Math.round((rect.x + rect.w / 2) * rect.dpr)
  const y = Math.round(screenY + (rect.y + rect.h / 2) * rect.dpr)
  mark('mobile.tap', { label, x, y })
  adbShell(`input tap ${x} ${y}`)
  await sleep(650)
}
async function mobileSessionUser(cdp: Cdp): Promise<string> {
  return cdp.evaluate<string>(
    `(document.querySelector('[data-testid=session-user]')?.textContent || '').trim()`,
  )
}
async function mobileProfileStatus(cdp: Cdp): Promise<{ loaded: boolean; error: string }> {
  for (let i = 0; i < 25; i += 1) {
    const status = await cdp.evaluate<{ loading: boolean; error: string; screen: boolean }>(
      `(() => ({
        loading: !!document.querySelector('[data-testid=profile-loading]'),
        error: (document.querySelector('[data-testid=profile-error]')?.textContent || '').trim(),
        screen: !!document.querySelector('[data-testid=profile-screen]'),
      }))()`,
    )
    if (status.screen && !status.loading) {
      return { loaded: status.screen && status.error === '', error: status.error.slice(0, 120) }
    }
    await sleep(300)
  }
  return { loaded: false, error: 'profile not settled' }
}

async function stopScreenrecord(child: ChildProcess): Promise<void> {
  try {
    adbShell('pkill -INT screenrecord')
  } catch {
    /* screenrecord 可能已自行结束（time-limit） */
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

// ── 策略状态 / revision / 运行期日志 ───────────────────────────────────────────────────
interface RevisionLite {
  kind: string
  version: number
  mode: string
  reason: string
  createdAt: string
}
async function readPolicyRows(): Promise<{
  valueRows: Array<{ value: unknown; version: number }>
  modeRows: Array<{ mode: string; version: number; expiresAt: string | null }>
}> {
  return withPg(async (pg) => {
    const v = await pg.query<{ value: unknown; version: number }>(
      'SELECT value, version FROM sys_policy_value WHERE policy_key = $1',
      [POLICY_KEY],
    )
    const m = await pg.query<{ mode: string; version: number; expires_at: Date | null }>(
      'SELECT mode, version, expires_at FROM sys_policy_mode WHERE policy_key = $1',
      [POLICY_KEY],
    )
    return {
      valueRows: v.rows,
      modeRows: m.rows.map((row) => ({
        mode: row.mode,
        version: row.version,
        expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
      })),
    }
  })
}
async function readRevisions(): Promise<RevisionLite[]> {
  return withPg(async (pg) => {
    const r = await pg.query<{
      kind: string
      version: number
      mode: string
      reason: string
      created_at: Date
    }>(
      'SELECT kind, version, mode, reason, created_at FROM sys_policy_revision WHERE policy_key = $1 ORDER BY created_at ASC',
      [POLICY_KEY],
    )
    return r.rows.map((row) => ({
      kind: row.kind,
      version: row.version,
      mode: row.mode,
      reason: row.reason,
      createdAt: new Date(row.created_at).toISOString(),
    }))
  })
}
function hasValueTuple(
  value: unknown,
  reuseGraceSeconds: number,
  deviceTrustDays: number,
): boolean {
  if (typeof value !== 'object' || value === null) return false
  const obj = value as Record<string, unknown>
  return obj.reuseGraceSeconds === reuseGraceSeconds && obj.deviceTrustDays === deviceTrustDays
}
function readBackendLog(): string {
  if (!existsSync(BACKEND_LOG)) return ''
  const buf = readFileSync(BACKEND_LOG)
  const utf16 = buf[0] === 0xff && buf[1] === 0xfe
  const raw = utf16 ? buf.toString('utf16le').slice(1) : buf.toString('utf8')
  // 去掉 Nest 日志的 ANSI 颜色序列与 UTF-16 BOM 残留（不用含控制字符的正则）。
  const out: string[] = []
  let i = 0
  while (i < raw.length) {
    const code = raw.charCodeAt(i)
    if (code === 27 && raw[i + 1] === '[') {
      const end = raw.indexOf('m', i + 2)
      i = end === -1 ? raw.length : end + 1
      continue
    }
    if (code !== 0) out.push(raw[i] ?? '')
    i += 1
  }
  return out.join('')
}
function runtimeDecisionLines(): string[] {
  return readBackendLog()
    .split(/\r?\n/)
    .filter((line) => line.includes('[PolicyCenterRuntime]') && line.includes(`key=${POLICY_KEY} `))
}

interface UserDeviceTrust {
  trusted: boolean
  trustedExpiredAt: string | null
  lastActiveAt: string | null
  daysFromLastActive: number | null
  daysFromNow: number | null
}
async function readUserDeviceTrust(
  userId: string,
  deviceId: string,
): Promise<UserDeviceTrust | null> {
  return withPg(async (pg) => {
    const { rows } = await pg.query<{
      trusted: boolean
      trusted_expired_at: Date | null
      last_active_at: Date | null
    }>(
      'SELECT trusted, trusted_expired_at, last_active_at FROM sys_user_device WHERE user_id = $1 AND device_id = $2',
      [userId, deviceId],
    )
    const row = rows[0]
    if (!row) return null
    const exp = row.trusted_expired_at ? new Date(row.trusted_expired_at) : null
    const last = row.last_active_at ? new Date(row.last_active_at) : null
    return {
      trusted: row.trusted === true,
      trustedExpiredAt: exp ? exp.toISOString() : null,
      lastActiveAt: last ? last.toISOString() : null,
      daysFromLastActive:
        exp !== null && last !== null ? (exp.getTime() - last.getTime()) / 86_400_000 : null,
      daysFromNow: exp !== null ? (exp.getTime() - Date.now()) / 86_400_000 : null,
    }
  })
}

interface StoredAccount {
  userName: string
  password: string
  userId: string
  totpSecret?: string
}
const accounts = JSON.parse(
  readFileSync(path.join(REPO, 'verification-artifacts/round19/recording/accounts.json'), 'utf8'),
) as { s09: StoredAccount }
const triggerAccount = accounts.s09
if (!triggerAccount?.totpSecret) throw new Error('accounts.json 缺少 s09 / totpSecret')
const rootCreds = readCredentials()

interface RuntimeTriggerResult {
  label: string
  deviceId: string
  trusted: boolean
  trustedExpiredAt: string | null
  lastActiveAt: string | null
  daysFromLastActive: number | null
  daysFromNow: number | null
  logFound: boolean
  logLine: string
}
async function cleanupDevice(deviceId: string): Promise<void> {
  await withRedis(async (client) => {
    await deleteDeviceScopedKeys(client, deviceId)
    await deleteRiskDeviceState(client, deviceId)
  })
  await withPg(async (pg) => {
    await pg.query('DELETE FROM sys_user_device WHERE device_id = $1', [deviceId])
    await deleteDeviceRow(pg, deviceId)
  })
}

/**
 * 运行期消费触发：s09（developer，TOTP 已绑）在全新浏览器上下文真实登录 → /mfa-verified
 * 勾选「信任此设备」→ TOTP 提交 → 设备信任期由 auth.session.runtime.deviceTrustDays 决定。
 */
async function triggerTrustedLogin(label: string): Promise<RuntimeTriggerResult> {
  mark('runtime.trigger.start', { label })
  const linesBefore = runtimeDecisionLines().length
  const triggerBrowser = await chromium.launch({
    headless: true,
    args: [`--user-agent=${SIGN_USER_AGENT}`],
  })
  const triggerContext = await newBrowserContext(triggerBrowser, {
    realIp: uniqueLocalIp(),
    viewport: { width: 1280, height: 800 },
  })
  const tp = await triggerContext.newPage()
  let deviceId = ''
  try {
    await tp.goto('/auth')
    await markAppIntroSeen(tp)
    try {
      await waitForCapWidget(tp, 6000)
      await solveCapWidget(tp)
    } catch {
      /* 无需启动 CAP */
    }
    const userNameInput = tp.locator(LOGIN_USERNAME_SELECTOR).first()
    await userNameInput.waitFor({ state: 'visible', timeout: 30_000 })
    await userNameInput.fill(triggerAccount.userName)
    const passwordInput = tp.locator(LOGIN_PASSWORD_SELECTOR).first()
    await passwordInput.fill(triggerAccount.password)
    await passwordInput.press('Enter')
    await settlePostLoginCap(tp)
    await tp.waitForURL((url) => url.pathname !== '/auth', { timeout: 25_000 })
    await tp.waitForURL((url) => url.pathname === '/mfa-verified', { timeout: 15_000 })
    await tp
      .locator('[data-testid="mfa-method-card"]:visible, .w-card:visible')
      .first()
      .click({ timeout: 10_000 })
    const codeInput = tp
      .locator('[data-testid="mfa-code-input"]:visible, input[placeholder="000000"]:visible')
      .first()
    await codeInput.waitFor({ state: 'visible', timeout: 10_000 })
    const trustedCheckbox = tp.locator('[data-testid="mfa-trusted-checkbox"]')
    await trustedCheckbox.waitFor({ state: 'visible', timeout: 10_000 })
    await trustedCheckbox.click()
    await codeInput.fill(await freshTotpCode(triggerAccount.totpSecret ?? ''))
    await tp.locator('[data-testid="mfa-verify-submit"]').click()
    await tp.waitForURL((url) => url.pathname !== '/mfa-verified', { timeout: 25_000 })
    await tp.locator(SIDEBAR_MENU_SELECTOR).first().waitFor({ state: 'visible', timeout: 30_000 })
    deviceId = await resolveDeviceId(tp)
    let trust: UserDeviceTrust | null = null
    for (let i = 0; i < 30; i += 1) {
      trust = await readUserDeviceTrust(triggerAccount.userId, deviceId)
      if (trust?.trusted === true && trust.trustedExpiredAt !== null) break
      await sleep(300)
    }
    if (trust === null || !trust.trusted || trust.trustedExpiredAt === null) {
      throw new Error(`触发 ${label}：设备信任未写入（deviceId=${deviceId}）`)
    }
    let newLines: string[] = []
    for (let i = 0; i < 30; i += 1) {
      const lines = runtimeDecisionLines()
      if (lines.length > linesBefore) {
        newLines = lines.slice(linesBefore)
        break
      }
      await sleep(300)
    }
    const logLine = newLines.find((line) => line.includes(`key=${POLICY_KEY} `)) ?? ''
    const result: RuntimeTriggerResult = {
      label,
      deviceId,
      trusted: trust.trusted,
      trustedExpiredAt: trust.trustedExpiredAt,
      lastActiveAt: trust.lastActiveAt,
      daysFromLastActive:
        trust.daysFromLastActive === null ? null : Number(trust.daysFromLastActive.toFixed(3)),
      daysFromNow: trust.daysFromNow === null ? null : Number(trust.daysFromNow.toFixed(3)),
      logFound: logLine !== '',
      logLine: logLine.slice(0, 400),
    }
    mark('runtime.trigger.done', {
      label,
      daysFromLastActive: result.daysFromLastActive,
      logFound: result.logFound,
      logLine: result.logLine.slice(0, 220),
    })
    return result
  } finally {
    await triggerContext.close().catch(() => undefined)
    await triggerBrowser.close().catch(() => undefined)
    if (deviceId !== '') {
      try {
        await cleanupDevice(deviceId)
      } catch (error) {
        mark('runtime.trigger.cleanup.failed', {
          label,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }
}

// ── Web 侧辅助 ─────────────────────────────────────────────────────────────────────────
interface EffectiveSnapshot {
  value: unknown
  source: string
  version: number
  mode: string
  configuredMode: string
  modeExpiresAt: string | null
  modeExpired: boolean
}
let latestEffective: EffectiveSnapshot | null = null
function attachEffectiveListener(page: Page): void {
  page.on('response', (resp) => {
    if (
      resp.request().method() !== 'GET' ||
      !resp.url().includes('/system/policy-center/effective')
    ) {
      return
    }
    void resp
      .json()
      .then((json) => {
        const envelope = json as {
          items?: Array<Record<string, unknown>>
          data?: { items?: Array<Record<string, unknown>> }
        }
        const items = envelope.items ?? envelope.data?.items ?? []
        const item = items.find((it) => it.key === POLICY_KEY)
        if (!item) return
        latestEffective = {
          value: item.value,
          source: String(item.source ?? ''),
          version: Number(item.version ?? 0),
          mode: String(item.mode ?? ''),
          configuredMode: String(item.configuredMode ?? ''),
          modeExpiresAt: (item.modeExpiresAt as string | null) ?? null,
          modeExpired: item.modeExpired === true,
        }
      })
      .catch(() => undefined)
  })
}
async function waitForEffective(
  predicate: (effective: EffectiveSnapshot) => boolean,
  label: string,
  timeoutMs = 25_000,
): Promise<EffectiveSnapshot> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (latestEffective !== null && predicate(latestEffective)) return latestEffective
    await sleep(250)
  }
  throw new Error(
    `等待 effective 刷新失败：${label}（latest=${JSON.stringify(latestEffective)?.slice(0, 300)}）`,
  )
}

async function waitForOkResponse(
  page: Page,
  method: string,
  pathPart: string,
  timeout = 150_000,
): Promise<PlaywrightResponse> {
  return page.waitForResponse(
    async (resp) => {
      if (resp.request().method() !== method || !resp.url().includes(pathPart)) return false
      try {
        const json = (await resp.json()) as { code?: number }
        return json.code === 20000
      } catch {
        return false
      }
    },
    { timeout },
  )
}

async function saveWithStepUp(
  page: Page,
  click: () => Promise<void>,
  method: string,
  pathPart: string,
  label: string,
): Promise<{ code: number; stepUp: boolean }> {
  const okPromise = waitForOkResponse(page, method, pathPart)
  await click()
  const card = page.locator(VERIFY_AUTH_METHOD_TOTP_SELECTOR)
  let outcome: 'ok' | 'stepup' | 'timeout' = 'timeout'
  try {
    outcome = await Promise.race([
      okPromise.then(() => 'ok' as const),
      card
        .waitFor({ state: 'visible', timeout: 12_000 })
        .then(() => 'stepup' as const)
        .catch(() => 'timeout' as const),
    ])
  } catch {
    outcome = 'ok'
  }
  mark(`${label}.clicked`, { outcome })
  if (outcome === 'stepup') {
    await completeSensitiveVerifyWithTotp(page, rootCreds.totpSecret)
    mark(`${label}.stepup.done`)
  }
  const resp = await okPromise
  const json = (await resp.json()) as { code?: number }
  mark(`${label}.ok`, { code: json.code ?? 0, stepUp: outcome === 'stepup' })
  return { code: json.code ?? 0, stepUp: outcome === 'stepup' }
}

function visiblePolicyRow(page: Page): Locator {
  return page.locator('tbody tr:visible').filter({ hasText: POLICY_KEY }).first()
}

async function openFamilyEditor(page: Page): Promise<Locator> {
  const row = visiblePolicyRow(page)
  await row.waitFor({ state: 'visible', timeout: 30_000 })
  await row.scrollIntoViewIfNeeded()
  await row.locator('button').filter({ hasText: '编辑' }).first().click()
  const drawer = page.locator('.w-drawer:visible').filter({ hasText: '编辑策略族值' }).last()
  await drawer.waitFor({ state: 'visible', timeout: 15_000 })
  return drawer
}

async function fillFamilyValue(
  page: Page,
  drawer: Locator,
  reuseGraceSeconds: number,
  deviceTrustDays: number,
  reason: string,
): Promise<void> {
  const inputs = drawer.locator('input.w-input__input-el')
  await inputs.first().waitFor({ state: 'visible', timeout: 10_000 })
  const count = await inputs.count()
  if (count !== 2) throw new Error(`策略族编辑器数字输入数量异常：${count}`)
  const current = await inputs.evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value))
  mark('web.family.editor.inputs', { current })
  await inputs.nth(0).fill(String(reuseGraceSeconds))
  await inputs.nth(0).press('Tab')
  await inputs.nth(1).fill(String(deviceTrustDays))
  await inputs.nth(1).press('Tab')
  await drawer.locator('textarea').fill(reason)
  await page.waitForTimeout(350)
}

async function openModeModal(page: Page): Promise<Locator> {
  const row = visiblePolicyRow(page)
  await row.waitFor({ state: 'visible', timeout: 20_000 })
  await row.scrollIntoViewIfNeeded()
  await row.locator('button').filter({ hasText: '调整模式' }).first().click()
  const modal = page
    .locator('.w-card:visible')
    .filter({ hasText: '调整策略模式' })
    .filter({ hasText: '期望当前模式版本（CAS）' })
    .last()
  await modal.waitFor({ state: 'visible', timeout: 15_000 })
  await expect
    .poll(async () => ((await modal.textContent()) ?? '').includes('正在读取当前版本'), {
      timeout: 15_000,
    })
    .toBe(false)
  return modal
}

async function selectMode(page: Page, modal: Locator, mode: '强制' | '观察'): Promise<void> {
  await modal.getByText(mode, { exact: true }).first().click()
  if (mode === '观察') {
    await modal
      .locator('input[placeholder="选择日期时间"]')
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 })
  } else {
    await expect
      .poll(
        async () =>
          modal
            .locator('input[placeholder="选择日期时间"]')
            .first()
            .isVisible()
            .catch(() => false),
        { timeout: 10_000 },
      )
      .toBe(false)
  }
  await page.waitForTimeout(250)
}

// ── 主流程 ─────────────────────────────────────────────────────────────────────────────
interface S15Checks {
  rootUserName: string
  triggerUserName: string
  webDeviceId: string
  mobileDeviceId: string
  mobileUserName: string
  baselineValueRows: number
  baselineModeRows: number
  effectiveBefore: EffectiveSnapshot | null
  candidateSaveCode: number
  candidateStepUp: boolean
  candidateStoredValue: unknown
  candidateStoredVersion: number
  candidateEffective: EffectiveSnapshot | null
  observeModeSaveCode: number
  observeModeStepUp: boolean
  observeStoredMode: string
  observeStoredVersion: number
  observeModeExpiresAt: string | null
  observeExpiresInFuture: boolean
  observeRowText: string
  observeRowShowsObserve: boolean
  observeEffective: EffectiveSnapshot | null
  observeRuntime: RuntimeTriggerResult | null
  observeWouldApplyLog: boolean
  observeUsedBaseline30: boolean
  observeCandidateNotApplied: boolean
  enforceModeSaveCode: number
  enforceModeStepUp: boolean
  enforceStoredMode: string
  enforceStoredVersion: number
  enforceRowText: string
  enforceRowShowsEnforce: boolean
  enforceEffective: EffectiveSnapshot | null
  enforceRuntime: RuntimeTriggerResult | null
  enforceAppliedLog: boolean
  enforceUsedCandidate45: boolean
  restoreValueSaveCode: number
  restoreStepUp: boolean
  restoreStoredValue: unknown
  restoreStoredVersion: number
  restoreRowText: string
  restoreEffective: EffectiveSnapshot | null
  restoreRuntime: RuntimeTriggerResult | null
  restoreAppliedLog: boolean
  restoreUsedBaseline30: boolean
  newRevisionCount: number
  newRevisions: RevisionLite[]
  historyRowTexts: string[]
  mobileProfileObserveOk: boolean
  mobileProfileEnforceOk: boolean
  mobileHomeFinalOk: boolean
  webRawBytes: number
  mobileRawBytes: number
  cleanupPolicyValueRows: number
  cleanupPolicyModeRows: number
  revisionsAfterCleanup: number
}
const checks: S15Checks = {
  rootUserName: rootCreds.userName,
  triggerUserName: triggerAccount.userName,
  webDeviceId: '',
  mobileDeviceId: '',
  mobileUserName: '',
  baselineValueRows: 0,
  baselineModeRows: 0,
  effectiveBefore: null,
  candidateSaveCode: 0,
  candidateStepUp: false,
  candidateStoredValue: null,
  candidateStoredVersion: 0,
  candidateEffective: null,
  observeModeSaveCode: 0,
  observeModeStepUp: false,
  observeStoredMode: '',
  observeStoredVersion: 0,
  observeModeExpiresAt: null,
  observeExpiresInFuture: false,
  observeRowText: '',
  observeRowShowsObserve: false,
  observeEffective: null,
  observeRuntime: null,
  observeWouldApplyLog: false,
  observeUsedBaseline30: false,
  observeCandidateNotApplied: false,
  enforceModeSaveCode: 0,
  enforceModeStepUp: false,
  enforceStoredMode: '',
  enforceStoredVersion: 0,
  enforceRowText: '',
  enforceRowShowsEnforce: false,
  enforceEffective: null,
  enforceRuntime: null,
  enforceAppliedLog: false,
  enforceUsedCandidate45: false,
  restoreValueSaveCode: 0,
  restoreStepUp: false,
  restoreStoredValue: null,
  restoreStoredVersion: 0,
  restoreRowText: '',
  restoreEffective: null,
  restoreRuntime: null,
  restoreAppliedLog: false,
  restoreUsedBaseline30: false,
  newRevisionCount: 0,
  newRevisions: [],
  historyRowTexts: [],
  mobileProfileObserveOk: false,
  mobileProfileEnforceOk: false,
  mobileHomeFinalOk: false,
  webRawBytes: 0,
  mobileRawBytes: 0,
  cleanupPolicyValueRows: 0,
  cleanupPolicyModeRows: 0,
  revisionsAfterCleanup: 0,
}

const revisionsBefore = (await readRevisions()).length
const beforeRows = await readPolicyRows()
checks.baselineValueRows = beforeRows.valueRows.length
checks.baselineModeRows = beforeRows.modeRows.length

let browser: Browser | null = null
let context: BrowserContext | null = null
let page: Page | null = null
let webPage: Page | null = null
let mobileRecording: ChildProcess | null = null
let cdp: Cdp | null = null
let screenY = 128
let webDeviceId = ''
let mobileDeviceId = ''
let flowStartWall = 0
let webContextWall = 0
let mobileRecordStartWall = 0
let hadFailure = false

async function main(): Promise<void> {
  if (checks.baselineValueRows !== 0 || checks.baselineModeRows !== 0) {
    throw new Error(
      `前置失败：${POLICY_KEY} 已有 value/mode 行（value=${checks.baselineValueRows}, mode=${checks.baselineModeRows}），请先清理`,
    )
  }
  for (const dir of [WEB_RAW_DIR, MOBILE_RAW_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  mark('run.start', { scenario: 'S15-policy-observe-enforce', adb: ADB, serial: SERIAL })

  // ── 0. 手机前置：连接 WebView CDP，确认已登录首页并探针一次资料页 ──────────────────────
  const appPid = adbShell(`pidof ${APP_ID}`).trim()
  if (!appPid) throw new Error(`${APP_ID} 未在前台运行；请先在 AVD 登录到首页`)
  try {
    runAdb(['forward', '--remove', `tcp:${CDP_PORT}`])
  } catch {
    /* 没有旧 forward 时 adb 可能返回非零 */
  }
  runAdb(['forward', `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${appPid}`])
  await sleep(600)
  const connected = await connectCdp()
  cdp = connected.cdp
  screenY = connected.screenY
  let mobile = await waitForMobile(
    cdp,
    (state) => state.home || state.profile || state.login,
    20_000,
    'mobile app shell',
  )
  if (mobile.login) throw new Error('前置失败：AVD 手机停在登录页，请先登录到首页')
  if (!mobile.deviceId) throw new Error('WebView localStorage 没有 WALNUT_MOBILE_APP_DEVICE_ID')
  mobileDeviceId = mobile.deviceId
  checks.mobileDeviceId = mobileDeviceId
  if (mobile.profile) {
    await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'preflight-back-home')
    mobile = await waitForMobile(cdp, (state) => state.home, 12_000, 'home before recording')
  }
  checks.mobileUserName = await mobileSessionUser(cdp)
  // 前置探针：点资料再返回，确认既有手机会话可用（不把探测动作留在成片主流程内）
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'preflight-profile-entry')
  mobile = await waitForMobile(
    cdp,
    (state) => state.profile || state.login,
    20_000,
    'preflight profile',
  )
  if (!mobile.profile) throw new Error('前置失败：AVD 手机会话已失效（资料页落到登录页）')
  await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'preflight-profile-back')
  await waitForMobile(cdp, (state) => state.home, 12_000, 'home after preflight')
  mark('mobile.session.preflight.ok', { userName: checks.mobileUserName })
  await sleep(500)

  // ── 1. Web root 登录（录制 context）→ Policy Center 初始状态 ───────────────────────────
  browser = await chromium.launch({ headless: true, args: [`--user-agent=${SIGN_USER_AGENT}`] })
  webContextWall = Date.now()
  context = await newBrowserContext(browser, {
    realIp: uniqueLocalIp(),
    viewport: { width: 1440, height: 900 },
    video: { dir: WEB_RAW_DIR, size: { width: 1440, height: 900 } },
  })
  page = await context.newPage()
  webPage = page
  await installRecordingRedaction(context)
  attachEffectiveListener(page)
  const login = await loginViaUI(page)
  webDeviceId = await resolveDeviceId(page)
  checks.webDeviceId = webDeviceId
  mark('web.login.done', {
    deviceIdMasked: `${webDeviceId.slice(0, 6)}…`,
    mfaVerified: login.mfaVerified,
    capSolved: login.capSolved,
  })
  await navigateInApp(page, '/system/policy-center')
  await page.locator('.w-tabs-tab').first().waitFor({ state: 'visible', timeout: 30_000 })
  const row = visiblePolicyRow(page)
  await row.waitFor({ state: 'visible', timeout: 30_000 })
  await row.scrollIntoViewIfNeeded()
  checks.effectiveBefore = await waitForEffective(
    (eff) => eff.version === 0 && eff.mode === 'enforce',
    '初始 effective',
  )
  mark('web.policy.before', {
    effective: {
      value: checks.effectiveBefore.value,
      version: checks.effectiveBefore.version,
      mode: checks.effectiveBefore.mode,
    },
  })
  await page.waitForTimeout(600)

  // ── 2. 同步双录：先手机 screenrecord → 等 1.3s → flowStart → Web 开始操作 ────────────────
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
  mobileRecordStartWall = Date.now()
  await sleep(1300)
  flowStartWall = Date.now()
  mark('flow.start', { webContextWall, mobileRecordStartWall, flowStartWall })

  // ── 3. 候选值 120s / 45d（当前 enforce，暂不触发运行期）→ 40119 → TOTP → 20000 ──────────
  const drawer1 = await openFamilyEditor(page)
  await fillFamilyValue(
    page,
    drawer1,
    120,
    45,
    'Round19 S15：候选值 120s / 45d（后续 observe → enforce 对照）',
  )
  const saveValueBtn = drawer1
    .locator('button')
    .filter({ hasText: /^保存$/ })
    .last()
  await expect(saveValueBtn, '候选值保存按钮应启用').toBeEnabled({ timeout: 10_000 })
  await shotWeb(page, '01-web-candidate-editor')
  await sleep(700)
  const candidateSave = await saveWithStepUp(
    page,
    () => saveValueBtn.click(),
    'PATCH',
    '/system/policy-center/app-settings',
    'web.candidate.save',
  )
  checks.candidateSaveCode = candidateSave.code
  checks.candidateStepUp = candidateSave.stepUp
  await drawer1.waitFor({ state: 'hidden', timeout: 25_000 })
  checks.candidateEffective = await waitForEffective(
    (eff) => eff.version === 1 && eff.mode === 'enforce',
    '候选值生效',
  )
  const candidateRows = await readPolicyRows()
  checks.candidateStoredValue = candidateRows.valueRows[0]?.value ?? null
  checks.candidateStoredVersion = candidateRows.valueRows[0]?.version ?? 0
  if (!hasValueTuple(checks.candidateStoredValue, 120, 45)) {
    throw new Error(`候选值未按 120/45 存储：${JSON.stringify(checks.candidateStoredValue)}`)
  }
  await shotWeb(page, '02-web-candidate-saved')
  await page.waitForTimeout(800)

  // ── 4. 模式 observe（未来到期 + CAS 0）→ 40119 → TOTP → 20000 ──────────────────────────
  await page.locator('.w-tabs-tab').filter({ hasText: '模式' }).first().click()
  await visiblePolicyRow(page).waitFor({ state: 'visible', timeout: 20_000 })
  const observeModal = await openModeModal(page)
  await selectMode(page, observeModal, '观察')
  const modeReason1 = 'Round19 S15：切 observe（带未来到期，候选仅观测）'
  await observeModal.locator('textarea').fill(modeReason1)
  const observeDateValue = await observeModal
    .locator('input[placeholder="选择日期时间"]')
    .first()
    .inputValue()
  mark('web.observe.form', { expiryShown: observeDateValue })
  await shotWeb(page, '03-web-mode-observe-editor')
  await sleep(600)
  const observeSaveBtn = observeModal
    .locator('button')
    .filter({ hasText: /^保存$/ })
    .last()
  const observeSave = await saveWithStepUp(
    page,
    () => observeSaveBtn.click(),
    'PATCH',
    '/system/policy-center/modes',
    'web.observe.save',
  )
  checks.observeModeSaveCode = observeSave.code
  checks.observeModeStepUp = observeSave.stepUp
  await observeModal.waitFor({ state: 'hidden', timeout: 25_000 })
  checks.observeEffective = await waitForEffective(
    (eff) => eff.mode === 'observe' && eff.configuredMode === 'observe' && eff.version === 1,
    'observe 生效模式',
  )
  const observeRows = await readPolicyRows()
  checks.observeStoredMode = observeRows.modeRows[0]?.mode ?? ''
  checks.observeStoredVersion = observeRows.modeRows[0]?.version ?? 0
  checks.observeModeExpiresAt = observeRows.modeRows[0]?.expiresAt ?? null
  checks.observeExpiresInFuture =
    checks.observeModeExpiresAt !== null &&
    new Date(checks.observeModeExpiresAt).getTime() > Date.now()
  checks.observeRowText = ((await visiblePolicyRow(page).textContent()) ?? '')
    .replace(/\s+/g, ' ')
    .slice(0, 260)
  checks.observeRowShowsObserve =
    checks.observeRowText.includes('观察') && !checks.observeRowText.includes('强制')
  if (checks.observeStoredMode !== 'observe') throw new Error('模式未切换为 observe')
  await shotWeb(page, '04-web-mode-observe-saved')
  await sleep(600)

  // observe 期间：手机点资料仍正常加载（非因果：仅展示会话可用、无可见差异）
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'profile-during-observe')
  const mobileObserve = await waitForMobile(
    cdp,
    (state) => state.profile || state.login,
    20_000,
    'profile during observe',
  )
  const mobileObserveStatus = await mobileProfileStatus(cdp)
  checks.mobileProfileObserveOk = mobileObserve.profile && mobileObserveStatus.loaded
  if (!checks.mobileProfileObserveOk) {
    throw new Error(`observe 阶段手机资料页未正常加载：${mobileObserveStatus.error}`)
  }
  await sleep(600)
  await shotMobile('01-mobile-profile-during-observe')
  await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'back-home-during-observe')
  await waitForMobile(cdp, (state) => state.home, 12_000, 'home after observe profile')
  await sleep(400)

  // ── 5. 运行期触发 #1：observe → 基准 30 天 + would_apply ────────────────────────────────
  await sleep(600)
  const observeRuntime = await triggerTrustedLogin('observe')
  checks.observeRuntime = observeRuntime
  checks.observeWouldApplyLog =
    observeRuntime.logFound &&
    observeRuntime.logLine.includes('mode=observe') &&
    observeRuntime.logLine.includes('decision=would_apply') &&
    observeRuntime.logLine.includes('reason=observe_would_apply')
  checks.observeUsedBaseline30 =
    observeRuntime.daysFromLastActive !== null &&
    Math.abs(observeRuntime.daysFromLastActive - 30) < 0.05
  checks.observeCandidateNotApplied =
    checks.observeUsedBaseline30 &&
    checks.observeWouldApplyLog &&
    checks.candidateStoredVersion === 1
  if (!checks.observeCandidateNotApplied) {
    throw new Error(
      `observe 运行期判据失败：days=${observeRuntime.daysFromLastActive} log=${observeRuntime.logLine}`,
    )
  }
  await sleep(700)

  // ── 6. 模式 enforce（CAS 1）→ 40119 → TOTP → 20000 ────────────────────────────────────
  const enforceModal = await openModeModal(page)
  await selectMode(page, enforceModal, '强制')
  await enforceModal.locator('textarea').fill('Round19 S15：切回 enforce（候选值 120s / 45d 应用）')
  const enforceCas = await enforceModal.locator('input.w-input__input-el').last().inputValue()
  mark('web.enforce.form', { cas: enforceCas })
  await shotWeb(page, '05-web-mode-enforce-editor')
  await sleep(600)
  const enforceSaveBtn = enforceModal
    .locator('button')
    .filter({ hasText: /^保存$/ })
    .last()
  const enforceSave = await saveWithStepUp(
    page,
    () => enforceSaveBtn.click(),
    'PATCH',
    '/system/policy-center/modes',
    'web.enforce.save',
  )
  checks.enforceModeSaveCode = enforceSave.code
  checks.enforceModeStepUp = enforceSave.stepUp
  await enforceModal.waitFor({ state: 'hidden', timeout: 25_000 })
  checks.enforceEffective = await waitForEffective(
    (eff) => eff.mode === 'enforce' && eff.configuredMode === 'enforce' && eff.version === 1,
    'enforce 生效模式',
  )
  const enforceRows = await readPolicyRows()
  checks.enforceStoredMode = enforceRows.modeRows[0]?.mode ?? ''
  checks.enforceStoredVersion = enforceRows.modeRows[0]?.version ?? 0
  checks.enforceRowText = ((await visiblePolicyRow(page).textContent()) ?? '')
    .replace(/\s+/g, ' ')
    .slice(0, 260)
  checks.enforceRowShowsEnforce =
    checks.enforceRowText.includes('强制') && !checks.enforceRowText.includes('观察')
  if (checks.enforceStoredMode !== 'enforce') throw new Error('模式未切回 enforce')
  await shotWeb(page, '06-web-mode-enforce-saved')
  await sleep(600)

  // enforce 期间：手机再次点资料仍正常加载
  await tapMobile(cdp, screenY, '[data-testid=profile-entry]', 'profile-during-enforce')
  const mobileEnforce = await waitForMobile(
    cdp,
    (state) => state.profile || state.login,
    20_000,
    'profile during enforce',
  )
  const mobileEnforceStatus = await mobileProfileStatus(cdp)
  checks.mobileProfileEnforceOk = mobileEnforce.profile && mobileEnforceStatus.loaded
  if (!checks.mobileProfileEnforceOk) {
    throw new Error(`enforce 阶段手机资料页未正常加载：${mobileEnforceStatus.error}`)
  }
  await sleep(500)
  await shotMobile('02-mobile-profile-during-enforce')
  await tapMobile(cdp, screenY, '[aria-label="返回首页"]', 'back-home-during-enforce')
  await waitForMobile(cdp, (state) => state.home, 12_000, 'home after enforce profile')
  await sleep(400)

  // ── 7. 运行期触发 #2：enforce → 候选 45 天 + enforce_applied ──────────────────────────
  await sleep(600)
  const enforceRuntime = await triggerTrustedLogin('enforce')
  checks.enforceRuntime = enforceRuntime
  checks.enforceAppliedLog =
    enforceRuntime.logFound &&
    enforceRuntime.logLine.includes('mode=enforce') &&
    enforceRuntime.logLine.includes('decision=applied') &&
    enforceRuntime.logLine.includes('reason=enforce_applied')
  checks.enforceUsedCandidate45 =
    enforceRuntime.daysFromLastActive !== null &&
    Math.abs(enforceRuntime.daysFromLastActive - 45) < 0.05
  if (!(checks.enforceUsedCandidate45 && checks.enforceAppliedLog)) {
    throw new Error(
      `enforce 运行期判据失败：days=${enforceRuntime.daysFromLastActive} log=${enforceRuntime.logLine}`,
    )
  }
  await sleep(700)

  // ── 8. 恢复基准值 10s / 30d → 40119 → TOTP → 20000 ────────────────────────────────────
  await page.locator('.w-tabs-tab').filter({ hasText: '策略目录与有效值' }).first().click()
  await visiblePolicyRow(page).waitFor({ state: 'visible', timeout: 20_000 })
  const drawer2 = await openFamilyEditor(page)
  await fillFamilyValue(page, drawer2, 10, 30, 'Round19 S15：恢复基准值 10s / 30d（录制收尾）')
  const restoreSaveBtn = drawer2
    .locator('button')
    .filter({ hasText: /^保存$/ })
    .last()
  await expect(restoreSaveBtn, '基准值保存按钮应启用').toBeEnabled({ timeout: 10_000 })
  await shotWeb(page, '07-web-restore-editor')
  await sleep(600)
  const restoreSave = await saveWithStepUp(
    page,
    () => restoreSaveBtn.click(),
    'PATCH',
    '/system/policy-center/app-settings',
    'web.restore.save',
  )
  checks.restoreValueSaveCode = restoreSave.code
  checks.restoreStepUp = restoreSave.stepUp
  await drawer2.waitFor({ state: 'hidden', timeout: 25_000 })
  checks.restoreEffective = await waitForEffective(
    (eff) => eff.version === 2 && eff.mode === 'enforce',
    '基准值恢复生效',
  )
  const restoredRows = await readPolicyRows()
  checks.restoreStoredValue = restoredRows.valueRows[0]?.value ?? null
  checks.restoreStoredVersion = restoredRows.valueRows[0]?.version ?? 0
  if (!hasValueTuple(checks.restoreStoredValue, 10, 30)) {
    throw new Error(`基准值未恢复：${JSON.stringify(checks.restoreStoredValue)}`)
  }
  checks.restoreRowText = ((await visiblePolicyRow(page).textContent()) ?? '')
    .replace(/\s+/g, ' ')
    .slice(0, 260)
  await shotWeb(page, '08-web-baseline-restored')
  await page.waitForTimeout(700)

  // ── 9. 运行期触发 #3：基准值 v2 enforce → 30 天 + applied ──────────────────────────────
  const restoreRuntime = await triggerTrustedLogin('baseline-restored')
  checks.restoreRuntime = restoreRuntime
  checks.restoreAppliedLog =
    restoreRuntime.logFound &&
    restoreRuntime.logLine.includes('version=2') &&
    restoreRuntime.logLine.includes('mode=enforce') &&
    restoreRuntime.logLine.includes('decision=applied')
  checks.restoreUsedBaseline30 =
    restoreRuntime.daysFromLastActive !== null &&
    Math.abs(restoreRuntime.daysFromLastActive - 30) < 0.05
  if (!(checks.restoreUsedBaseline30 && checks.restoreAppliedLog)) {
    throw new Error(
      `恢复基准后运行期判据失败：days=${restoreRuntime.daysFromLastActive} log=${restoreRuntime.logLine}`,
    )
  }
  await sleep(600)

  // ── 10. 历史与回滚：本次 4 条 revision ────────────────────────────────────────────────
  await page.locator('.w-tabs-tab').filter({ hasText: '历史与回滚' }).first().click()
  await page.waitForTimeout(1200)
  const historyPage = page
  await expect
    .poll(
      async () => historyPage.locator('tbody tr:visible').filter({ hasText: POLICY_KEY }).count(),
      { timeout: 20_000 },
    )
    .toBeGreaterThanOrEqual(4)
  checks.historyRowTexts = (
    await historyPage.locator('tbody tr:visible').filter({ hasText: POLICY_KEY }).allTextContents()
  ).map((text) => text.replace(/\s+/g, ' ').slice(0, 260))
  await shotWeb(page, '09-web-history-revisions')
  await sleep(900)

  const finalMobile = await waitForMobile(cdp, (state) => state.home, 12_000, 'final home')
  checks.mobileHomeFinalOk = finalMobile.home && !finalMobile.login
  if (!checks.mobileHomeFinalOk) throw new Error('最终手机未停在首页')
  await shotMobile('03-mobile-home-final')
  await sleep(700)
  mark('run.flow.complete')
}

try {
  await main()
} catch (error) {
  hadFailure = true
  mark('run.failed', { error: error instanceof Error ? error.message : String(error) })
  console.error(error)
}

// 记录本次新增 revision（revision 为 append-only，清理 value/mode 行不会移除它们）
try {
  const revisions = await readRevisions()
  const created = revisions.slice(revisionsBefore)
  checks.newRevisionCount = created.length
  checks.newRevisions = created
} catch (error) {
  mark('revision.read.failed', { error: error instanceof Error ? error.message : String(error) })
}

interface CleanupHandles {
  browser: Browser | null
  context: BrowserContext | null
  page: Page | null
  webPage: Page | null
  mobileRecording: ChildProcess | null
  cdp: Cdp | null
  webDeviceId: string
}
function cleanupHandles(): CleanupHandles {
  return { browser, context, page, webPage, mobileRecording, cdp, webDeviceId }
}

try {
  const handles = cleanupHandles()
  // 收尾 1：停止手机录屏并拉回文件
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
  // 收尾 2：关闭浏览器，让 Playwright 写完 WebM，并改名成稳定文件名
  if (handles.webPage) {
    const video = handles.webPage.video()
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
  // 收尾 3：清理 Web 录制设备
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
  if (handles.cdp) handles.cdp.close()
  // 收尾 4：恢复策略为初始「无行」（默认 10/30/enforce）；revision 保留为审计
  try {
    await withPg(async (pg) => {
      await pg.query('DELETE FROM sys_policy_value WHERE policy_key = $1', [POLICY_KEY])
      await pg.query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [POLICY_KEY])
    })
    await sleep(2600)
    const after = await readPolicyRows()
    checks.cleanupPolicyValueRows = after.valueRows.length
    checks.cleanupPolicyModeRows = after.modeRows.length
    checks.revisionsAfterCleanup = (await readRevisions()).length
    mark('policy.cleanup.done', {
      valueRows: checks.cleanupPolicyValueRows,
      modeRows: checks.cleanupPolicyModeRows,
      revisions: checks.revisionsAfterCleanup,
    })
  } catch (error) {
    mark('policy.cleanup.failed', {
      error: error instanceof Error ? error.message : String(error),
    })
    hadFailure = true
  }
  writeFileSync(path.join(OUT, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`)
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        ok: !hadFailure,
        scenario: 'S15-policy-observe-enforce',
        startedAt: new Date(scriptStart).toISOString(),
        finishedAt: new Date().toISOString(),
        policyKey: POLICY_KEY,
        rootUserName: checks.rootUserName,
        triggerAccount: { userName: checks.triggerUserName, role: 'developer' },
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
          runtime: 'Android AVD 模拟器（非真机）· 既有已登录会话（非因果对照）',
          userName: checks.mobileUserName,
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
