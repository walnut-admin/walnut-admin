/**
 * Round13 后续① · miniapp 真影像扩覆盖（WeChat DevTools automator + 真后端；不伪造）：
 * 40118 真 LockGuard → pages/account-locked；40115 清 MFA 缓存 → pages/mfa；
 * 40119 真改密被 sensitive 守卫拦 → pages/step-up（不完成改密，root 口令不变）。
 * 前置：3001 后端 + DevTools automator 9421 + 本仓 miniapp 构建 + `.auth/credentials.json`。
 * 运行（仓库根）：`node_modules/.bin/jiti.cmd apps/e2e/scripts/round13-media/capture-miniapp-expansion.ts`
 * 输出：`verification-artifacts/.../media/raw/miniapp/screenshots/**` + `capture-log-expansion.json`。
 * LINK: apps/docs/src/zh-CN/content/errors/evidence.md
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { withPg } from '../../lib/pg.ts'
import { deleteMfaVerifiedCache, lockCacheKey, withRedis } from '../../lib/redis.ts'
import { freshTotpCode } from '../../lib/totp-step.ts'

const REPO = process.cwd()
const OUT = path.join(REPO, 'verification-artifacts/2026-12-22-round13/media/raw/miniapp')
const SHOTS = path.join(OUT, 'screenshots')
const LOG = path.join(OUT, 'capture-log-expansion.json')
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

interface MiniProgram {
  callWxMethod: (name: string, ...args: unknown[]) => Promise<unknown>
  evaluate: <T>(fn: (...args: never[]) => T, ...args: unknown[]) => Promise<T>
  reLaunch: (url: string) => Promise<void>
  screenshot: (options: { path: string }) => Promise<void>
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
let userId = ''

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
      if (r === 'pages/home/index') break
      await sleep(250)
    }
    if (r !== 'pages/home/index') throw new Error(`login did not land: ${r}`)
  } else if (current !== 'pages/home/index') {
    throw new Error(`login did not land: ${current}`)
  }
}

async function loadIdentity(): Promise<void> {
  const stored = await program.callWxMethod('getStorageSync', 'WALNUT_MINI_DEVICE_ID')
  deviceId = typeof stored === 'string' ? stored : ''
  if (!/^d1_[0-9a-f]{32}$/.test(deviceId)) throw new Error('miniapp deviceId missing in storage')
  const row = await withPg(async (pg) => {
    const result = await pg.query<{ user_id: string }>(
      'SELECT user_id FROM sys_user_device WHERE device_id = $1 LIMIT 1',
      [deviceId],
    )
    return result.rows[0] ?? null
  })
  if (!row) throw new Error('sys_user_device row not found')
  userId = row.user_id
  logEvent({ step: 'identity', kind: 'note', note: 'deviceId / userId 已解析（不入日志）' })
}

async function main(): Promise<void> {
  const { Automator } = (await import('@weapp-vite/miniprogram-automator')) as {
    Automator: AutomatorCtor
  }
  program = await new Automator().connect({ wsEndpoint: 'ws://127.0.0.1:9421', timeout: 30_000 })
  try {
    // 0) 登录（真实 OPAQUE + CAP 自动 + TOTP）
    await program.callWxMethod('clearStorageSync')
    await program.reLaunch('/pages/login/index')
    await sleep(700)
    await waitRoute('pages/login/index')
    await waitData((data) => data.capabilitiesState === 'ready', 'login page ready', 30_000)
    await submitPasswordLogin(null)
    await sleep(1200)
    await loadIdentity()

    // 1) 40118 账号锁定页：DB locked=true + 清锁屏缓存 → 下一次受保护请求被真实 LockGuard 拦截
    await withPg(async (pg) => {
      await pg.query(
        'UPDATE sys_user_device SET locked = true WHERE user_id = $1 AND device_id = $2',
        [userId, deviceId],
      )
    })
    await withRedis(async (redis) => {
      await redis.del([lockCacheKey(userId, deviceId), lockCacheKey(userId, 'global')])
    })
    await program.reLaunch('/pages/profile/index')
    await waitRoute('pages/account-locked/index', 35_000)
    await waitData(
      (data) => data.message !== undefined && data.message !== '',
      'account-locked copy',
      15_000,
    )
    await sleep(700)
    await shot('errors/40118-account-locked-page')
    const locked = await pageData()
    logEvent({
      step: '40118',
      kind: 'ui-text',
      text: redact(`${String(locked.title ?? '')} | ${String(locked.message ?? '')}`).slice(0, 240),
    })
    // 收尾：解除 DB 锁定 + 清缓存，然后走页面主操作回登录（不自动重试）
    await withPg(async (pg) => {
      await pg.query(
        'UPDATE sys_user_device SET locked = false WHERE user_id = $1 AND device_id = $2',
        [userId, deviceId],
      )
    })
    await withRedis(async (redis) => {
      await redis.del([lockCacheKey(userId, deviceId), lockCacheKey(userId, 'global')])
    })
    await callMethod('backToLogin')
    await waitRoute('pages/login/index', 20_000)
    await sleep(800)

    // 2) 40115 MFA 再验证落点：清 MFA 已验证缓存 → 非登录页请求被真实 MFA 守卫 40115 → reLaunch MFA 页
    await submitPasswordLogin(null)
    await sleep(1200)
    await loadIdentity()
    const deleted = await withRedis((redis) => deleteMfaVerifiedCache(redis, userId, deviceId))
    logEvent({
      step: '40115-cache',
      kind: 'note',
      note: `清除 MFA verified 缓存 ${deleted} 个键（不计值）`,
    })
    await program.reLaunch('/pages/profile/index')
    await waitRoute('pages/mfa/index', 35_000)
    await waitData(
      (data) => data.statusState === 'ready' || data.statusState === 'failed',
      'mfa landing status',
      20_000,
    )
    await sleep(800)
    await shot('errors/40115-mfa-reverify-page')
    const mfaData = await pageData()
    logEvent({
      step: '40115',
      kind: 'ui-text',
      text: redact(
        `${String(mfaData.titleKey ?? '')} | ${String(mfaData.statusState ?? '')} | ${String(mfaData.errorMessage ?? mfaData.error ?? '')}`,
      ).slice(0, 240),
    })
    await callMethod('goLogin')
    await waitRoute('pages/login/index', 20_000)
    await sleep(800)

    // 3) 40119 step-up：真实改密 change-password/finish 被 sensitive 守卫 40119 → navigateTo step-up 页
    await submitPasswordLogin(null)
    await sleep(1200)
    await loadIdentity()
    await program.reLaunch('/pages/password/index')
    await waitRoute('pages/password/index', 25_000)
    await waitData((data) => data.statusState === 'ready', 'password status ready', 25_000)
    await sleep(500)
    await callMethod('handleCurrentPasswordInput', { detail: { value: credentials.password } })
    await sleep(250)
    await callMethod('handleNewPasswordInput', { detail: { value: 'Media-Expansion-2026!aA' } })
    await waitData((data) => data.canSubmitChange === true, 'canSubmitChange', 10_000)
    await sleep(300)
    await callMethod('handleSubmitChange')
    await waitRoute('pages/step-up/index', 45_000)
    await waitData(
      (data) => data.state !== null && data.state !== undefined,
      'step-up state',
      15_000,
    )
    await sleep(900)
    await shot('errors/40119-step-up-page')
    const stepUp = await pageData()
    logEvent({
      step: '40119',
      kind: 'ui-text',
      text: redact(
        `step-up page loaded; state=${stepUp.state === null ? 'null' : 'present'}`,
      ).slice(0, 200),
    })
    // 不完成改密：取消 step-up，root 口令保持原值
    await callMethod('cancel')
    await sleep(1200)
    logEvent({ step: 'done', kind: 'note', note: 'miniapp expansion capture finished' })
    console.log('[round13-media-miniapp-expansion] done →', OUT)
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
    '[round13-media-miniapp-expansion] FAILED:',
    redact(error instanceof Error ? error.message : error),
  )
  process.exitCode = 1
})
