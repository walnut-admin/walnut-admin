import type { Page } from '@playwright/test'
/**
 * Round13 后续① · Web+Desktop 影像扩覆盖（capture-only，真实 3001/4173 admin 构建）。
 * - injected-response：真实列表请求经 page.route 注入 canonical 错误壳 → 应用自己的
 *   request / error-presentation / toast|not-allowed 链路（不是测试页 / 静态 HTML）。
 * - real：真实 MFA 守卫（清 MFA 已验证缓存 / 无 MFA 用户）与真实 /auth 认证入口。
 * 运行：cd apps\e2e; $env:E2E_MEDIA_CAPTURE='1'; node scripts/run.ts --project=media <本文件>
 * 输出：`verification-artifacts/.../media/raw/web/**` + `capture-log-expansion.json`。
 * LINK: apps/docs/src/zh-CN/content/errors/evidence.md
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createLoginableUser, deleteLoginableUser } from '../../lib/account-fixtures.ts'
import {
  openDevice,
  resolveDeviceId,
  trackDevice,
  uniqueLocalIp,
} from '../../lib/device-fixtures.ts'
import { findRoleIdByName, findUserIdByUserName, withPg } from '../../lib/pg.ts'
import { WalnutProtocolClient } from '../../lib/protocol/client.ts'
import { Role } from '../../lib/protocol/contract.ts'
import { deleteMfaVerifiedCache, withRedis } from '../../lib/redis.ts'
import {
  captureEnvelopes,
  loginViaUI,
  navigateInApp,
  SIDEBAR_MENU_SELECTOR,
  solveCapWidget,
  waitForEnvelope,
} from '../../lib/ui.ts'
import { E2E_ROOT, readCredentials, REPO_ROOT } from '../../scripts/env.ts'
import { expect, test } from '../fixtures.ts'

const OUT_DIR = path.resolve(
  E2E_ROOT,
  '../../verification-artifacts/2026-12-22-round13/media/raw/web',
)
const LOG_FILE = path.join(OUT_DIR, 'capture-log-expansion.json')

interface CaptureEvent {
  step: string
  kind: 'screenshot' | 'envelope' | 'ui-text' | 'note'
  file?: string
  code?: number
  msg?: string
  source?: 'real' | 'injected-response'
  text?: string
  note?: string
}

const events: CaptureEvent[] = []
function flushLog(): void {
  mkdirSync(OUT_DIR, { recursive: true })
  writeFileSync(
    LOG_FILE,
    `${JSON.stringify({ schema: 'round13-media-capture-v1', events }, null, 2)}\n`,
  )
}

async function shot(page: Page, name: string): Promise<void> {
  const file = path.join(OUT_DIR, `${name}.png`)
  mkdirSync(path.dirname(file), { recursive: true })
  await page.screenshot({ path: file, animations: 'disabled' })
  events.push({ step: name, kind: 'screenshot', file: `${name}.png` })
  flushLog()
}

function note(step: string, text: string): void {
  events.push({ step, kind: 'note', note: text })
  flushLog()
}

/** `page.route` 注入的 canonical 错误壳；真实请求/解析/呈现链路不变。 */
interface Injection {
  code: number
  msg: string
}
let injection: Injection | null = null

async function installListInjection(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname.endsWith('/system/user/list'),
    async (route) => {
      if (injection === null) {
        await route.continue()
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: null,
          code: injection.code,
          msg: injection.msg,
          requestId: 'round13-media-expansion',
        }),
      })
    },
  )
}

async function waitBootSignSettled(page: Page): Promise<void> {
  const input = page.locator('[data-testid="login-username"]').first()
  // 启动 sign 步骤偶发 40012 RSA pub key race（见 round13-media-final 的 F6）→ 应用显示「应用启动失败」；
  // 此时重新加载即可恢复，不是产品逻辑失败。最多重试 2 次，仍失败才抛错。
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const failed = page.getByText('应用启动失败').first()
    await Promise.race([
      input.waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {}),
      failed.waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {}),
    ])
    if (await input.isVisible().catch(() => false)) break
    events.push({
      step: 'auth-boot-retry',
      kind: 'note',
      note: `应用启动失败（第 ${attempt + 1} 次）→ 重新加载 /auth（启动 sign 步骤 40012 时序抖动）`,
    })
    flushLog()
    await page.reload()
    await page.waitForTimeout(1500)
    if (attempt === 2) {
      throw new Error('[round13-media-expansion] /auth 启动失败：sign 步骤连续 3 次超时')
    }
  }
  for (let i = 0; i < 14; i += 1) {
    if (
      await page
        .locator('cap-widget')
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      await solveCapWidget(page, { timeoutMs: 60_000 })
      await page.waitForTimeout(1500)
      return
    }
    await page.waitForTimeout(500)
    if (i >= 4) return
  }
}

/**
 * 新设备 + 真实 UI 登录；boot 阶段若遇「应用启动失败」先按真实用户路径 reload（F6 时序抖动）。
 * 与 round13-media-final 的 loginRootSession 同口径，避免一次 40012 抖动让整个用例失败。
 */
async function loginDeviceSettled(browser: Parameters<typeof openDevice>[0]) {
  const session = await openDevice(browser, '/auth')
  await waitBootSignSettled(session.page)
  await loginViaUI(session.page)
  session.deviceId = await resolveDeviceId(session.page)
  trackDevice(session.deviceId)
  return session
}

/** 服务端 zh_CN canonical 文案（注入响应用的 msg 与服务端真实返回同源） */
const RESPONSE_MSG = JSON.parse(
  readFileSync(path.join(REPO_ROOT, 'apps/server/apps/api/src/i18n/zh_CN/response.json'), 'utf8'),
) as Record<string, string>

/**
 * Web 端 matrix 判定为 `toast`（生产可触发、非自愈）的码；40103 已在 round13-media 采过，不重复。
 * 每个码：真实列表请求 → 注入 canonical 错误壳 → 应用 request/error-presentation → 全局 toast。
 */
const TOAST_CODES = [
  40000, 40001, 40002, 40003, 40099, 40104, 40105, 40106, 40107, 40108, 40122, 40128, 40131, 40132,
  40133, 40134, 40135, 40136, 40137, 40300, 40400, 40401, 40609, 40610, 40667, 42901, 50000, 50001,
  50002, 50300, 50301, 50302,
] as const

/** `not-allowed` 受控 type 的码：注入后由应用自己的 onForbidden → 路由页。 */
const NOT_ALLOWED_CODES = [
  { code: 40601, type: 'os' },
  { code: 40602, type: 'browser' },
  { code: 40603, type: 'ip' },
  { code: 40604, type: 'userAgent' },
  { code: 40608, type: 'notAllowed' },
] as const

test.describe('Round13 media expansion · Web+Desktop', { tag: '@media' }, () => {
  test('toast 批量注入：32 个 Web toast 类码走真实请求 → error-presentation → 全局 toast', async ({
    browser,
  }) => {
    test.setTimeout(420_000)
    const session = await loginDeviceSettled(browser)
    const page = session.page
    const failures: string[] = []
    try {
      await installListInjection(page)
      for (const code of TOAST_CODES) {
        const msg = RESPONSE_MSG[String(code)] ?? ''
        injection = { code, msg }
        try {
          await page.goto('/system/user')
          // 全局 toast 是 admin 本地 WMessage 组件（`.w-message`）；文案来自 error-presentation / 服务端 msg
          const toast = page.locator('.w-message').first()
          await toast.waitFor({ state: 'visible', timeout: 15_000 })
          const text = ((await toast.textContent()) ?? '').trim()
          events.push({
            step: `toast-${code}`,
            kind: 'ui-text',
            code,
            msg,
            source: 'injected-response',
            text,
          })
          flushLog()
          await shot(page, `errors/toast-${code}`)
          await page
            .locator(SIDEBAR_MENU_SELECTOR)
            .first()
            .waitFor({ state: 'visible', timeout: 10_000 })
            .catch(() => {})
        } catch (error) {
          failures.push(
            `${code}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
          )
          events.push({
            step: `toast-${code}-FAILED`,
            kind: 'note',
            code,
            source: 'injected-response',
            note: error instanceof Error ? error.message.slice(0, 300) : String(error),
          })
          flushLog()
        }
      }
      note(
        'toast-batch',
        `injected-response：${TOAST_CODES.length - failures.length}/${TOAST_CODES.length} 码在真实 /system/user 列表请求上注入 canonical 错误壳，经真实 request → error-presentation → 全局 toast；
失败：${failures.join(' | ') || '无'}`,
      )
    } finally {
      injection = null
      await session.context.close()
    }
    expect(failures, `toast 注入失败：${failures.join(' ; ')}`).toEqual([])
  })

  test('not-allowed 触发链：真实列表请求注入 40601/40602/40603/40604/40608 → onForbidden → /not-allowed?type=', async ({
    browser,
  }) => {
    test.setTimeout(240_000)
    const session = await loginDeviceSettled(browser)
    const page = session.page
    const failures: string[] = []
    try {
      await installListInjection(page)
      for (const { code, type } of NOT_ALLOWED_CODES) {
        injection = { code, msg: RESPONSE_MSG[String(code)] ?? '' }
        try {
          await page.goto('/system/user')
          await page.waitForURL(
            (url) => url.pathname === '/not-allowed' && url.searchParams.get('type') === type,
            { timeout: 25_000 },
          )
          await expect(page.getByTestId('not-allowed-result')).toBeVisible({ timeout: 15_000 })
          events.push({
            step: `not-allowed-chain-${type}`,
            kind: 'ui-text',
            code,
            source: 'injected-response',
            text: `url=${page.url()}`,
          })
          flushLog()
          await shot(page, `errors/not-allowed-chain-${type}`)
        } catch (error) {
          failures.push(
            `${code}/${type}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
          )
          events.push({
            step: `not-allowed-chain-${type}-FAILED`,
            kind: 'note',
            code,
            source: 'injected-response',
            note: error instanceof Error ? error.message.slice(0, 300) : String(error),
          })
          flushLog()
        }
      }
      note(
        'not-allowed-chain',
        `injected-response：${NOT_ALLOWED_CODES.length - failures.length}/${NOT_ALLOWED_CODES.length} 个 not-allowed type 经真实列表请求 → onForbidden → /not-allowed?type=；
失败：${failures.join(' | ') || '无'}`,
      )
    } finally {
      injection = null
      await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {})
      await session.context.close()
    }
    expect(failures, `not-allowed 触发链失败：${failures.join(' ; ')}`).toEqual([])
  })

  test('40115 MFA 验证失败：清除 MFA 已验证缓存 → 真实 40115 → /mfa-verified', async ({
    browser,
  }) => {
    test.setTimeout(180_000)
    const credentials = readCredentials()
    const session = await loginDeviceSettled(browser)
    const page = session.page
    try {
      const userId = await withPg((pg) => findUserIdByUserName(pg, credentials.userName))
      expect(userId, 'root 用户行不存在').toBeTruthy()
      const deleted = await withRedis((redis) =>
        deleteMfaVerifiedCache(redis, userId as string, session.deviceId),
      )
      note('40115-cache', `清除 MFA 已验证缓存 ${deleted} 个键（不计值）`)
      const captured = captureEnvelopes(page)
      await navigateInApp(page, '/system/user')
      const hit = await waitForEnvelope(captured.entries, (entry) => entry.code === 40115, 40_000)
      captured.stop()
      events.push({
        step: '40115-envelope',
        kind: 'envelope',
        code: hit.code,
        msg: hit.msg,
        source: 'real',
      })
      flushLog()
      await page.waitForURL((url) => url.pathname === '/mfa-verified', { timeout: 30_000 })
      await page
        .locator('.n-card, .n-form, main, body')
        .first()
        .waitFor({ state: 'visible', timeout: 15_000 })
        .catch(() => {})
      await page.waitForTimeout(500)
      await shot(page, 'errors/40115-mfa-verified-route')
      note(
        '40115',
        '真实 MFA 守卫：清 MFA 已验证缓存后，已挂载会话下一次受保护请求 → 40115 → /mfa-verified',
      )
    } finally {
      await session.context.close()
    }
  })

  test('无 MFA 用户真实登录：受保护请求 40114 → /mfa-required 启用双因素认证页', async ({
    browser,
  }) => {
    test.setTimeout(240_000)
    const rootClient = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
    await rootClient.bootstrap()
    trackDevice(rootClient.deviceId)
    const credentials = readCredentials()
    await rootClient.login(credentials.userName, credentials.password)
    await rootClient.verifyTotpForDevice(credentials.totpSecret)
    const roleId = await withPg((pg) => findRoleIdByName(pg, Role.ADMIN))
    const user = await createLoginableUser(rootClient, {
      userNamePrefix: 'e2e-media-40114',
      roleId,
    })
    const session = await openDevice(browser, '/auth')
    const page = session.page
    const captured = captureEnvelopes(page)
    try {
      await waitBootSignSettled(page)
      try {
        await loginViaUI(page, { userName: user.userName, password: user.password })
      } catch (error) {
        // 无 MFA 用户登录成功后应用直接落 /mfa-required（没有带侧栏的首页），loginViaUI 的
        // 「到首页」断言会超时——以真实 URL 为准继续采集；不是产品失败。
        if (!page.url().includes('/mfa-required')) throw error
        note(
          'mfa-required-login-helper',
          'loginViaUI 等待首页超时：无 MFA 用户的真实落点是 /mfa-required；继续按真实 UI 采集',
        )
      }
      // 无 MFA 用户受保护请求的真实 MFA 守卫码：本轮实测为 40114（`/system/user/me/profile`）；
      // 若策略/时序先落 40115 也接受（同样是真实 MFA 守卫），记录实际码，不伪造。
      const hit = await waitForEnvelope(
        captured.entries,
        (entry) => entry.code === 40114 || entry.code === 40115,
        25_000,
      )
      captured.stop()
      events.push({
        step: 'no-mfa-mfa-envelope',
        kind: 'envelope',
        code: hit.code,
        msg: hit.msg,
        source: 'real',
      })
      flushLog()
      await page.waitForURL((url) => url.pathname === '/mfa-required', { timeout: 30_000 })
      await page.waitForTimeout(800)
      await shot(page, 'errors/mfa-required-setup-page')
      note(
        'mfa-required',
        `真实无 MFA 用户登录 → 受保护请求真实 ${hit.code} → 客户端落 /mfa-required（启用双因素认证页）。`,
      )
    } finally {
      captured.stop()
      await deleteLoginableUser(user)
      await session.context.close()
    }
  })

  test('登录认证入口：短信 / 邮箱 / 忘记密码（真实页面，不提交验证码）', async ({ browser }) => {
    test.setTimeout(180_000)
    const session = await openDevice(browser, '/auth')
    const page = session.page
    try {
      await waitBootSignSettled(page)
      // 登录页 Naive tabs 使用自定义前缀（`w-tabs-tab`）且不带 role=tab；按 data-name 定位。
      const tabs = page.locator('.w-tabs-tab')
      await tabs.first().waitFor({ state: 'visible', timeout: 20_000 })

      const smsTab = page.locator('.w-tabs-tab[data-name="SMS"]')
      await expect(smsTab).toBeVisible({ timeout: 10_000 })
      await smsTab.click()
      await page.waitForTimeout(1200)
      await shot(page, 'flows/login/otp-sms-tab')

      const emailTab = page.locator('.w-tabs-tab[data-name="email"]')
      await expect(emailTab).toBeVisible({ timeout: 10_000 })
      await emailTab.click()
      await page.waitForTimeout(1200)
      await shot(page, 'flows/login/otp-email-tab')

      // 扫码登录：本 default 栈能力探测未启用（登录页实际只有 账号/短信/邮箱 3 个 tab）；
      // 不伪造，记录实际 tab 列表，若启用则正常采集。
      const tabTexts = (await tabs.allTextContents()).map((text) => text.trim())
      const qrTab = page.locator('.w-tabs-tab[data-name="QR"]')
      if ((await qrTab.count()) > 0) {
        await qrTab.click()
        await page.waitForTimeout(3000)
        await shot(page, 'flows/login/qr-login-tab')
      } else {
        events.push({
          step: 'qr-tab-absent',
          kind: 'note',
          source: 'real',
          text: `本栈登录页 tabs = ${tabTexts.join(' / ')}（无扫码登录 → QR 能力未启用，未采集）`,
        })
        flushLog()
      }

      await page.locator('.w-tabs-tab[data-name="opaque"]').click()
      await page.waitForTimeout(700)
      const forget = page.locator('button').filter({ hasText: '忘记密码？' }).first()
      await expect(forget).toBeVisible({ timeout: 10_000 })
      await forget.click()
      await expect(page.getByTestId('forget-identifier')).toBeVisible({ timeout: 10_000 })
      await page.waitForTimeout(500)
      await shot(page, 'flows/login/forgot-password-dialog')
      await page.getByTestId('forget-cancel').click()
      note(
        'auth-tabs',
        `真实 /auth 登录页：短信/邮箱 OTP 入口 + 忘记密码弹窗（未提交验证码 / 未发起重置）；tabs = ${tabTexts.join(' / ')}`,
      )
    } finally {
      await session.context.close()
    }
  })
})

test.afterAll(() => {
  flushLog()
})
