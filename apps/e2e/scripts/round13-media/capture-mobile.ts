/**
 * mobile 真实影像采集（Android AVD + 真 APK + WebView CDP + 真后端）：登录 / 设备封禁 / 设备锁定 / 40102 原因。
 * 运行（仓库根，需 AVD `emulator-5554` 已起、APK 已安装、3001 后端已起、`.auth/credentials.json` 就绪）：
 * `node_modules/.bin/jiti.cmd apps/e2e/scripts/round13-media/capture-mobile.ts`
 * APK 来源：`wt-r12-final/infra/native/android/app/build/outputs/apk/debug/app-debug.apk`（6e9e1c1f 构建）。
 * 输出：本轮 `media/raw/mobile/**`（截图 + capture-log.json；不含 token / 密码 / 手机号）。
 * LINK: apps/docs/src/zh-CN/content/flows/device-banned.md
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { withPg } from '../../lib/pg.ts'
import { deleteAuthSessionsForDevice, deleteDeviceKeys, withRedis } from '../../lib/redis.ts'
import { freshTotpCode } from '../../lib/totp-step.ts'

const REPO = process.cwd()
const OUT = path.join(REPO, 'verification-artifacts/2026-12-22-round13/media/raw/mobile')
const SHOTS = path.join(OUT, 'screenshots')
const LOG = path.join(OUT, 'capture-log.json')
mkdirSync(SHOTS, { recursive: true })

/** 环境变量经统一入口读取（不进 turbo 静态分析；默认指向本机 AVD SDK 与 emulator-5554） */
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
  const remote = `/sdcard/r13-${Date.now()}.png`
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
    url?: string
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
      body: document.body.innerText.slice(0, 500),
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
      /* 页面重载 / 路由切换瞬间 evaluate 可能失败，继续轮询 */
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
      const response = (msg.params?.response ?? {}) as { url?: string; status?: number }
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

async function setDeviceFlags(flags: { banned?: boolean; locked?: boolean }): Promise<void> {
  if (!/^d1_[0-9a-f]{32}$/.test(deviceId))
    throw new Error('mobile deviceId not captured from x-device-id')
  await withPg(async (pg) => {
    await pg.query('UPDATE sys_device SET banned = $2, locked = $3 WHERE device_id = $1', [
      deviceId,
      flags.banned ?? false,
      flags.locked ?? false,
    ])
  })
  await withRedis(async (redis) => {
    await deleteDeviceKeys(redis, deviceId)
  })
}

/**
 * 重启后落到设备页：mobile 冷启动可能停在 `#/home` 而不发受保护请求（首页只读本地会话态），
 * 此时点 `profile-entry` 触发一次真实 profile 请求 → DeviceGuard 40607/40606 → onForbidden → 设备页。
 */
async function reachDevicePage(testid: string, timeoutMs = 40_000): Promise<UiState> {
  const start = Date.now()
  let tapped = false
  let last: UiState | undefined
  while (Date.now() - start < timeoutMs) {
    try {
      last = await state()
      if (last.testids.includes(testid)) return last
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
    `timeout waiting for ${testid}; last=${JSON.stringify(last && { hash: last.hash, testids: last.testids })}`,
  )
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
    (value) =>
      value.mfa ||
      value.home ||
      value.error !== '' ||
      value.testids.includes('device-blocked-page') ||
      value.testids.includes('device-locked-page'),
    90_000,
    'mfa / home / device page after login',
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
    current = await waitFor(
      (value) =>
        value.home ||
        value.error !== '' ||
        value.testids.includes('device-blocked-page') ||
        value.testids.includes('device-locked-page'),
      30_000,
      'home / device page after MFA',
    )
    if (current.error) throw new Error(`mfa error: ${redact(current.error).slice(0, 160)}`)
  }
  if (
    !current.home &&
    !current.testids.includes('device-blocked-page') &&
    !current.testids.includes('device-locked-page')
  ) {
    throw new Error(`login did not land; testids=${current.testids.join(',')}`)
  }
}

async function main(): Promise<void> {
  // 0) 全新状态启动：清应用数据 → 登录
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
  if (!/^d1_[0-9a-f]{32}$/.test(deviceId)) {
    // 从已捕获的 /system/user/me/profile 请求头里找；仍没有则报错（不猜测）
    throw new Error('deviceId not captured from signed request header')
  }
  logEvent({
    step: 'login',
    kind: 'note',
    note: 'OPAQUE + CAP 自动 + TOTP → #/home；deviceId 来自 x-device-id（不入日志）',
  })

  // 1) 设备封禁：DB banned=true + 清设备缓存 → 重启应用触发受保护请求 → 40607 → /device-blocked
  await setDeviceFlags({ banned: true })
  adbShell(`am force-stop ${APP_ID}`, { allowFail: true })
  await startApp()
  current = await reachDevicePage('device-blocked-page')
  await sleep(700)
  await screen('flows/device-banned/01-device-blocked-page')
  logEvent({ step: '40607', kind: 'ui-text', text: redact(current.body).slice(0, 200) })
  // 退出登录 → 登录页一次性原因 banner
  await tap('[data-testid=device-blocked-logout]', 'device-blocked-logout')
  current = await waitFor(
    (value) => value.testids.includes('login-screen') && value.notice !== '',
    25_000,
    'login notice after blocked logout',
  )
  await sleep(700)
  await screen('flows/device-banned/02-login-notice-banner')
  logEvent({
    step: 'device-banned-notice',
    kind: 'ui-text',
    text: redact(current.notice).slice(0, 200),
  })
  // 重登：登录接口同样 40607 → 回设备页（防循环）
  await submitPasswordLogin(null)
  current = await waitFor(
    (value) => value.testids.includes('device-blocked-page'),
    35_000,
    'blocked again after relogin',
  )
  await sleep(600)
  await screen('flows/device-banned/03-relogin-back-to-blocked')
  // 解禁 → 退出 → 重登成功
  await setDeviceFlags({ banned: false })
  await tap('[data-testid=device-blocked-logout]', 'device-blocked-logout-2')
  await waitFor(
    (value) => value.testids.includes('login-screen'),
    25_000,
    'login screen after unban logout',
  )
  await submitPasswordLogin(null)
  await waitFor((value) => value.home, 35_000, 'home after unban relogin')
  await sleep(1200)
  await screen('flows/device-banned/04-unbanned-relogin-home')

  // 2) 设备锁定：DB locked=true + 清设备缓存 → 重启 → 40606 → /device-locked
  await setDeviceFlags({ locked: true })
  adbShell(`am force-stop ${APP_ID}`, { allowFail: true })
  await startApp()
  current = await reachDevicePage('device-locked-page')
  await sleep(700)
  await screen('flows/device-locked/01-device-locked-page')
  logEvent({ step: '40606', kind: 'ui-text', text: redact(current.body).slice(0, 200) })
  await tap('[data-testid=device-locked-recheck]', 'device-locked-recheck')
  await sleep(2500)
  const still = await state()
  logEvent({
    step: '40606-recheck-still-locked',
    kind: 'note',
    note: `testids=${still.testids.join(',')}`,
  })
  await screen('flows/device-locked/02-retry-still-locked')
  await setDeviceFlags({ locked: false })
  await tap('[data-testid=device-locked-recheck]', 'device-locked-recheck-unlocked')
  await waitFor(
    (value) => value.home || value.testids.includes('profile-screen'),
    30_000,
    'home after unlock recheck',
  )
  await sleep(1000)
  await screen('flows/device-locked/03-unlocked-retry-recovered')

  // 3) 40102 + userKickOther：撤 RT 墓碑 + 清会话缓存 → 下一次请求 → 40101 → refresh 40102+meta → 登录页 banner
  await withPg(async (pg) => {
    await pg.query(
      "UPDATE auth_refresh_token SET revoked = true, revoke_reason = 'userKickOther' WHERE device_id = $1 AND revoked = false",
      [deviceId],
    )
  })
  await withRedis(async (redis) => {
    await deleteAuthSessionsForDevice(redis, deviceId)
  })
  // 触发一次受保护请求（进资料页；404/401 都会走 runtime 的 40101→refresh）
  await sleep(500)
  await cdp.evaluate(`location.hash = '#/profile'`).catch(() => undefined)
  current = await waitFor(
    (value) => value.testids.includes('login-screen') && value.notice !== '',
    45_000,
    'login screen with session-end notice',
  )
  await sleep(700)
  await screen('errors/40102-revoked-userKickOther-banner')
  logEvent({ step: '40102', kind: 'ui-text', text: redact(current.notice).slice(0, 200) })
  logEvent({ step: 'done', kind: 'note', note: 'mobile media capture finished' })
  console.log('[round13-media-mobile] done →', OUT)
}

main()
  .catch((error: unknown) => {
    logEvent({
      step: 'FAILED',
      kind: 'note',
      note: redact(error instanceof Error ? (error.stack ?? error.message) : error).slice(0, 1200),
    })
    console.error(
      '[round13-media-mobile] FAILED:',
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
