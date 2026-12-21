/**
 * Round13 后续① · mobile 真影像扩覆盖（AVD emulator-5554 + 真 APK + WebView CDP + 真后端）：
 * 40118 DB 锁定 + 清锁屏缓存 → 真 LockGuard → /account-locked；40115 清 MFA 缓存 → login?step=mfa。
 * mobile 当前无 sensitive UI 入口 → 40119 不伪造（未采原因见 evidence.md）。
 * 运行（仓库根，需 AVD 已起、APK 已安装、3001 后端已起、`.auth/credentials.json` 就绪）：
 * `node_modules/.bin/jiti.cmd apps/e2e/scripts/round13-media/capture-mobile-expansion.ts`
 * 输出：`verification-artifacts/.../media/raw/mobile/screenshots/**` + `capture-log-expansion.json`。
 * LINK: apps/docs/src/zh-CN/content/errors/evidence.md
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { withPg } from '../../lib/pg.ts'
import { deleteMfaVerifiedCache, lockCacheKey, withRedis } from '../../lib/redis.ts'
import { freshTotpCode } from '../../lib/totp-step.ts'

const REPO = process.cwd()
const OUT = path.join(REPO, 'verification-artifacts/2026-12-22-round13/media/raw/mobile')
const SHOTS = path.join(OUT, 'screenshots')
const LOG = path.join(OUT, 'capture-log-expansion.json')
mkdirSync(SHOTS, { recursive: true })

const envValue = (name: string): string | undefined => process.env[name]
const ADB = path.join(
  envValue('ANDROID_HOME') ?? 'C:/Users/tron/AppData/Local/walnut-android/sdk',
  'platform-tools',
  'adb.exe',
)
const SERIAL = envValue('ANDROID_SERIAL') ?? 'emulator-5554'
const CDP_PORT = 9222
const APP_ID = 'com.walnut.mobile'
const DPR = 2.625
const TOP = 128

interface Credentials {
  userName: string
  password: string
  totpSecret: string
}
const credentials = JSON.parse(
  readFileSync(path.join(REPO, 'apps/e2e/.auth/credentials.json'), 'utf8'),
) as Credentials
const secrets = [credentials.password, credentials.totpSecret, credentials.userName]
const redact = (value: unknown): string => {
  let text = String(value)
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join('[SECRET]')
  }
  return text.replace(/Bearer\s+\S+|eyJ[\w.-]+/g, '[TOKEN]').replace(/1[3-9]\d{9}/g, '[PHONE]')
}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const events: Array<Record<string, unknown>> = []
function flush(): void {
  writeFileSync(LOG, `${JSON.stringify({ schema: 'round13-media-capture-v1', events }, null, 2)}\n`)
}
function logEvent(event: Record<string, unknown>): void {
  events.push({ at: new Date().toISOString(), ...event })
  flush()
}

function adb(args: string[], options: { timeout?: number; allowFail?: boolean } = {}): string {
  const result = spawnSync(ADB, ['-s', SERIAL, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: options.timeout ?? 30_000,
  })
  if (result.status !== 0 && options.allowFail !== true) {
    throw new Error(
      `adb ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').slice(0, 300)}`,
    )
  }
  return String(result.stdout ?? '')
}
const adbShell = (cmd: string, options?: { timeout?: number; allowFail?: boolean }): string =>
  adb(['shell', cmd], options)

async function screen(name: string): Promise<void> {
  const remote = `/sdcard/r13e-${Date.now()}.png`
  adbShell(`screencap -p ${remote}`)
  const local = path.join(SHOTS, `${name}.png`)
  mkdirSync(path.dirname(local), { recursive: true })
  const pull = spawnSync(ADB, ['-s', SERIAL, 'pull', remote, local], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  })
  if (pull.status !== 0 || !existsSync(local)) throw new Error('screenshot pull failed')
  adbShell(`rm -f ${remote}`, { allowFail: true })
  logEvent({
    step: name,
    kind: 'screenshot',
    file: `screenshots/${name}.png`,
    bytes: statSync(local).size,
  })
}

interface Cdp {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>
  evaluate: (expression: string) => Promise<unknown>
  onEvent: (listener: (msg: { method?: string; params?: Record<string, unknown> }) => void) => void
  close: () => void
}
async function connectCdp(): Promise<Cdp> {
  const targets = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()) as Array<{
    type?: string
    webSocketDebuggerUrl?: string
  }>
  const page = targets.find((target) => target.type === 'page')
  if (!page?.webSocketDebuggerUrl) throw new Error('no WebView page target on CDP port')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true })
    ws.addEventListener('error', () => reject(new Error('CDP ws error')), { once: true })
  })
  let seq = 0
  const pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }
  >()
  const listeners: Array<(msg: { method?: string; params?: Record<string, unknown> }) => void> = []
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data)) as {
      id?: number
      result?: Record<string, unknown>
      error?: unknown
      method?: string
      params?: Record<string, unknown>
    }
    if (message.id !== undefined && pending.has(message.id)) {
      const entry = pending.get(message.id)
      pending.delete(message.id)
      if (entry) {
        if (message.error) entry.reject(new Error(JSON.stringify(message.error)))
        else entry.resolve(message.result ?? {})
      }
    } else if (message.method) {
      for (const listener of listeners) listener({ method: message.method, params: message.params })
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
  const evaluate = async (expression: string): Promise<unknown> => {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    })
    if (result.exceptionDetails) throw new Error('evaluate exception')
    return (result.result as { value?: unknown } | undefined)?.value
  }
  return {
    send,
    evaluate,
    onEvent: (listener) => listeners.push(listener),
    close: () => ws.close(),
  }
}

interface UiState {
  hash: string
  testids: string[]
  home: boolean
  mfa: boolean
  error: string
  notice: string
  body: string
}
let cdp: Cdp
let deviceId = ''
let appPid = ''

async function state(): Promise<UiState> {
  return (await cdp.evaluate(`(() => {
    const q = (s) => document.querySelector(s)
    const txt = (s) => q(s)?.textContent?.trim() ?? ''
    return {
      hash: location.hash,
      testids: [...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')),
      home: !!q('[data-testid=home-screen]'),
      mfa: !!q('[data-testid=mfa-step]'),
      error: txt('[data-testid=login-error]') || txt('[data-testid=profile-error]'),
      notice: txt('[data-testid=login-notice]'),
      body: document.body.innerText.slice(0, 600),
    }
  })()`)) as UiState
}
async function waitFor(
  predicate: (value: UiState) => boolean,
  timeoutMs: number,
  label: string,
): Promise<UiState> {
  const start = Date.now()
  let last: UiState | undefined
  while (Date.now() - start < timeoutMs) {
    try {
      last = await state()
      if (predicate(last)) return last
    } catch {
      /* 页面重载 / 路由切换瞬间 */
    }
    await sleep(500)
  }
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last).slice(0, 500)}`)
}
async function tap(selector: string, label: string): Promise<void> {
  const rect = (await cdp.evaluate(`(() => {
    const e = document.querySelector(${JSON.stringify(selector)})
    if (!e) return null
    e.scrollIntoView({ block: 'center', inline: 'nearest' })
    const r = e.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height }
  })()`)) as { x: number; y: number; w: number; h: number } | null
  if (!rect) throw new Error(`tap target missing: ${selector}`)
  await sleep(350)
  const rect2 = (await cdp.evaluate(
    `(() => { const e = document.querySelector(${JSON.stringify(selector)}); const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })()`,
  )) as { x: number; y: number; w: number; h: number }
  const x = Math.round((rect2.x + rect2.w / 2) * DPR)
  const y = Math.round(TOP + (rect2.y + rect2.h / 2) * DPR)
  logEvent({ step: 'tap', kind: 'note', note: label })
  adbShell(`input tap ${x} ${y}`)
  await sleep(700)
}
async function typeInto(selector: string, value: string, label: string): Promise<void> {
  await tap(selector, label)
  await sleep(400)
  await cdp.send('Input.insertText', { text: value })
  await sleep(400)
  const length = (await cdp.evaluate(
    `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e ? e.value.length : -1 })()`,
  )) as number
  if (length !== value.length) throw new Error(`type mismatch for ${label}: ${length}`)
}

function attachNetwork(): void {
  cdp.onEvent((msg) => {
    if (msg.method === 'Network.requestWillBeSent') {
      const request = (msg.params?.request ?? {}) as {
        url?: string
        headers?: Record<string, string>
      }
      const rawUrl = String(request.url ?? '')
      if (!rawUrl.includes('/w/v1/')) return
      const headers = request.headers ?? {}
      for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === 'x-device-id' && /^d1_[0-9a-f]{32}$/.test(value)) deviceId = value
      }
    }
    if (msg.method === 'Network.responseReceived') {
      const response = (msg.params?.response ?? {}) as { url?: string }
      const url = String(response.url ?? '')
      if (!url.includes('/w/v1/')) return
      const requestId = String(msg.params?.requestId ?? '')
      void cdp
        .send('Network.getResponseBody', { requestId })
        .then((raw) => {
          try {
            const body = JSON.parse(String(raw.body ?? '')) as { code?: number; msg?: string }
            if (typeof body.code === 'number' && body.code !== 20000) {
              logEvent({
                step: 'envelope',
                kind: 'envelope',
                code: body.code,
                msg: redact(body.msg ?? '').slice(0, 120),
                url: url
                  .replace(/^https?:\/\/[^/]+/, '')
                  .replace(/\?.*$/, '')
                  .slice('/w/v1'.length),
              })
            }
          } catch {
            /* 非 JSON 响应 */
          }
        })
        .catch(() => undefined)
    }
  })
}

async function startApp(): Promise<void> {
  adbShell(`am force-stop ${APP_ID}`, { allowFail: true })
  adbShell(`am start -W -n ${APP_ID}/.MainActivity`)
  appPid = adbShell(`pidof ${APP_ID}`).trim()
  if (!appPid) throw new Error('app process not started')
  adb(['forward', '--remove', `tcp:${CDP_PORT}`], { allowFail: true })
  adb(['forward', `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${appPid}`])
  let connected = false
  for (let i = 0; i < 40 && !connected; i++) {
    try {
      const targets = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()) as unknown[]
      connected = Array.isArray(targets) && targets.length > 0
    } catch {
      /* 等待 */
    }
    if (!connected) await sleep(500)
  }
  if (!connected) throw new Error('WebView CDP target did not appear')
  cdp = await connectCdp()
  await cdp.send('Network.enable')
  await cdp.send('Runtime.enable')
  attachNetwork()
}

async function submitPasswordLogin(mfaShot: string | null): Promise<void> {
  let current = await waitFor(
    (value) => value.testids.includes('login-screen') || value.home,
    25_000,
    'login screen',
  )
  if (current.home) return
  await waitFor((value) => value.testids.includes('login-password-tab'), 10_000, 'password tab')
  await tap('[data-testid=login-password-tab]', 'login-password-tab')
  await waitFor((value) => value.testids.includes('password-identifier'), 8_000, 'password form')
  await typeInto('[data-testid=password-identifier]', credentials.userName, 'identifier')
  await typeInto('[data-testid=password-input]', credentials.password, 'password')
  await tap('[data-testid=password-login-submit]', 'password-login-submit')
  current = await waitFor(
    (value) => value.mfa || value.home || value.error !== '',
    90_000,
    'mfa / home after login',
  )
  if (current.error) throw new Error(`login error: ${redact(current.error).slice(0, 160)}`)
  if (current.mfa) {
    await waitFor(
      (value) => value.testids.includes('mfa-code') || value.error !== '',
      20_000,
      'mfa code input',
    )
    await sleep(700)
    if (mfaShot !== null) await screen(mfaShot)
    const code = await freshTotpCode(credentials.totpSecret)
    await tap('[data-testid=mfa-step] input', 'mfa-code-input')
    await cdp.send('Input.insertText', { text: code })
    await sleep(400)
    const length = (await cdp.evaluate(
      `document.querySelector('[data-testid=mfa-step] input').value.length`,
    )) as number
    if (length !== 6) throw new Error(`mfa input length ${length}`)
    await tap('[data-testid=mfa-step] button.primary', 'mfa-submit')
    current = await waitFor((value) => value.home || value.error !== '', 30_000, 'home after MFA')
    if (current.error) throw new Error(`mfa error: ${redact(current.error).slice(0, 160)}`)
  }
  if (!current.home) throw new Error(`login did not land; testids=${current.testids.join(',')}`)
}

async function deviceOwner(): Promise<string> {
  if (!/^d1_[0-9a-f]{32}$/.test(deviceId)) {
    throw new Error('deviceId not captured from signed request header')
  }
  const row = await withPg(async (pg) => {
    const result = await pg.query<{ user_id: string }>(
      'SELECT user_id FROM sys_user_device WHERE device_id = $1 LIMIT 1',
      [deviceId],
    )
    return result.rows[0] ?? null
  })
  if (!row) throw new Error('sys_user_device row not found')
  return row.user_id
}

async function main(): Promise<void> {
  // 0) 全新状态启动 → 登录（真实 OPAQUE + CAP 自动 + TOTP）
  adbShell(`am force-stop ${APP_ID}`, { allowFail: true })
  adbShell(`pm clear ${APP_ID}`)
  await startApp()
  await sleep(1000)
  let current = await waitFor(
    (value) => value.testids.includes('login-screen') || value.home,
    25_000,
    'login screen',
  )
  if (current.testids.includes('login-screen')) await screen('flows/login/01-login-page')
  await submitPasswordLogin('flows/login/02-mfa-step')
  await sleep(1500)
  await screen('flows/login/03-home-after-login')
  const userId = await deviceOwner()
  logEvent({
    step: 'login',
    kind: 'note',
    note: 'OPAQUE + CAP 自动 + TOTP → #/home；deviceId 来自 x-device-id（不入日志）',
  })

  // 1) 40118 账号锁定页：DB locked=true + 清锁屏缓存 → 重启应用 → 真实 LockGuard 40118 → /account-locked
  await withPg(async (pg) => {
    await pg.query(
      'UPDATE sys_user_device SET locked = true WHERE user_id = $1 AND device_id = $2',
      [userId, deviceId],
    )
  })
  await withRedis(async (redis) => {
    await redis.del([lockCacheKey(userId, deviceId), lockCacheKey(userId, 'global')])
  })
  adbShell(`am force-stop ${APP_ID}`, { allowFail: true })
  await startApp()
  current = await (async () => {
    const start = Date.now()
    let tapped = false
    let last: UiState | undefined
    while (Date.now() - start < 40_000) {
      try {
        last = await state()
        if (last.testids.includes('account-locked-page')) return last
        if (!tapped && last.home) {
          await tap('[data-testid=profile-entry]', 'profile-entry-bootstrap')
          tapped = true
        }
      } catch {
        /* 切页瞬间 */
      }
      await sleep(700)
    }
    throw new Error(
      `timeout waiting for account-locked-page; last=${JSON.stringify(last).slice(0, 400)}`,
    )
  })()
  await sleep(700)
  await screen('errors/40118-account-locked-page')
  logEvent({ step: '40118', kind: 'ui-text', text: redact(current.body).slice(0, 240) })
  // 收尾：解锁 + 清缓存 → 锁定页主操作回登录 → 重登
  await withPg(async (pg) => {
    await pg.query(
      'UPDATE sys_user_device SET locked = false WHERE user_id = $1 AND device_id = $2',
      [userId, deviceId],
    )
  })
  await withRedis(async (redis) => {
    await redis.del([lockCacheKey(userId, deviceId), lockCacheKey(userId, 'global')])
  })
  await tap('[data-testid=account-locked-login]', 'account-locked-login')
  await waitFor(
    (value) => value.testids.includes('login-screen'),
    25_000,
    'login screen after lock page',
  )
  await submitPasswordLogin(null)
  await sleep(1200)

  // 2) 40115 MFA 再验证落点：清 MFA verified 缓存 → profile 请求被真实 MFA 守卫 40115 → login?step=mfa
  const deleted = await withRedis((redis) => deleteMfaVerifiedCache(redis, userId, deviceId))
  logEvent({
    step: '40115-cache',
    kind: 'note',
    note: `清除 MFA verified 缓存 ${deleted} 个键（不计值）`,
  })
  await sleep(400)
  await cdp.evaluate(`location.hash = '#/profile'`).catch(() => undefined)
  current = await waitFor((value) => value.mfa, 45_000, 'mfa step after 40115')
  await sleep(900)
  await screen('errors/40115-mfa-reverify-step')
  logEvent({ step: '40115', kind: 'ui-text', text: redact(current.body).slice(0, 240) })
  logEvent({ step: 'done', kind: 'note', note: 'mobile expansion capture finished' })
  console.log('[round13-media-mobile-expansion] done →', OUT)
}

main()
  .catch((error: unknown) => {
    logEvent({
      step: 'FAILED',
      kind: 'note',
      note: redact(error instanceof Error ? (error.stack ?? error.message) : error).slice(0, 1200),
    })
    console.error(
      '[round13-media-mobile-expansion] FAILED:',
      redact(error instanceof Error ? error.message : error),
    )
    process.exitCode = 1
  })
  .finally(() => {
    flush()
    try {
      cdp?.close()
    } catch {
      /* noop */
    }
  })
