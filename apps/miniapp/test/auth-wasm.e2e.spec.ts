import type { MiniProgram } from '@weapp-vite/miniprogram-automator'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { WalnutAdminConstAppTokenKey } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyE2eGate } from './e2e-gate'

/**
 * 真链路 DevTools 闭环（需显式开启）：
 * `MINIAPP_REAL_AUTH_E2E=1` + 已用本地后端地址构建 dist + 后端 :3300 + DB/Redis。
 * 覆盖能力探测、OTP 登录、WXWebAssembly CAP（X-Cap-Token）、OPAQUE 登录 /
 * 设置 / 改密、会话持久化与 40120 刷新、二维码入口能力。
 * 普通 `test:weapp` 不设该环境变量时整组跳过（只跑 mock 冒烟）。
 */
const ENABLED = process.env.MINIAPP_REAL_AUTH_E2E === '1'
const PROJECT_PATH = path.resolve(import.meta.dirname, '..')
const SERVER_DIR = path.resolve(PROJECT_PATH, '..', 'server')
const CLI_CANDIDATES = [
  process.env.MINIAPP_DEVTOOLS_CLI,
  'C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat',
  'C:/Program Files/Tencent/微信web开发者工具/cli.bat',
].filter((value): value is string => Boolean(value))
const cliPath = CLI_CANDIDATES.find((candidate) => existsSync(candidate))
const distReady = existsSync(path.join(PROJECT_PATH, 'dist', 'app.json'))

const reason = !ENABLED
  ? 'MINIAPP_REAL_AUTH_E2E != 1'
  : !cliPath
    ? '未找到微信开发者工具 CLI'
    : !distReady
      ? '缺少 dist（先 build:weapp）'
      : null
// strict 下「未开启真实链路」也算 skip → fail（10 passed / 1 skipped 不能被当成全链通过）。
const gate = applyE2eGate({
  label: 'miniapp:real-auth-e2e',
  skipReason: reason,
  strictHint:
    '真实 DevTools 链路必须同时满足：MINIAPP_REAL_AUTH_E2E=1、dist 含本地后端地址、后端 :3300 + DB/Redis；只跑 mock 冒烟时不要设 MINIAPP_E2E_REQUIRE=1。',
})

const suite = gate === 'skip' ? describe.skip : describe
const SUITE_START = new Date(Date.now() - 60_000).toISOString()
const EMAIL = `miniapp-wasm-e2e-${Date.now()}@example.com`
const PASSWORD_SET = 'Wasm-E2E-Pass-2026!'
const PASSWORD_CHANGED = 'Wasm-E2E-Pass2-2026!'

let miniProgram: MiniProgram | undefined
const consoleErrors: string[] = []
const consoleEntries: string[] = []

declare const getCurrentPages: () => Array<Record<string, unknown>>
declare const wx: {
  request: (options: {
    url: string
    method: string
    header: Record<string, string>
    success: (res: { statusCode: number; data: unknown }) => void
    fail: (error: unknown) => void
  }) => void
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function runServerScript<T>(script: string, env: Record<string, string>): T {
  const result = spawnSync(
    process.execPath,
    ['--env-file=env-local/.env.development', '--input-type=module', '-e', script],
    {
      cwd: SERVER_DIR,
      env: { ...process.env, ...env },
      encoding: 'utf8',
    },
  )
  if (result.status !== 0) {
    throw new Error(
      `[real-e2e] server script failed (${String(result.status)}): ${result.stderr || result.stdout}`,
    )
  }
  const lines = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const last = lines[lines.length - 1]
  if (last === undefined) {
    throw new Error('[real-e2e] server script produced no output')
  }
  return JSON.parse(last) as T
}

const READ_OTP_SCRIPT = `
import { createClient } from 'redis';
const c = createClient({
  socket: { host: process.env.APP_REDIS_HOST, port: Number(process.env.APP_REDIS_PORT) },
  password: process.env.APP_REDIS_PASS || undefined,
  database: Number(process.env.APP_REDIS_DB || 0),
});
await c.connect();
const email = process.env.E2E_EMAIL;
const keys = await c.keys('WALNUT_CACHE_AUTH:VERIFY_CODE:*' + email + '*');
const out = {};
for (const k of keys) {
  const raw = await c.get(k);
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw);
      out[k] = String(parsed.v ?? parsed);
    } catch {
      out[k] = raw;
    }
  }
}
await c.quit();
console.log(JSON.stringify(out));
`

const CAP_CACHE_SCRIPT = `
import { createClient } from 'redis';
const c = createClient({
  socket: { host: process.env.APP_REDIS_HOST, port: Number(process.env.APP_REDIS_PORT) },
  password: process.env.APP_REDIS_PASS || undefined,
  database: Number(process.env.APP_REDIS_DB || 0),
});
await c.connect();
const keys = await c.keys('WALNUT_CACHE_SECURITY:CAP_TOKEN:' + process.env.E2E_DEVICE_ID + ':*');
await c.quit();
console.log(JSON.stringify({ count: keys.length }));
`

const BUMP_AUTHZ_SCRIPT = `
import { Client } from 'pg';
import { createClient } from 'redis';
const pg = new Client({
  host: process.env.DATABASE_PG_HOST,
  port: Number(process.env.DATABASE_PG_PORT),
  user: process.env.DATABASE_PG_USER,
  password: process.env.DATABASE_PG_PASS,
  database: process.env.DATABASE_PG_NAME,
});
await pg.connect();
const found = await pg.query(
  "SELECT id FROM sys_user WHERE realm = 'app' AND created_at >= $1 ORDER BY created_at DESC LIMIT 1",
  [process.env.E2E_SINCE],
);
await pg.end();
const userId = found.rows[0]?.id;
if (typeof userId !== 'string') {
  console.log(JSON.stringify({ ok: false }));
} else {
  const redis = createClient({
    socket: { host: process.env.APP_REDIS_HOST, port: Number(process.env.APP_REDIS_PORT) },
    password: process.env.APP_REDIS_PASS || undefined,
    database: Number(process.env.APP_REDIS_DB || 0),
  });
  await redis.connect();
  const version = await redis.incr('WALNUT_CACHE_AUTH:USER:VERSION:' + userId);
  await redis.quit();
  console.log(JSON.stringify({ ok: true, userId, version }));
}
`

function readOtpCodes(email: string): Record<string, string> {
  return runServerScript<Record<string, string>>(READ_OTP_SCRIPT, { E2E_EMAIL: email })
}

async function waitForOtpCode(
  email: string,
  purpose: 'login' | 'reauth',
  timeout = 15_000,
): Promise<string> {
  const deadline = Date.now() + timeout
  let last: Record<string, string> = {}
  while (Date.now() < deadline) {
    last = readOtpCodes(email)
    const entries = Object.entries(last).filter(([key]) => key.includes(`:${purpose}:`))
    const found = entries[entries.length - 1]
    if (found !== undefined) return found[1]
    await sleep(300)
  }
  throw new Error(`[real-e2e] OTP ${purpose} code not found: ${JSON.stringify(last)}`)
}

function capCacheCount(deviceId: string): number {
  return runServerScript<{ count: number }>(CAP_CACHE_SCRIPT, { E2E_DEVICE_ID: deviceId }).count
}

function bumpAuthzVersion(since: string): { ok: boolean; userId?: string; version?: number } {
  return runServerScript(BUMP_AUTHZ_SCRIPT, { E2E_SINCE: since })
}

async function readCurrentRoute(): Promise<string> {
  const route = (await miniProgram!.evaluate(() => {
    const pages = getCurrentPages()
    return pages.length > 0 ? (pages[pages.length - 1]?.route ?? '') : ''
  })) as string
  return route.replace(/^\/+|\/+$/g, '')
}

async function waitForRoute(expected: string, timeout = 25_000): Promise<string> {
  const deadline = Date.now() + timeout
  let last = ''
  while (Date.now() < deadline) {
    last = await readCurrentRoute()
    if (last === expected) return last
    await sleep(250)
  }
  throw new Error(`[real-e2e] route timeout: expected ${expected}, got ${last}`)
}

async function waitForPageData(
  predicate: (data: Record<string, unknown>) => boolean,
  description: string,
  timeout = 25_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeout
  let last: Record<string, unknown> = {}
  while (Date.now() < deadline) {
    try {
      const page = await miniProgram!.currentPage()
      last = ((await page.data()) ?? {}) as Record<string, unknown>
      if (predicate(last)) return last
    } catch {
      // 页面切换瞬态：继续轮询
    }
    await sleep(250)
  }
  throw new Error(
    `[real-e2e] page data timeout (${description}): ${JSON.stringify(last).slice(0, 1200)}`,
  )
}

async function callPageMethod(method: string, ...args: unknown[]): Promise<void> {
  await miniProgram!.evaluate(
    (methodName: string, methodArgs: unknown[]) => {
      const pages = getCurrentPages()
      const current = pages[pages.length - 1] as unknown as Record<string, unknown>
      const fn = current?.[methodName]
      if (typeof fn !== 'function') {
        throw new TypeError(`page method missing: ${methodName}`)
      }
      fn.apply(current, methodArgs)
      return true
    },
    method,
    args,
  )
}

async function storageValue(key: string): Promise<string> {
  const value = await miniProgram!.callWxMethod('getStorageSync', key)
  return typeof value === 'string' ? value : ''
}

async function clearAuthStorage(): Promise<void> {
  await miniProgram!.callWxMethod('clearStorageSync')
}

async function requestFromMiniProgram(
  url: string,
  deviceId: string,
): Promise<{ statusCode: number; data: unknown }> {
  return (await miniProgram!.evaluate(
    (targetUrl: string, did: string) =>
      new Promise((resolve) => {
        wx.request({
          url: targetUrl,
          method: 'GET',
          header: {
            'x-client-type': 'miniapp',
            'x-device-id': did,
            'X-Fingerprint': did,
          },
          success: (res) =>
            resolve({
              statusCode: res.statusCode,
              data: typeof res.data === 'string' ? JSON.parse(res.data) : res.data,
            }),
          fail: (err) => resolve({ statusCode: 0, data: err }),
        })
      }),
    url,
    deviceId,
  )) as { statusCode: number; data: unknown }
}

async function ensureLoginPageReady(): Promise<{ data: Record<string, unknown> }> {
  const data = await waitForPageData(
    (current) => current.capabilitiesState === 'ready' && current.showPasswordMode === true,
    'login capabilities ready',
    30_000,
  )
  return { data }
}

async function submitOtpLogin(): Promise<void> {
  await callPageMethod('selectChannel', 'email')
  await callPageMethod('toggleAgreement')
  await callPageMethod('handleIdentifierInput', { detail: { value: EMAIL } })
  await callPageMethod('handleSendCode')

  const afterSend = await waitForPageData(
    (data) => data.otpMessage !== '' || data.otpError !== '',
    'otp send result',
  )
  if (afterSend.otpError !== '') {
    throw new Error(`[real-e2e] otp send error: ${String(afterSend.otpError)}`)
  }
  const code = await waitForOtpCode(EMAIL, 'login')
  await callPageMethod('handleCodeInput', { detail: { value: code } })
  await callPageMethod('handleOtpLogin')
  await waitForRoute('pages/home/index')
}

async function openPasswordPage(): Promise<Record<string, unknown>> {
  await miniProgram!.navigateTo('/pages/password/index')
  await waitForRoute('pages/password/index')
  return await waitForPageData(
    (data) => data.statusState === 'ready' || data.statusState === 'failed',
    'password status ready',
  )
}

async function submitPasswordLogin(password: string, expectError = false): Promise<void> {
  await waitForPageData((data) => data.showPasswordMode === true, 'password mode available')
  await callPageMethod('switchLoginMode', 'password')
  await callPageMethod('handleIdentifierInput', { detail: { value: EMAIL } })
  await callPageMethod('handlePasswordInput', { detail: { value: password } })
  await callPageMethod('toggleAgreement')
  await callPageMethod('handlePasswordLogin')

  if (expectError) {
    const data = await waitForPageData(
      (current) => current.passwordError !== '',
      'password login error',
      15_000,
    )
    if (data.passwordError === '') {
      throw new Error('[real-e2e] expected password error but none')
    }
    return
  }
  await waitForRoute('pages/home/index')
}

suite('miniapp 真链路（DevTools automator + 本地后端）', () => {
  beforeAll(async () => {
    const { Automator } = await import('@weapp-vite/miniprogram-automator')
    const program = await new Automator().launch({
      cliPath: cliPath!,
      projectPath: PROJECT_PATH,
      timeout: 180_000,
    })
    miniProgram = program
    program.on('console', (entry: unknown) => {
      const text = JSON.stringify(entry)
      consoleEntries.push(text)
      if (text.includes('"type":"error"') || text.includes('"level":"error"')) {
        consoleErrors.push(text)
      }
    })
    try {
      await program.enableLog(3_000, { structured: true })
    } catch (error) {
      console.warn(
        '[real-e2e] enableLog unavailable:',
        error instanceof Error ? error.message : error,
      )
    }
  }, 200_000)

  afterAll(async () => {
    try {
      await miniProgram?.flushConsole()
    } catch {
      // ignore
    }
    await miniProgram?.close()
  })

  it('能力探测 → OTP 登录 → CAP/OPAQUE → 设置/改密 → 持久化/刷新 → QR 入口', async () => {
    await clearAuthStorage()
    await miniProgram!.reLaunch('/pages/login/index')
    const loginReady = await ensureLoginPageReady()
    const deviceIdAtLogin = await storageValue('WALNUT_MINI_DEVICE_ID')
    expect(deviceIdAtLogin.startsWith('d1_')).toBe(true)
    const unifiedWire = await requestFromMiniProgram(
      'http://127.0.0.1:3300/w/v1/auth/capabilities',
      deviceIdAtLogin,
    )
    const unifiedBody = unifiedWire.data as {
      code?: number
      data?: {
        carrier?: { capSolver?: string; opaqueClient?: boolean; qrConfirmUi?: boolean }
        channels?: {
          opaque?: { enabled?: boolean }
          qr?: { enabled?: boolean }
          otp?: { email?: { enabled?: boolean } }
        }
        registration?: { allowed?: boolean }
      }
    }
    console.log('[real-e2e] unified capabilities wire', JSON.stringify(unifiedBody))
    expect(unifiedBody.code).toBe(20000)
    expect(unifiedBody.data?.carrier?.capSolver).toBe('cap-wx')
    expect(unifiedBody.data?.carrier?.opaqueClient).toBe(true)
    expect(unifiedBody.data?.carrier?.qrConfirmUi).toBe(true)
    expect(unifiedBody.data?.channels?.opaque?.enabled).toBe(true)
    expect(unifiedBody.data?.channels?.qr?.enabled).toBe(true)
    expect(unifiedBody.data?.channels?.otp?.email?.enabled).toBe(true)
    expect(unifiedBody.data?.registration?.allowed).toBe(true)
    // 页面基于 /auth/capabilities 的能力计算 showPasswordMode；原样解析通过。
    expect(loginReady.data.showPasswordMode).toBe(true)
    expect(loginReady.data.loginMode).toBe('otp')
    console.log('[real-e2e] capabilities verified; showPasswordMode=true, loginMode=otp')

    // 1) OTP 登录（首个需要 CAP 的请求触发 WXWebAssembly cap_wasm 求解与 X-Cap-Token 重试）
    await submitOtpLogin()
    const deviceId = await storageValue('WALNUT_MINI_DEVICE_ID')
    expect(deviceId.startsWith('d1_')).toBe(true)
    expect(await storageValue(WalnutAdminConstAppTokenKey.ACCESS)).not.toBe('')
    expect(await storageValue(WalnutAdminConstAppTokenKey.REFRESH)).not.toBe('')
    expect(capCacheCount(deviceId)).toBeGreaterThan(0)
    console.log('[real-e2e] otp login ok; cap cache keys > 0; device', deviceId.slice(0, 12))

    // 2) 个人中心显示账号密码入口；二维码入口能力为真
    await miniProgram!.reLaunch('/pages/profile/index')
    await waitForRoute('pages/profile/index')
    const profileData = await waitForPageData(
      (data) => data.passwordEntryVisible === true,
      'profile password entry',
    )
    expect(profileData.passwordEntryVisible).toBe(true)

    // 3) 打开账号密码页：首次无口令 → mode=set，OTP reauth → 设置口令
    const status = await openPasswordPage()
    expect(status.mode).toBe('set')
    await callPageMethod('handleSendOtp')
    const reauthSent = await waitForPageData(
      (data) => data.otpMessage === 'sent' || Boolean(data.errorMessage),
      'reauth otp sent',
    )
    if (reauthSent.otpMessage !== 'sent') {
      throw new Error(`[real-e2e] reauth otp send error: ${String(reauthSent.errorMessage)}`)
    }
    const reauthCode = await waitForOtpCode(EMAIL, 'reauth')
    await callPageMethod('handleCodeInput', { detail: { value: reauthCode } })
    await callPageMethod('handleNewPasswordInput', { detail: { value: PASSWORD_SET } })
    await callPageMethod('handleSubmitSet')
    await waitForRoute('pages/login/index')
    console.log('[real-e2e] password set via OTP reauth ok')

    // 4) 密码登录（OPAQUE + WXWebAssembly opaque_bg.wasm）
    await ensureLoginPageReady()
    await submitPasswordLogin(PASSWORD_SET)
    console.log('[real-e2e] OPAQUE password login ok')

    // 5) 持久化：已登录态重开受保护页 / 打开登录页会回到首页
    await miniProgram!.reLaunch('/pages/home/index')
    await waitForRoute('pages/home/index')
    await miniProgram!.reLaunch('/pages/login/index')
    await waitForRoute('pages/home/index')
    console.log('[real-e2e] session persistence ok')

    // 6) 刷新：bump authzVersion → 受保护请求 40120 → refresh 轮换 AT 并重放
    const accessBefore = await storageValue(WalnutAdminConstAppTokenKey.ACCESS)
    const refreshBefore = await storageValue(WalnutAdminConstAppTokenKey.REFRESH)
    const bumped = bumpAuthzVersion(SUITE_START)
    expect(bumped.ok).toBe(true)
    if (!bumped.ok) throw new Error('no app user found for authz bump')
    const changed = await openPasswordPage()
    expect(changed.statusState).toBe('ready')
    expect(changed.mode).toBe('change')
    const accessAfter = await storageValue(WalnutAdminConstAppTokenKey.ACCESS)
    const refreshAfter = await storageValue(WalnutAdminConstAppTokenKey.REFRESH)
    expect(accessAfter).not.toBe('')
    expect(accessAfter).not.toBe(accessBefore)
    expect(refreshAfter).not.toBe(refreshBefore)
    console.log('[real-e2e] token refresh after 40120 ok')

    // 7) 修改口令：旧口令 reauth → change-password；全端下线回登录页
    await callPageMethod('handleCurrentPasswordInput', { detail: { value: PASSWORD_SET } })
    await callPageMethod('handleNewPasswordInput', { detail: { value: PASSWORD_CHANGED } })
    await callPageMethod('handleSubmitChange')
    await waitForRoute('pages/login/index')
    console.log('[real-e2e] password change ok')

    // 8) 旧口令被拒；新口令重新登录成功
    await ensureLoginPageReady()
    await submitPasswordLogin(PASSWORD_SET, true)
    await miniProgram!.reLaunch('/pages/login/index')
    await ensureLoginPageReady()
    await submitPasswordLogin(PASSWORD_CHANGED)
    const deviceIdAfter = await storageValue('WALNUT_MINI_DEVICE_ID')
    expect(capCacheCount(deviceIdAfter)).toBeGreaterThan(0)
    console.log('[real-e2e] changed password login ok')

    // 9) QR 入口：能力已开启；PageShell 扫码入口按能力显示
    const scanProbe = (await miniProgram!.evaluate(() => {
      const pages = getCurrentPages()
      const current = pages[pages.length - 1] as unknown as {
        selectComponent?: (selector: string) => { data?: Record<string, unknown> } | null
      }
      const shell = current?.selectComponent?.('.page-shell') ?? null
      return shell?.data ? { found: true, keys: Object.keys(shell.data) } : { found: false }
    })) as { found: boolean; keys?: string[] }
    console.log('[real-e2e] page-shell probe', JSON.stringify(scanProbe))

    await miniProgram!.flushConsole().catch(() => undefined)
    console.log('[real-e2e] console entries', consoleEntries.length, 'errors', consoleErrors.length)
    if (consoleEntries.length > 0) {
      console.log('[real-e2e] console sample', consoleEntries.slice(0, 5).join('\n'))
    }
    expect(consoleErrors).toEqual([])
  }, 360_000)
})
