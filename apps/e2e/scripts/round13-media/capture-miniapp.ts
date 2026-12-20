/**
 * miniapp 真实影像采集（WeChat DevTools automator + 真后端）：登录 / 设备封禁 / 设备锁定 / 40102 原因。
 * 运行（仓库根）：`node_modules/.bin/jiti.cmd apps/e2e/scripts/round13-media/capture-miniapp.ts`
 * 前置：3001 后端已起（default profile 栈）、DevTools automator `ws://127.0.0.1:9421` 已连着本仓 miniapp 构建、
 * `apps/e2e/.auth/credentials.json` 含 root 凭据 + TOTP secret。
 * 输出：本轮 `media/raw/miniapp/**`（截图 + capture-log.json；不含 token / 密码 / 完整设备号）。
 * LINK: apps/docs/src/zh-CN/content/flows/device-banned.md
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { withPg } from '../../lib/pg.ts'
import { deleteAuthSessionsForDevice, deleteDeviceKeys, withRedis } from '../../lib/redis.ts'
import { freshTotpCode } from '../../lib/totp-step.ts'

const REPO = process.cwd()
const OUT = path.join(REPO, 'verification-artifacts/2026-12-22-round13/media/raw/miniapp')
const SHOTS = path.join(OUT, 'screenshots')
const LOG = path.join(OUT, 'capture-log.json')
mkdirSync(SHOTS, { recursive: true })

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
  return text.replace(/Bearer\s+\S+|eyJ[\w.-]+/g, '[TOKEN]')
}

interface PageInstance {
  route?: string
  data?: Record<string, unknown>
  [key: string]: unknown
}
declare function getCurrentPages(): PageInstance[]

interface Cdp {
  enable: (options: Record<string, unknown>) => Promise<void>
  onEvent: (
    listener: (domain: string, event: string, params: Record<string, unknown>) => void,
  ) => void
  sendCommand: (
    domain: string,
    method: string,
    params?: Record<string, unknown>,
    options?: Record<string, unknown>,
  ) => Promise<unknown>
}
interface MiniProgram {
  callWxMethod: (name: string, ...args: unknown[]) => Promise<unknown>
  evaluate: <T>(fn: (...args: never[]) => T, ...args: unknown[]) => Promise<T>
  reLaunch: (url: string) => Promise<void>
  screenshot: (options: { path: string }) => Promise<void>
  addListener: (event: string, listener: (entry: unknown) => void) => void
  enableLog: (duration: number, options: Record<string, unknown>) => Promise<void>
  CDP: () => Cdp
}
interface AutomatorCtor {
  new (): { connect: (options: { wsEndpoint: string; timeout: number }) => Promise<MiniProgram> }
}

const events: Array<Record<string, unknown>> = []
function flush(): void {
  writeFileSync(LOG, `${JSON.stringify({ schema: 'round13-media-capture-v1', events }, null, 2)}\n`)
}
function logEvent(event: Record<string, unknown>): void {
  events.push({ at: new Date().toISOString(), ...event })
  flush()
}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

let program: MiniProgram
let deviceId = ''

async function shot(name: string): Promise<void> {
  const file = path.join(SHOTS, `${name}.png`)
  mkdirSync(path.dirname(file), { recursive: true })
  await program.screenshot({ path: file })
  if (!existsSync(file) || statSync(file).size <= 0) throw new Error(`screenshot invalid: ${name}`)
  logEvent({
    step: name,
    kind: 'screenshot',
    file: `screenshots/${name}.png`,
    bytes: statSync(file).size,
  })
}

async function route(): Promise<string> {
  const raw = await program.evaluate(() => {
    const pages = getCurrentPages()
    return pages.length > 0 ? (pages[pages.length - 1]?.route ?? '') : ''
  })
  return String(raw).replace(/^\/+|\/+$/g, '')
}
async function pageData(): Promise<Record<string, unknown>> {
  return await program.evaluate(() => getCurrentPages().at(-1)?.data ?? {})
}
async function callMethod(method: string, ...args: unknown[]): Promise<void> {
  await program.evaluate(
    (name, methodArgs) => {
      const page = getCurrentPages().at(-1)
      const fn = page?.[name]
      if (typeof fn !== 'function') throw new TypeError(`page method missing: ${String(name)}`)
      ;(fn as (...values: unknown[]) => unknown).apply(page as PageInstance, methodArgs)
      return true
    },
    method,
    args,
  )
}
async function waitRoute(expected: string, timeout = 30_000): Promise<void> {
  const end = Date.now() + timeout
  let last = ''
  while (Date.now() < end) {
    last = await route()
    if (last === expected) return
    await sleep(250)
  }
  throw new Error(`route timeout: expected ${expected}, got ${last}`)
}
async function waitData(
  predicate: (data: Record<string, unknown>) => boolean,
  label: string,
  timeout = 30_000,
): Promise<Record<string, unknown>> {
  const end = Date.now() + timeout
  let last: Record<string, unknown> = {}
  while (Date.now() < end) {
    try {
      last = await pageData()
      if (predicate(last)) return last
    } catch {
      /* 页面切换瞬间 evaluate 可能失败，重试 */
    }
    await sleep(250)
  }
  throw new Error(`page data timeout: ${label}; keys=${Object.keys(last).join(',')}`)
}

async function setDeviceFlags(flags: { banned?: boolean; locked?: boolean }): Promise<void> {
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

async function submitPasswordLogin(mfaShot: string | null): Promise<void> {
  await waitData((data) => data.capabilitiesState === 'ready', 'login capabilities', 30_000)
  await callMethod('switchLoginMode', 'password')
  await waitData((data) => data.loginMode === 'password', 'loginMode=password', 8_000)
  await callMethod('handleIdentifierInput', { detail: { value: credentials.userName } })
  await callMethod('handlePasswordInput', { detail: { value: credentials.password } })
  if ((await pageData()).agreed !== true) {
    await callMethod('toggleAgreement')
    await waitData((data) => data.agreed === true, 'agreed=true', 8_000)
  }
  await callMethod('handlePasswordLogin')
  const end = Date.now() + 40_000
  let current = ''
  while (Date.now() < end) {
    try {
      current = await route()
      if (current === 'pages/home/index' || current === 'pages/mfa/index') break
      if (current === 'pages/device-blocked/index' || current === 'pages/device-locked/index')
        return
    } catch {
      /* 切页瞬间 */
    }
    await sleep(250)
  }
  if (current === 'pages/mfa/index') {
    await waitData(
      (data) => data.statusState === 'ready' || data.statusState === 'failed',
      'mfa page status',
      15_000,
    )
    if (mfaShot !== null) await shot(mfaShot)
    const code = await freshTotpCode(credentials.totpSecret)
    await callMethod('handleInput', { detail: { value: code } })
    await sleep(300)
    await callMethod('handleSubmit')
    const endHome = Date.now() + 25_000
    let r = ''
    while (Date.now() < endHome) {
      r = await route()
      if (r === 'pages/home/index' || r === 'pages/device-blocked/index') break
      await sleep(250)
    }
    if (r !== 'pages/home/index' && r !== 'pages/device-blocked/index') {
      throw new Error(`login did not land: ${r}`)
    }
  } else if (current !== 'pages/home/index' && current !== 'pages/device-blocked/index') {
    throw new Error(`login did not land: ${current}`)
  }
}

async function captureDeviceBanLock(): Promise<void> {
  // 1) 登录（真实 OPAQUE + CAP 自动求解 + TOTP）
  await program.callWxMethod('clearStorageSync')
  await program.reLaunch('/pages/login/index')
  await sleep(700)
  await waitRoute('pages/login/index')
  await waitData((data) => data.capabilitiesState === 'ready', 'login page ready', 30_000)
  await sleep(500)
  await shot('flows/login/01-login')
  await submitPasswordLogin('flows/login/02-mfa-step')
  await sleep(1500)
  await shot('flows/login/03-home')
  const stored = await program.callWxMethod('getStorageSync', 'WALNUT_MINI_DEVICE_ID')
  deviceId = typeof stored === 'string' ? stored : ''
  if (!/^d1_[0-9a-f]{32}$/.test(deviceId)) throw new Error('miniapp deviceId missing in storage')
  logEvent({
    step: 'login',
    kind: 'note',
    note: 'OPAQUE + CAP 自动 + TOTP → home；deviceId 已登记（不入日志）',
  })

  // 2) 设备封禁：DB banned=true + 清设备缓存 → 下一次受保护请求 → 真实 40607 → pages/device-blocked
  await setDeviceFlags({ banned: true })
  await program.reLaunch('/pages/profile/index')
  await waitRoute('pages/device-blocked/index', 35_000)
  await sleep(700)
  await shot('flows/device-banned/01-device-blocked-page')
  const blocked = await pageData()
  logEvent({
    step: '40607',
    kind: 'ui-text',
    text: redact(`${String(blocked.title ?? '')} | ${String(blocked.message ?? '')}`).slice(0, 200),
  })
  await callMethod('logout')
  await waitRoute('pages/login/index', 20_000)
  await waitData(
    (data) =>
      data.deviceLoginNotice === 'blocked' ||
      (data.loginNotice !== null && data.loginNotice !== undefined),
    'blocked login notice',
    15_000,
  )
  await sleep(700)
  await shot('flows/device-banned/02-login-notice-banner')

  // 3) 重登：登录接口同样被 DeviceGuard 挡（40607）→ 回设备页（防登录循环）
  await submitPasswordLogin(null)
  await waitRoute('pages/device-blocked/index', 30_000)
  await sleep(600)
  await shot('flows/device-banned/03-relogin-back-to-blocked')

  // 4) 解禁 → 退出登录 → 重登成功回首页
  await setDeviceFlags({ banned: false })
  await callMethod('logout')
  await waitRoute('pages/login/index', 20_000)
  await sleep(500)
  await submitPasswordLogin(null)
  await waitRoute('pages/home/index', 30_000)
  await sleep(1000)
  await shot('flows/device-banned/04-unbanned-relogin-home')

  // 5) 设备锁定：DB locked=true + 清设备缓存 → 40606 → pages/device-locked
  await setDeviceFlags({ locked: true })
  await program.reLaunch('/pages/profile/index')
  await waitRoute('pages/device-locked/index', 35_000)
  await sleep(700)
  await shot('flows/device-locked/01-device-locked-page')
  const locked = await pageData()
  logEvent({
    step: '40606',
    kind: 'ui-text',
    text: redact(`${String(locked.title ?? '')} | ${String(locked.message ?? '')}`).slice(0, 200),
  })
  // 仍锁定时点「重新检测」→ 仍 40606 → 留在设备页
  await callMethod('recheck')
  await sleep(2500)
  const still = await route()
  logEvent({ step: '40606-recheck-still-locked', kind: 'note', note: `route=${still}` })
  await shot('flows/device-locked/02-retry-still-locked')

  // 6) 解锁 → 重新检测 → 回首页
  await setDeviceFlags({ locked: false })
  await callMethod('recheck')
  await waitRoute('pages/home/index', 30_000)
  await sleep(900)
  await shot('flows/device-locked/03-unlocked-retry-recovered')

  // 7) 40102 + userKickOther：撤 RT 墓碑 + 清会话缓存 → 下一次请求 → 40101 → refresh 40102+meta → 登录页原因 banner
  await withPg(async (pg) => {
    await pg.query(
      "UPDATE auth_refresh_token SET revoked = true, revoke_reason = 'userKickOther' WHERE device_id = $1 AND revoked = false",
      [deviceId],
    )
  })
  await withRedis(async (redis) => {
    await deleteAuthSessionsForDevice(redis, deviceId)
  })
  await program.reLaunch('/pages/profile/index')
  await waitRoute('pages/login/index', 35_000)
  await waitData(
    (data) =>
      data.sessionEndNotice !== null && data.sessionEndNotice !== undefined
        ? true
        : data.loginNotice !== null && data.loginNotice !== undefined,
    'session-end login notice',
    15_000,
  )
  await sleep(800)
  await shot('errors/40102-revoked-userKickOther-banner')
  const notice = await pageData()
  logEvent({
    step: '40102',
    kind: 'ui-text',
    text: redact(JSON.stringify(notice.sessionEndNotice ?? notice.loginNotice ?? {}).slice(0, 300)),
  })
}

async function main(): Promise<void> {
  const automatorPath = pathToFileURL(
    path.join(REPO, 'apps/miniapp/node_modules/@weapp-vite/miniprogram-automator/dist/index.mjs'),
  ).href
  const { Automator } = (await import(automatorPath)) as { Automator: AutomatorCtor }
  program = await new Automator().connect({
    wsEndpoint: 'ws://127.0.0.1:9421',
    timeout: 30_000,
  })
  try {
    program.addListener('console', (entry) => {
      const text = redact(JSON.stringify(entry))
      if (/"type":"error"|"level":"error"|"level":40/.test(text)) {
        logEvent({ step: 'console', kind: 'note', note: text.slice(0, 400) })
      }
    })
    try {
      await program.enableLog(3000, { structured: true })
    } catch {
      /* console 采集可选，失败不阻断截图 */
    }
    const cdp = program.CDP()
    await cdp.enable({ timeout: 8000 })
    cdp.onEvent((domain: string, event: string, params: Record<string, unknown>) => {
      if (domain !== 'Network' || event !== 'responseReceived') return
      const requestId = String(params.requestId ?? '')
      void cdp
        .sendCommand('Network', 'getResponseBody', { requestId }, { timeout: 5000 })
        .then((raw) => {
          const body = (raw as { body?: string }).body ?? ''
          const parsed = JSON.parse(body) as { code?: number; msg?: string }
          if (typeof parsed.code === 'number' && parsed.code !== 20000) {
            logEvent({
              step: 'envelope',
              kind: 'envelope',
              code: parsed.code,
              msg: redact(parsed.msg ?? ''),
            })
          }
        })
        .catch(() => undefined)
    })
    await cdp.sendCommand('Network', 'enable', {}, { timeout: 8000 }).catch(() => undefined)
    await captureDeviceBanLock()
    logEvent({ step: 'done', kind: 'note', note: 'miniapp media capture finished' })
    console.log('[round13-media-miniapp] done →', OUT)
  } finally {
    flush()
  }
}

main().catch((error: unknown) => {
  logEvent({
    step: 'FAILED',
    kind: 'note',
    note: redact(error instanceof Error ? (error.stack ?? error.message) : error).slice(0, 1200),
  })
  console.error(
    '[round13-media-miniapp] FAILED:',
    redact(error instanceof Error ? error.message : error),
  )
  process.exitCode = 1
})
