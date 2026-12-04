import type { ElectronApplication, Page } from '@playwright/test'
import { Buffer } from 'node:buffer'
import { createHmac } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

/**
 * 桌面壳 P2 冒烟：真 Electron 窗口 + 真 loopback 服务 + **本机真实 NestJS 后端**。
 *
 * 后端由 playwright.config.ts 的 webServer 起在 3300 / 5199（不碰 dev 的 3000 / 5173），
 * 这条链路覆盖：静态承载 → /api 反代（OPAQUE 登录、鉴权请求）→ /socket 反代（socket.io
 * 轮询 + WebSocket upgrade）→ 登录态与 MFA。
 *
 * 托盘 / deep link 聚焦这类系统层交互仍以手动验证留档（win32 托盘没有稳定的可观测面）；
 * deep link 的单实例行为由主进程日志验证，见计划 P2 的落地记录。
 */
const require = createRequire(__filename)
/** electron 包在 Node 里 require 出来的就是可执行文件路径。 */
const electronExecutable = require('electron') as string
/** test/smoke → apps/desktop */
const appRoot = resolve(__dirname, '..', '..')
const adminIndex = resolve(appRoot, '..', 'admin', 'dist', 'index.html')

const API_ORIGIN = 'http://127.0.0.1:3300/w/v1'
const SOCKET_ORIGIN = 'http://127.0.0.1:5199/walnut-path'
const SUCCESS_CODE = 20000
const SEMVER = /^\d+\.\d+\.\d+(?:[-+].+)?$/

/** MFA 绑定只在首次运行发生；secret 落本地（gitignored，不能放 test-results —— 每次跑会被清掉）供后续「已验证设备」的登录步使用。 */
const TOTP_STATE_FILE = join(appRoot, '.smoke', 'totp-secret.txt')

interface ApiRecord {
  url: string
  status: number
  code?: number
  body?: string
}

let app: ElectronApplication
let page: Page
const apiRecords: ApiRecord[] = []

function recordApi(response: import('@playwright/test').Response): void {
  const url = response.url()
  if (!url.includes('/api/') && !url.includes('/socket/')) return
  void response
    .text()
    .then((body) => {
      let code: number | undefined
      try {
        code = (JSON.parse(body) as { code?: number }).code
      } catch {
        // 静态 / socket.io 的明文响应没有业务信封
      }
      apiRecords.push({ url, status: response.status(), code, body: body.slice(0, 300) })
    })
    .catch(() => {})
}

async function waitForApi(predicate: (record: ApiRecord) => boolean, timeoutMs = 30_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const found = apiRecords.find(predicate)
    if (found) return found
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  throw new Error(
    `等待 API 记录超时。已记录：\n${apiRecords.map((r) => `${r.status} ${r.code ?? '-'} ${r.url}`).join('\n')}`,
  )
}

/** 启动 CAP 若出现：点一下由 cap.js 自行求解。 */
async function solveCapIfPresent(timeoutMs = 90_000): Promise<boolean> {
  const cap = page.locator('cap-widget').first()
  try {
    await cap.waitFor({ state: 'visible', timeout: 8_000 })
  } catch {
    return false
  }
  await cap.click({ timeout: 30_000 })
  await cap.waitFor({ state: 'hidden', timeout: timeoutMs })
  return true
}

function readStoredTotpSecret(): string {
  if (process.env.DESKTOP_SMOKE_TOTP_SECRET) return process.env.DESKTOP_SMOKE_TOTP_SECRET
  if (existsSync(TOTP_STATE_FILE)) return readFileSync(TOTP_STATE_FILE, 'utf8').trim()
  throw new Error(
    `本账号的 MFA 已绑定，但找不到 TOTP secret（${TOTP_STATE_FILE}）。\n` +
      `解决：设 DESKTOP_SMOKE_TOTP_SECRET；或解绑该账号的 TOTP（删 sys_user_mfa 对应行）后重跑 —— 首次运行会自动绑定并落盘 secret。`,
  )
}

/** 30s / sha1 / 6 位（与 server 的 TOTP 验证器同一算法）。 */
function totpCode(secret: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const char of secret.replace(/=+$/, '').toUpperCase())
    bits += alphabet.indexOf(char).toString(2).padStart(5, '0')
  const bytes: number[] = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(Number.parseInt(bits.slice(i, i + 8), 2))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30)))
  const digest = createHmac('sha1', Buffer.from(bytes)).update(counter).digest()
  const offset = digest[digest.length - 1]! & 0x0f
  const code =
    (((digest[offset]! & 0x7f) << 24) |
      (digest[offset + 1]! << 16) |
      (digest[offset + 2]! << 8) |
      digest[offset + 3]!) %
    1e6
  return String(code).padStart(6, '0')
}

test.beforeAll(async () => {
  if (!existsSync(adminIndex)) {
    throw new Error(
      `找不到 ${adminIndex} —— 先跑 \`pnpm --filter @walnut/admin build\`，再执行 \`pnpm --filter @walnut/desktop test:smoke\``,
    )
  }

  app = await electron.launch({
    executablePath: electronExecutable,
    args: [appRoot],
    env: {
      ...process.env,
      DESKTOP_BACKEND_ORIGIN: API_ORIGIN,
      DESKTOP_SOCKET_ORIGIN: SOCKET_ORIGIN,
    },
  })
  page = await app.firstWindow()
  page.on('response', recordApi)
  await page.waitForLoadState('domcontentloaded')

  // 每次从干净设备开始：smoke 要覆盖「登录」而不是「已有会话」；口令 / MFA 仍走真实后端。
  await app.evaluate(async ({ session }) => {
    await session.fromPartition('persist:desktop').clearStorageData()
  })
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
})

test.afterAll(async () => {
  await app?.close()
})

test('主窗口加载 loopback 页面，admin 挂载点存在', async () => {
  expect(await page.title()).toContain('Walnut Admin')
  expect(page.url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//)
  await expect(page.locator('#app')).toHaveCount(1)
})

test('desktop.getVersion / getEnvironment 返回合法契约', async () => {
  const version = await page.evaluate(async () => {
    const api = (globalThis as unknown as { desktop?: { getVersion: () => Promise<string> } })
      .desktop
    return api?.getVersion()
  })
  expect(version).toBeTruthy()
  expect(version).toMatch(SEMVER)

  const environment = await page.evaluate(async () => {
    const api = (
      globalThis as unknown as {
        desktop?: {
          getEnvironment: () => Promise<{
            appVersion: string
            electron: string
            chrome: string
            node: string
            platform: string
            arch: string
          }>
        }
      }
    ).desktop
    return api?.getEnvironment()
  })
  expect(environment?.appVersion).toBe(version)
  expect(environment?.electron).toMatch(/^\d+\.\d+\.\d+/)
  expect(environment?.chrome).toMatch(/^\d+\./)
  expect(environment?.node).toMatch(/^\d+\./)
  expect(environment?.platform).toBe(process.platform)
  expect(environment?.arch).toBe(process.arch)
})

test('SPA history fallback：未知无扩展名路径回落到 index.html', async () => {
  const base = new URL(page.url())
  const response = await page.request.get(`${base.origin}/desktop-smoke/route`)
  expect(response.status()).toBe(200)
  expect(await response.text()).toContain('id="app"')
})

test('真实登录链路：OPAQUE 登录 → 鉴权请求 → socket 连接', async () => {
  const userName = process.env.DESKTOP_SMOKE_USER ?? 'admin'
  const password = process.env.DESKTOP_SMOKE_PASSWORD
  if (!password) {
    throw new Error(
      '缺 DESKTOP_SMOKE_PASSWORD —— 先 `pnpm walnut db:seed:pg --admin admin --password <pw>`，再带上同名环境变量跑 test:smoke',
    )
  }

  // 每次都从干净设备开始：smoke 要覆盖「登录」而不是「已有会话」；口令 / MFA 仍走真实后端。
  // （清理在 beforeAll 完成；这里只等登录表单。）

  const userNameInput = page
    .locator('[data-testid="login-username"], input[autocomplete="username"]')
    .first()
  await userNameInput.waitFor({ state: 'visible', timeout: 90_000 })
  await solveCapIfPresent()

  await userNameInput.fill(userName)
  const passwordInput = page
    .locator('[data-testid="login-password"], input[autocomplete="current-password"]')
    .first()
  await passwordInput.fill(password)
  await passwordInput.press('Enter')

  // 登录后可能再弹 CAP；轮询到离开 /auth 或进入 MFA 页
  const loginStarted = Date.now()
  while (Date.now() - loginStarted < 120_000) {
    const pathname = new URL(page.url()).pathname
    if (pathname !== '/auth') break
    await solveCapIfPresent(60_000).catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 500))
  }

  let pathname = new URL(page.url()).pathname
  expect(pathname, '登录后应离开 /auth').not.toBe('/auth')

  // MFA：首次运行走「绑定 TOTP」，之后新设备走「验证 TOTP」。
  if (pathname === '/mfa-required') {
    const verifyButton = page.getByTestId('mfa-required-verify-btn')
    await verifyButton.waitFor({ state: 'visible', timeout: 60_000 })

    if (await verifyButton.isDisabled()) {
      const generateResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.url().endsWith('/system/user/mfa/totp/generate'),
      )
      await page.getByTestId('mfa-required-method-totp').click()
      const generateBody = (await (await generateResponse).json()) as {
        code: number
        data?: { secret?: string }
      }
      expect(generateBody.code).toBe(SUCCESS_CODE)
      const secret = generateBody.data?.secret
      expect(secret).toBeTruthy()
      mkdirSync(join(appRoot, '.smoke'), { recursive: true })
      writeFileSync(TOTP_STATE_FILE, `${secret}\n`, { encoding: 'utf8', mode: 0o600 })

      // 关闭二维码步后进入验证码步
      await page.getByTestId('mfa-required-totp-next-btn').click()
      const codeInput = page.getByTestId('mfa-required-totp-code-input')
      await codeInput.waitFor({ state: 'visible', timeout: 30_000 })
      await codeInput.fill(totpCode(secret!))

      const bindResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.url().endsWith('/system/user/mfa/totp/bind'),
      )
      await page.getByTestId('mfa-required-totp-verify-btn').click()
      expect(((await (await bindResponse).json()) as { code: number }).code).toBe(SUCCESS_CODE)

      // step 3 只有块级「完成」按钮，closable=false
      const modal = page.getByRole('dialog')
      await modal.locator('button').last().click()
      await expect(modal).toBeHidden({ timeout: 10_000 })
    }

    await expect(verifyButton).toBeEnabled({ timeout: 30_000 })
    await page
      .locator('.n-checkbox')
      .first()
      .click()
      .catch(() => {})
    await verifyButton.click()
    await page.waitForURL((url) => url.pathname !== '/mfa-required', { timeout: 60_000 })
    pathname = new URL(page.url()).pathname
  }

  if (pathname === '/mfa-verified') {
    const secret = readStoredTotpSecret()
    // 验证页先展示方法卡，点开后才出现 6 位码输入框
    await page.getByTestId('mfa-method-card').first().click({ timeout: 30_000 })
    const codeInput = page.getByTestId('mfa-code-input')
    await codeInput.waitFor({ state: 'visible', timeout: 60_000 })
    await codeInput.fill(totpCode(secret))
    await codeInput.press('Enter')
    await page.waitForURL((url) => url.pathname !== '/mfa-verified', { timeout: 60_000 })
  }

  await page.locator('[data-testid="sidebar-menu"], .w-menu').first().waitFor({
    state: 'visible',
    timeout: 60_000,
  })
  expect(new URL(page.url()).pathname).not.toMatch(/^\/(auth|mfa-required|mfa-verified)$/)

  // 登录接口 + 鉴权请求都拿到业务成功码（经由 loopback 的 /api 反代）。
  // 注意 `/system/user/me/profile` 在 MFA 完成前会有一条 40114，必须等成功的那条。
  const loginFinish = await waitForApi((r) => r.url.endsWith('/auth/opaque/user/login/finish'))
  expect(loginFinish.code, `login/finish 响应：${loginFinish.body}`).toBe(SUCCESS_CODE)

  const profile = await waitForApi(
    (r) => r.url.endsWith('/system/user/me/profile') && r.code === SUCCESS_CODE,
  )
  expect(profile.code, `me/profile 响应：${profile.body}`).toBe(SUCCESS_CODE)

  // socket.io 的 HTTP 轮询腿（同源 /socket → 后端 /walnut-path）
  await waitForApi((r) => r.url.includes('/socket/?') && r.status === 200, 30_000)

  // WebSocket upgrade 腿：从页面 origin 直接握一次手，期望 engine.io 的 open packet（"0" 开头）
  const packet = await page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(`ws://${location.host}/socket/?EIO=4&transport=websocket`)
        const timer = setTimeout(() => {
          ws.close()
          reject(new Error('WebSocket 握手超时（loopback 的 /socket upgrade 没通）'))
        }, 15_000)
        ws.onmessage = (event) => {
          clearTimeout(timer)
          const data = String(event.data)
          ws.close()
          resolve(data)
        }
        ws.onerror = () => {
          clearTimeout(timer)
          reject(new Error('WebSocket 握手失败（loopback 的 /socket upgrade 没通）'))
        }
      }),
  )
  expect(packet.startsWith('0'), `engine.io open packet：${packet.slice(0, 120)}`).toBe(true)
})
