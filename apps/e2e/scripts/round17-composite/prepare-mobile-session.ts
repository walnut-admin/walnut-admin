/**
 * Round17 · 跨端分栏联动前置：把 AVD 手机端恢复到「已登录首页」。
 *
 * 用途：真实联动录制要求 AVD 已有可用登录态（首页 / 个人资料页）。如果上一轮录制或其它
 * E2E 回归把会话踢掉、或手机停在设备锁定页，本脚本用真实 UI 重新登录（密码 OPAQUE + TOTP），
 * 不 pm clear、不动 Web 端、不写 DB。只在 AVD（emulator-5554）上执行。
 *
 * 运行（仓库根，需 3001 后端已起、`.auth/credentials.json` 就绪、WebView CDP 可连）：
 * `node apps/e2e/scripts/round17-composite/prepare-mobile-session.ts`
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { freshTotpCode } from '../../lib/totp-step.ts'
import { readCredentials } from '../../scripts/env.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round17/composite-video/real-linkage')
mkdirSync(OUT, { recursive: true })

const ADB = path.join(
  process.env.ANDROID_HOME ?? 'C:/Users/tron/AppData/Local/walnut-android/sdk',
  'platform-tools',
  'adb.exe',
)
const SERIAL = process.env.ANDROID_SERIAL ?? 'emulator-5554'
const CDP_PORT = 9222
const APP_ID = 'com.walnut.mobile'
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function adb(args: string[], timeout = 30_000): string {
  const result = spawnSync(ADB, ['-s', SERIAL, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
  })
  if (result.status !== 0)
    throw new Error(
      `adb ${args.join(' ')}: ${(result.stderr || result.stdout || '').slice(0, 200)}`,
    )
  return String(result.stdout ?? '')
}
const adbShell = (cmd: string, timeout = 30_000): string => adb(['shell', cmd], timeout)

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
    screenY = (JSON.parse(target.description ?? '{}') as { screenY?: number }).screenY ?? screenY
  } catch {
    /* fallback */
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

interface UiState {
  hash: string
  testids: string[]
  home: boolean
  profile: boolean
  lockedPage: boolean
  login: boolean
  mfa: boolean
  error: string
}
async function state(cdp: Cdp): Promise<UiState> {
  return cdp.evaluate<UiState>(`(() => ({
    hash: location.hash,
    testids: [...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')),
    home: !!document.querySelector('[data-testid=home-screen]'),
    profile: !!document.querySelector('[data-testid=profile-screen]'),
    lockedPage: !!document.querySelector('[data-testid=device-locked-page]'),
    login: !!document.querySelector('[data-testid=login-screen]'),
    mfa: !!document.querySelector('[data-testid=mfa-step]'),
    error: (document.querySelector('[data-testid=login-error]')?.textContent || '').trim(),
  }))()`)
}
async function waitFor(
  cdp: Cdp,
  predicate: (value: UiState) => boolean,
  timeoutMs: number,
  label: string,
): Promise<UiState> {
  const started = Date.now()
  let last: UiState | undefined
  while (Date.now() - started < timeoutMs) {
    try {
      last = await state(cdp)
      if (predicate(last)) return last
    } catch {
      /* route transition */
    }
    await sleep(350)
  }
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last)?.slice(0, 350)}`)
}
async function tap(cdp: Cdp, screenY: number, selector: string): Promise<void> {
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
  if (!rect) throw new Error(`tap target missing: ${selector}`)
  await sleep(350)
  adbShell(
    `input tap ${Math.round((rect.x + rect.w / 2) * rect.dpr)} ${Math.round(screenY + (rect.y + rect.h / 2) * rect.dpr)}`,
  )
  await sleep(650)
}
async function typeInto(cdp: Cdp, screenY: number, selector: string, value: string): Promise<void> {
  await tap(cdp, screenY, selector)
  await sleep(250)
  await cdp.send('Input.insertText', { text: value })
  await sleep(300)
  const length = await cdp.evaluate<number>(
    `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e ? e.value.length : -1 })()`,
  )
  if (length !== value.length) throw new Error(`type mismatch for ${selector}: ${length}`)
}

async function main(): Promise<void> {
  const credentials = readCredentials()
  const appPid = adbShell(`pidof ${APP_ID}`).trim()
  if (!appPid) throw new Error(`${APP_ID} is not running; open the app on the AVD first`)
  try {
    adb(['forward', '--remove', `tcp:${CDP_PORT}`])
  } catch {
    /* no existing forward */
  }
  adb(['forward', `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${appPid}`])
  await sleep(500)
  const { cdp, screenY } = await connectCdp()
  const log: string[] = []
  const note = (message: string) => {
    log.push(`${new Date().toISOString()} ${message}`)
    console.log(message)
  }
  try {
    let current = await waitFor(
      cdp,
      (value) => value.home || value.profile || value.lockedPage || value.login,
      20_000,
      'app shell',
    )
    note(
      `start state: hash=${current.hash} home=${current.home} profile=${current.profile} locked=${current.lockedPage} login=${current.login}`,
    )

    if (current.lockedPage) {
      note('on device-locked page → tap 退出登录（真实 UI，清本地会话）')
      await tap(cdp, screenY, '[data-testid=device-locked-logout]')
      current = await waitFor(
        cdp,
        (value) => value.login || value.home,
        15_000,
        'login screen after logout',
      )
    }
    if (current.profile) {
      await tap(cdp, screenY, '[aria-label="返回首页"]')
      current = await waitFor(cdp, (value) => value.home, 10_000, 'home')
    }
    if (!current.home) {
      await waitFor(
        cdp,
        (value) => value.testids.includes('login-password-tab'),
        12_000,
        'password tab',
      )
      await tap(cdp, screenY, '[data-testid=login-password-tab]')
      await waitFor(
        cdp,
        (value) => value.testids.includes('password-identifier'),
        8_000,
        'password form',
      )
      await typeInto(cdp, screenY, '[data-testid=password-identifier]', credentials.userName)
      await typeInto(cdp, screenY, '[data-testid=password-input]', credentials.password)
      await tap(cdp, screenY, '[data-testid=password-login-submit]')
      current = await waitFor(
        cdp,
        (value) => value.mfa || value.home || value.error !== '',
        90_000,
        'mfa / home after login',
      )
      if (current.error) throw new Error(`login error: ${current.error.slice(0, 120)}`)
      if (current.mfa) {
        note('MFA step → fresh TOTP via shared ledger')
        await waitFor(
          cdp,
          (value) => value.testids.includes('mfa-code') || value.error !== '',
          20_000,
          'mfa code input',
        )
        await sleep(500)
        const code = await freshTotpCode(credentials.totpSecret)
        await tap(cdp, screenY, '[data-testid=mfa-step] input')
        await cdp.send('Input.insertText', { text: code })
        await sleep(300)
        const length = await cdp.evaluate<number>(
          `document.querySelector('[data-testid=mfa-step] input').value.length`,
        )
        if (length !== 6) throw new Error(`mfa input length ${length}`)
        await tap(cdp, screenY, '[data-testid=mfa-step] button.primary')
        current = await waitFor(
          cdp,
          (value) => value.home || value.error !== '',
          30_000,
          'home after MFA',
        )
        if (current.error) throw new Error(`mfa error: ${current.error.slice(0, 120)}`)
      }
    }
    current = await waitFor(cdp, (value) => value.home, 15_000, 'home')
    const deviceId = await cdp.evaluate<string>(
      `localStorage.getItem('WALNUT_MOBILE_APP_DEVICE_ID') || ''`,
    )
    note(`ready: home=true deviceId=${deviceId}`)
    writeFileSync(
      path.join(OUT, 'prepare-mobile.json'),
      `${JSON.stringify({ ok: true, at: new Date().toISOString(), deviceId, log }, null, 2)}\n`,
    )
  } finally {
    cdp.close()
  }
}

try {
  await main()
} catch (error) {
  mkdirSync(OUT, { recursive: true })
  writeFileSync(
    path.join(OUT, 'prepare-mobile.json'),
    `${JSON.stringify({ ok: false, at: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) }, null, 2)}\n`,
  )
  console.error(error)
  process.exitCode = 1
}
