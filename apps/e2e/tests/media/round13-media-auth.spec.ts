import type { Browser, CDPSession, Page } from '@playwright/test'
/**
 * Round13 后续⑤ · 剩余认证流程影像（真实 3001/4173 admin 构建；不伪造）：
 * WebAuthn（CDP 虚拟认证器）/ QR 跨端成功（发起端 + 第二设备确认端）/ OTP 登录 + 忘记密码重置。
 * 运行：$env:E2E_MEDIA_CAPTURE='1'; $env:EMAIL_HOST='127.0.0.1'; $env:EMAIL_PORT='1'
 *   cd apps\e2e; node_modules\.bin\playwright.cmd test --project=media tests/media/round13-media-auth.spec.ts
 * OTP 验证码只从测试库 Redis 读入内存（不打印/不进日志/不截图）；EMAIL_HOST 指向本地不可达端口 → 不发真实邮件。
 * `app.auth.qrcode` 真实 PATCH 开启并在 finally 恢复原值；输出 `verification-artifacts/.../media/raw/web/`。
 * LINK: apps/docs/src/zh-CN/content/flows/auth-login.md
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createLoginableUser, deleteLoginableUser, loginAs } from '../../lib/account-fixtures.ts'
import {
  openDevice,
  resolveDeviceId,
  trackDevice,
  uniqueLocalIp,
} from '../../lib/device-fixtures.ts'
import { findRoleIdByName, findWebauthnMfaRow, readUserMfaSetup, withPg } from '../../lib/pg.ts'
import { WalnutProtocolClient } from '../../lib/protocol/client.ts'
import {
  AuthRoutes,
  Role,
  SystemEndpointRoutes,
  WalnutAdminConstAppResponseCode,
} from '../../lib/protocol/contract.ts'
import { rootClient } from '../../lib/protocol/root-client.ts'
import { withRedis } from '../../lib/redis.ts'
import {
  captureEnvelopes,
  completeMfaReauth,
  describeFailureContext,
  loginViaUI,
  settlePostLoginCap,
  solveCapWidget,
  verifyMfaIfPresent,
} from '../../lib/ui.ts'
import { E2E_ROOT, readCredentials, WEBAUTHN_WEB_ORIGIN } from '../../scripts/env.ts'
import { expect, test } from '../fixtures.ts'
import {
  createJourneyUser,
  loginUntilMfaPage,
  overridePolicyFamily,
  updatePolicyFamily,
} from '../journey/journey-support.ts'

const OUT_DIR = path.resolve(
  E2E_ROOT,
  '../../verification-artifacts/2026-12-22-round13/media/raw/web',
)

interface CaptureEvent {
  step: string
  kind: 'screenshot' | 'envelope' | 'ui-text' | 'note'
  file?: string
  code?: number
  source?: 'real' | 'injected-response'
  text?: string
  note?: string
}

const events: CaptureEvent[] = []
let currentLogFile = path.join(OUT_DIR, 'capture-log-auth.json')
/** 每个用例写自己的 capture-log（失败重启 worker 不互相覆盖） */
function useLog(name: string): void {
  currentLogFile = path.join(OUT_DIR, `capture-log-auth-${name}.json`)
  events.length = 0
  flushLog()
}
function flushLog(): void {
  mkdirSync(OUT_DIR, { recursive: true })
  writeFileSync(
    currentLogFile,
    `${JSON.stringify({ schema: 'round13-media-capture-v2', events }, null, 2)}\n`,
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

/** `root`（凭据文件 admin/root）+ 真实 TOTP：用于 Policy Center 的 ADMIN_CRITICAL step-up 写。 */
async function createRootClient(): Promise<WalnutProtocolClient> {
  const credentials = readCredentials()
  const client = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
  await client.bootstrap()
  trackDevice(client.deviceId)
  await client.login(credentials.userName, credentials.password)
  await client.verifyTotpForDevice(credentials.totpSecret)
  return client
}

async function waitBootSignSettled(page: Page): Promise<void> {
  const input = page.locator('[data-testid="login-username"]').first()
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
      throw new Error('[round13-media-auth] /auth 启动失败：sign 步骤连续 3 次超时')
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

/** 新设备 + 真实 UI 登录（boot 失败自动 reload；登录后登记设备给清理 fixture）。 */
async function loginRootSession(browser: Browser) {
  const session = await openDevice(browser, '/auth')
  await waitBootSignSettled(session.page)
  await loginViaUI(session.page)
  session.deviceId = await resolveDeviceId(session.page)
  trackDevice(session.deviceId)
  return session
}

/**
 * 等某个真实请求的「最终」统一壳：首访 v3 签名可能先被 40129 v3_disabled 拒绝 → 客户端自动回退 v2。
 * 跳过 40129，取随后真正决定结果的 envelope（code / data 均由调用方消费）。
 */
async function waitStableEnvelope(
  page: Page,
  suffix: string,
  method: string,
  timeout = 40_000,
): Promise<{ code?: number; data?: Record<string, unknown> }> {
  const deadline = Date.now() + timeout
  const predicate = (response: {
    url: () => string
    request: () => { method: () => string }
  }): boolean => response.url().endsWith(suffix) && response.request().method() === method
  while (Date.now() < deadline) {
    const response = await page.waitForResponse(predicate, {
      timeout: Math.max(1000, deadline - Date.now()),
    })
    const body = (await response.json()) as { code?: number; data?: Record<string, unknown> }
    if (body.code !== 40129) return body
  }
  throw new Error(`[round13-media-auth] no stable envelope for ${suffix}`)
}

/** 测试库 Redis 里读取刚下发的 OTP 验证码（只进内存参与本次真实 verify；不写日志 / 不截图）。 */
async function waitOtpCode(cacheKey: string, timeout = 15_000): Promise<string> {
  const end = Date.now() + timeout
  let last = ''
  while (Date.now() < end) {
    const value = await withRedis((redis) => redis.get(cacheKey))
    if (value !== null && value !== '') {
      last = value
      try {
        const parsed = JSON.parse(value) as { v?: unknown }
        if (parsed.v !== undefined && parsed.v !== null && String(parsed.v) !== '') {
          return String(parsed.v)
        }
      } catch {
        return value
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  throw new Error(
    `[round13-media-auth] OTP code not found in Redis (${cacheKey.slice(0, 48)}…, last=${last.slice(0, 12)})`,
  )
}

/**
 * UI 登出：页头 hover 下拉 → 退出登录 → 确认。
 * 后续⑤ 实测：登录后头像/昵称异步填充使触发区重排，单次 hover 偶发不展开下拉 → 重试移动到
 * 触发区中心（必要时补发 mouseenter）；仍失败才回退「清本地会话 + reload」（写 capture-log，非 UI 证据）。
 */
async function logoutViaUI(page: Page): Promise<void> {
  const dropdown = page.getByTestId('header-user-dropdown').first()
  await dropdown.waitFor({ state: 'visible', timeout: 20_000 })
  await page.waitForTimeout(800)
  // 下拉项在下拉收合 / 重渲染时会 detached（headless 实测 element is not stable）→ 等可见后原生 click
  // （与 journey 退出确认按钮同手法：验的是「点击 → signout → 回登录页」这条链，不是命中测试）
  const logoutItem = page.getByText('退出登录', { exact: true }).first()
  let opened = false
  for (let attempt = 0; attempt < 6 && !opened; attempt += 1) {
    const box = await dropdown.boundingBox()
    if (box !== null) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 })
    } else {
      await dropdown.hover({ force: true }).catch(() => {})
    }
    await page.waitForTimeout(500)
    opened = await logoutItem.isVisible().catch(() => false)
    if (!opened) {
      await dropdown.dispatchEvent('mouseenter').catch(() => {})
      await page.waitForTimeout(400)
      opened = await logoutItem.isVisible().catch(() => false)
    }
  }
  if (!opened) {
    note(
      'logout-fallback-local-storage',
      '页头 hover 下拉连续重试仍未出现「退出登录」→ 清除本地会话存储并 reload 进入匿名 /auth（非 UI 登出证据，仅本次采集兜底）',
    )
    await page.evaluate(() => {
      window.localStorage.clear()
      window.sessionStorage.clear()
    })
    await page.reload()
    await page.waitForURL((url) => url.pathname === '/auth', { timeout: 30_000 })
    return
  }
  await logoutItem.evaluate((element) => {
    ;(element as HTMLElement).click()
  })
  const signoutResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().endsWith(`/api${AuthRoutes.SIGNOUT}`),
  )
  await page.getByRole('button', { name: '确定', exact: true }).evaluate((element) => {
    ;(element as HTMLElement).click()
  })
  await signoutResponse
  await page.waitForURL((url) => url.pathname === '/auth', { timeout: 30_000 })
}

/** 在校验位点断言并写一条 envelope 事件（code 来自真实响应）。 */
function logEnvelope(step: string, code: number | undefined, note?: string): void {
  events.push({ step, kind: 'envelope', code, source: 'real', ...(note ? { note } : {}) })
  flushLog()
}

// ─── WebAuthn（CDP 虚拟认证器；与 journey/webauthn.spec.ts 同口径）──────────────────

interface VirtualCredential {
  credentialId: string
  rpId: string
  signCount: number
  isResidentCredential: boolean
}

async function addVirtualAuthenticator(
  page: Page,
): Promise<{ cdp: CDPSession; authenticatorId: string }> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  return { cdp, authenticatorId }
}

async function readVirtualCredentials(
  cdp: CDPSession,
  authenticatorId: string,
): Promise<VirtualCredential[]> {
  const { credentials } = (await cdp.send('WebAuthn.getCredentials', { authenticatorId })) as {
    credentials: VirtualCredential[]
  }
  return credentials
}

function toBase64Url(base64: string): string {
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

test.describe('Round13 media auth · 剩余认证流程（真实链路）', { tag: '@media' }, () => {
  test('WebAuthn：虚拟认证器注册 → 同一凭据验证登录（/mfa-required → /mfa-verified → 首页）', async ({
    browser,
  }) => {
    test.setTimeout(360_000)
    useLog('webauthn')
    const root = await rootClient()
    const { user } = await createJourneyUser(root, 'e2e-media-webauthn', { bindTotp: false })
    const session = await openDevice(browser, '/auth', { origin: WEBAUTHN_WEB_ORIGIN })
    const page = session.page
    const captured = captureEnvelopes(page, { origin: WEBAUTHN_WEB_ORIGIN })
    let cdp: CDPSession | null = null

    try {
      const authenticator = await addVirtualAuthenticator(page)
      cdp = authenticator.cdp

      // ── 注册 ceremony：无 MFA 用户登录 → /mfa-required → WebAuthn 首次绑定 ──────────
      await loginUntilMfaPage(page, user, '/mfa-required')
      await expect(page.getByTestId('mfa-required-method-webauthn')).toBeVisible({
        timeout: 20_000,
      })
      await page.waitForTimeout(700)
      await shot(page, 'flows/webauthn/01-mfa-required-method')

      await page.getByTestId('mfa-required-method-webauthn').click()
      await completeMfaReauth(page, user.password)
      const modal = page.getByRole('dialog')
      await expect(modal, 'WebAuthn 绑定弹窗没有打开').toBeVisible({ timeout: 15_000 })
      await page.waitForTimeout(500)
      await shot(page, 'flows/webauthn/02-enroll-dialog')

      const optionsResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.url().endsWith(SystemEndpointRoutes.USER_MFA_WEBAUTHN_REGISTER_OPTIONS),
      )
      const verifyResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.url().endsWith(SystemEndpointRoutes.USER_MFA_WEBAUTHN_REGISTER_VERIFY),
      )
      await modal.locator('input').first().press('Enter')

      const options = (await (await optionsResponse).json()) as {
        code: number
        data: { options: { rp: { id: string } } }
      }
      expect(options.code, 'register/options 失败').toBe(WalnutAdminConstAppResponseCode.SUCCESS)
      expect(options.data.options.rp.id, 'RP ID 必须等于页面 host（localhost）').toBe('localhost')
      const verifyBody = (await (await verifyResponse).json()) as { code: number; data: boolean }
      expect(verifyBody.code, 'register/verify 失败').toBe(WalnutAdminConstAppResponseCode.SUCCESS)
      expect(verifyBody.data, 'register/verify 应返回 true').toBe(true)
      logEnvelope('webauthn-register-options', options.code)
      logEnvelope('webauthn-register-verify', verifyBody.code)
      await page.waitForTimeout(1000)
      await shot(page, 'flows/webauthn/03-enroll-success')

      await page.keyboard.press('Escape')
      await expect(modal, '注册成功弹窗没有关闭').toBeHidden({ timeout: 10_000 })
      await page.getByTestId('mfa-required-verify-btn').click()
      await page.waitForURL((url) => url.pathname !== '/mfa-required', { timeout: 40_000 })
      await page
        .locator('[data-testid="sidebar-menu"], .w-menu')
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      const credential = (
        await readVirtualCredentials(authenticator.cdp, authenticator.authenticatorId)
      )[0]!
      const pgRow = await withPg((pg) => findWebauthnMfaRow(pg, user.userId))
      expect(pgRow, 'sys_user_mfa 没有 webauthn 行').not.toBeNull()
      expect(pgRow!.status, '凭据行 status 应为启用').toBe(true)
      expect(pgRow!.credentialId, '库里的 credentialId 与虚拟认证器不一致').toBe(
        toBase64Url(credential.credentialId),
      )
      await expect
        .poll(() => withPg((pg) => readUserMfaSetup(pg, user.userId)), { timeout: 10_000 })
        .toBe(true)
      note(
        'webauthn-enrolled',
        '虚拟认证器注册成功：register/options + register/verify 20000；DB sys_user_mfa 有启用凭据（credentialId 与 CDP 虚拟认证器一致），mfa_setup=true。',
      )

      // ── 验证登录：登出 → 密码登录落 /mfa-verified → 虚拟认证器 get → authenticate/verify ──
      await logoutViaUI(page)
      const counterBefore = (await withPg((pg) => findWebauthnMfaRow(pg, user.userId)))!.counter
      await loginUntilMfaPage(page, user, '/mfa-verified')
      await page
        .locator('[data-testid="mfa-method-card"]:visible')
        .first()
        .waitFor({ state: 'visible', timeout: 15_000 })
      await page.waitForTimeout(600)
      await shot(page, 'flows/webauthn/04-mfa-verified-webauthn')

      const authenticateOptions = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.url().endsWith(SystemEndpointRoutes.USER_MFA_WEBAUTHN_AUTHENTICATE_OPTIONS),
      )
      const authenticateVerify = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.url().endsWith(SystemEndpointRoutes.USER_MFA_WEBAUTHN_AUTHENTICATE_VERIFY),
      )
      await page.getByTestId('mfa-method-card').first().click()
      const authOptionsBody = (await (await authenticateOptions).json()) as {
        code: number
        data: { options: { allowCredentials?: Array<{ id: string }> } }
      }
      expect(authOptionsBody.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
      expect(
        authOptionsBody.data.options.allowCredentials?.map((item) => item.id),
        'allowCredentials 应只含已注册凭据（base64url）',
      ).toEqual([toBase64Url(credential.credentialId)])
      const authVerifyBody = (await (await authenticateVerify).json()) as {
        code: number
        data: { accessToken?: string }
      }
      expect(authVerifyBody.code, 'authenticate/verify 失败').toBe(
        WalnutAdminConstAppResponseCode.SUCCESS,
      )
      logEnvelope('webauthn-authenticate-options', authOptionsBody.code)
      logEnvelope('webauthn-authenticate-verify', authVerifyBody.code)
      await page.waitForURL((url) => url.pathname !== '/mfa-verified' && url.pathname !== '/auth', {
        timeout: 30_000,
      })
      await page
        .locator('[data-testid="sidebar-menu"], .w-menu')
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      await page.waitForTimeout(1000)
      await shot(page, 'flows/webauthn/05-home-after-webauthn-login')

      const after = await withPg((pg) => findWebauthnMfaRow(pg, user.userId))
      expect(after!.counter, 'authenticate/verify 后 counter 应递增').toBeGreaterThan(counterBefore)
      expect(after!.lastUsedAt, 'authenticate/verify 后 last_used_at 应落库').not.toBeNull()
      const credsAfter = await readVirtualCredentials(
        authenticator.cdp,
        authenticator.authenticatorId,
      )
      expect(Number(credsAfter[0]!.signCount), '虚拟认证器的签名计数器没有递增').toBeGreaterThan(
        Number(credential.signCount),
      )
      note(
        'webauthn-login',
        '同一虚拟凭据验证登录成功：authenticate/options 的 allowCredentials 只含已注册凭据 → authenticate/verify 20000 → 首页；DB counter 递增 / last_used_at 落库 / 认证器 signCount 递增。',
      )
    } catch (error) {
      const context = await describeFailureContext(page, captured.entries).catch(
        () => '（失败现场不可读）',
      )
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\n[e2e/media-auth] WebAuthn 现场：\n${context}`,
      )
    } finally {
      captured.stop()
      await cdp?.detach().catch(() => {})
      await session.context.close()
      await deleteLoginableUser(user)
    }
  })

  test('QR 跨端成功登录：发起端拿真票 → 第二设备上下文的已登录确认端点确认 → 发起端 exchange 到首页', async ({
    browser,
  }) => {
    test.setTimeout(300_000)
    useLog('qr-success')
    const root = await createRootClient()
    const override = await overridePolicyFamily(
      root,
      'app.auth.qrcode',
      1,
      'round13 media auth: enable QR login for success-path capture',
    )
    const initiator = await openDevice(browser, '/auth')
    const ip = initiator.page
    const confirmer = await loginRootSession(browser)
    const cp = confirmer.page
    try {
      await waitBootSignSettled(ip)
      const tab = ip.locator('.w-tabs-tab[data-name="QR"]')
      await expect(tab, '启用 app.auth.qrcode=1 后登录页应出现扫码登录 tab').toBeVisible({
        timeout: 20_000,
      })
      const ticketPromise = waitStableEnvelope(ip, '/auth/qr/ticket', 'POST')
      await tab.click()
      const ticketEnvelope = await ticketPromise
      expect(ticketEnvelope.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
      const ticket = String(ticketEnvelope.data?.ticket ?? '')
      expect(ticket.length, '真实 qr/ticket 应返回一次性票（不入日志）').toBeGreaterThan(10)
      logEnvelope(
        'qr-ticket-created',
        ticketEnvelope.code,
        '真实一次性 ticket 已取得（未落日志/未截图原文）',
      )
      await ip
        .getByText('请使用 Walnut App 扫描二维码')
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      await ip.waitForTimeout(700)
      await shot(ip, 'flows/qr-login/02-initiator-qr-pending')

      // 确认端：第二设备上下文（已登录 root 的 Web 会话）打开 /qr/confirm#t=<真实票>
      await cp.goto(`/qr/confirm#t=${encodeURIComponent(ticket)}`)
      await cp.getByTestId('qr-confirm-realm').waitFor({ state: 'visible', timeout: 30_000 })
      const approve = cp.getByRole('button', { name: '确认登录', exact: true })
      await approve.waitFor({ state: 'visible', timeout: 20_000 })
      await cp.waitForTimeout(600)
      await shot(cp, 'flows/qr-login/03-confirm-page')

      await approve.click()
      await cp
        .getByText('已确认登录，请回到发起端继续')
        .first()
        .waitFor({ state: 'visible', timeout: 20_000 })
      await cp.waitForTimeout(500)
      await shot(cp, 'flows/qr-login/04-confirm-approved')
      note(
        'qr-confirm-approved',
        '确认端为第二设备上下文的已登录 root Web 会话；/qr/confirm#t=<真实票> 的真实 scan → 点「确认登录」→ 真实 confirm 20000 → 页内「已确认登录，请回到发起端继续」。票原文未入日志/截图。',
      )

      // 发起端：真实 status 轮询到 APPROVED → 页面显示「已确认：<account>」+「进入管理后台」
      // （控制器不自动登录：exchange 必须由用户显式点击，40109 也不自动重试）
      await ip
        .getByRole('button', { name: '进入管理后台', exact: true })
        .waitFor({ state: 'visible', timeout: 40_000 })
      await expect(ip.getByText(/已确认：/).first()).toBeVisible({ timeout: 10_000 })
      await ip.waitForTimeout(600)
      await shot(ip, 'flows/qr-login/05-initiator-approved')
      await ip.getByRole('button', { name: '进入管理后台', exact: true }).click()
      await ip.waitForURL(
        (url) =>
          url.pathname === '/mfa-verified' ||
          (url.pathname !== '/auth' && url.pathname !== '/qr/confirm'),
        { timeout: 45_000 },
      )
      // 新设备 QR exchange 拿到会话后仍要求 MFA：受保护请求真实 40115 → /mfa-verified
      if (new URL(ip.url()).pathname === '/mfa-verified') {
        await ip
          .locator('[data-testid="mfa-method-card"]:visible')
          .first()
          .waitFor({ state: 'visible', timeout: 15_000 })
        await ip.waitForTimeout(700)
        await shot(ip, 'flows/qr-login/06-initiator-mfa-verified')
        await verifyMfaIfPresent(ip, readCredentials().totpSecret)
        note('qr-mfa', 'QR exchange 后新设备真实触发 MFA 落点 /mfa-verified → 真实 TOTP → 首页')
      }
      await ip.waitForURL(
        (url) =>
          url.pathname !== '/mfa-verified' &&
          url.pathname !== '/auth' &&
          url.pathname !== '/qr/confirm',
        { timeout: 45_000 },
      )
      await ip
        .locator('[data-testid="sidebar-menu"], .w-menu')
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      await ip.waitForTimeout(1200)
      await shot(ip, 'flows/qr-login/07-initiator-home')
      note(
        'qr-success',
        '发起端真实 POST /auth/qr/ticket → 第二设备上下文 /qr/confirm 真实 scan+confirm → 发起端真实 /auth/qr/status 轮询到 APPROVED（显示「已确认：<account>」）→ 显式点「进入管理后台」→ /auth/qr/exchange 20000 → 新设备真实 MFA（40115 → /mfa-verified → TOTP）→ 首页（sidebar-menu 可见）；全链路无注入。',
      )
    } finally {
      await initiator.context.close()
      await confirmer.context.close()
      try {
        await override.restore()
      } catch (error: unknown) {
        note(
          'qr-restore-failed',
          error instanceof Error ? error.message.slice(0, 300) : String(error),
        )
        // 确认端 Web 登录可能因同端替换策略使根协议客户端旧会话失效 → 用新 root 会话恢复开关。
        try {
          const freshRoot = await createRootClient()
          await updatePolicyFamily(
            freshRoot,
            'app.auth.qrcode',
            override.before.value,
            override.after.version,
            'round13 media auth: restore app.auth.qrcode (fresh root session)',
          )
          note('qr-restore-via-fresh-root', '已用新 root 会话恢复 app.auth.qrcode 原值')
        } catch (restoreError) {
          note(
            'qr-restore-fallback-failed',
            restoreError instanceof Error
              ? restoreError.message.slice(0, 300)
              : String(restoreError),
          )
        }
      }
    }
  })

  test('邮箱 OTP 登录：新 admin 用户绑定邮箱 → 邮箱 OTP 登录（真实 TOTP 到首页）', async ({
    browser,
  }) => {
    test.setTimeout(300_000)
    useLog('otp-login')
    const root = await rootClient()
    const roleId = await withPg((pg) => findRoleIdByName(pg, Role.ADMIN))
    const user = await createLoginableUser(root, { userNamePrefix: 'e2e-media-otp', roleId })
    const email = `e2e-otp-${Date.now()}@example.test`
    const session = await openDevice(browser, '/auth')
    const page = session.page
    let userClient: WalnutProtocolClient | null = null
    try {
      // ── 1) 测试账号准备：真实协议登录 → 绑 TOTP → 真实身份绑定 API 绑定邮箱登录 identity ──
      userClient = await loginAs(user)
      const totpSecret = await userClient.bindTotp()
      const identityCheckAt = Date.now()
      const checkCode = await userClient.root<boolean>(
        'POST',
        `${SystemEndpointRoutes.USER_IDENTITY_CHECK}/emailAddress/login`,
        { identifier: email },
      )
      expect(checkCode).toBe(true)
      const bindCode = await waitOtpCode(
        `WALNUT_CACHE_AUTH:VERIFY_CODE:${user.userId}:identity:login:${email}`,
      )
      const bound = await userClient.root<boolean>(
        'POST',
        `${SystemEndpointRoutes.USER_IDENTITY_BIND}/emailAddress/login`,
        { identifier: email, verifyCode: bindCode },
      )
      expect(bound).toBe(true)
      note(
        'identity-bound',
        `新测试用户 ${user.userName} 已绑定邮箱登录 identity（真实 check + bind API；验证码从测试库 Redis 读入内存，不入日志）；TOTP 已绑定。`,
      )

      // ── 2) 邮箱 OTP 登录：真实发码 → 库内读码 → 输码 → MFA → 首页 ────────────────────
      await waitBootSignSettled(page)
      await page.locator('.w-tabs-tab[data-name="email"]').click()
      // tab 切换带过渡动画：先等邮箱输入框（placeholder）真正可见，再取当前可见 pane —— 否则
      // `input[type=text]` 的 .first() 可能仍是旧 pane 的用户名输入框 → fill 落到隐藏表单。
      const emailInput = page.getByPlaceholder('请输入邮箱地址').first()
      await emailInput.waitFor({ state: 'visible', timeout: 20_000 })
      await page.waitForTimeout(700)
      const pane = page.locator('.w-tab-pane:visible, .n-tab-pane:visible').first()
      await emailInput.fill(email)
      await emailInput.press('Tab')
      await emailInput.evaluate((el) => (el as HTMLElement).blur())
      await page.waitForTimeout(400)
      const agree = pane.locator('label.w-radio').first()
      if (!(await agree.evaluate((el) => el.classList.contains('w-radio--checked')))) {
        await agree.click()
        await page.waitForTimeout(300)
      }
      // 同一邮箱 60s 冷却（OtpAbuseService 按 type+identifier 计，不分 purpose）：身份绑定 check 刚发过码
      const waitBeforeOtp = identityCheckAt + 62_000 - Date.now()
      if (waitBeforeOtp > 0) await page.waitForTimeout(waitBeforeOtp)
      const sendEnvelope = waitStableEnvelope(page, '/auth/otp/send', 'POST')
      await pane
        .getByRole('button', { name: /获取验证码|发送验证码|重新获取/ })
        .first()
        .click()
      const sendBody = await sendEnvelope
      expect(sendBody.code, 'OTP send 失败').toBe(WalnutAdminConstAppResponseCode.SUCCESS)
      logEnvelope(
        'otp-send',
        sendBody.code,
        '真实 POST /auth/otp/send（email 通道；EMAIL_HOST 指向本地不可达端口，不发真实邮件）',
      )
      const loginCode = await waitOtpCode(`WALNUT_CACHE_AUTH:VERIFY_CODE:visitor:login:${email}`)
      await page.waitForTimeout(700)
      await shot(page, 'flows/otp-login/01-email-code-sent')

      const verifyEnvelope = waitStableEnvelope(page, '/auth/otp/verify', 'POST')
      const otpInputs = pane.locator('.w-input-otp input, .n-input-otp input')
      // 逐格 fill（不依赖焦点 / 键盘事件；Naive InputOTP 每格一个 input）。
      // 实测：填满最后一格后表单自动提交（无需再点「登录 / 注册」按钮）→ 等 verify envelope 即可。
      const boxCount = await otpInputs.count()
      for (let i = 0; i < boxCount; i += 1) {
        await otpInputs.nth(i).fill(loginCode[i] ?? '')
      }
      const verifyBody = await verifyEnvelope
      await settlePostLoginCap(page)
      expect(verifyBody.code, 'OTP verify 失败').toBe(WalnutAdminConstAppResponseCode.SUCCESS)
      logEnvelope('otp-verify', verifyBody.code, '真实 POST /auth/otp/verify → 20000')
      await page.waitForURL((url) => url.pathname === '/mfa-verified', { timeout: 40_000 })
      await page
        .locator('[data-testid="mfa-method-card"]:visible')
        .first()
        .waitFor({ state: 'visible', timeout: 15_000 })
      await page.waitForTimeout(700)
      await shot(page, 'flows/otp-login/02-mfa-verified')
      await verifyMfaIfPresent(page, totpSecret)
      await page.waitForURL((url) => url.pathname !== '/mfa-verified' && url.pathname !== '/auth', {
        timeout: 40_000,
      })
      await page
        .locator('[data-testid="sidebar-menu"], .w-menu')
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      await page.waitForTimeout(1000)
      await shot(page, 'flows/otp-login/03-home-after-otp-login')
      note(
        'otp-login-success',
        `邮箱 OTP 登录成功：真实发码 → 测试库 Redis 读真实验证码（未落日志/截图）→ verify 20000 → /mfa-verified（真实 TOTP）→ 首页。账号=${user.userName}，邮箱为 example.test 保留域。`,
      )
    } finally {
      await session.context.close()
      await deleteLoginableUser(user)
    }
  })

  test('忘记密码完整重置：匿名入口 → 邮箱 OTP → OPAQUE 新口令 → 新口令登录到首页', async ({
    browser,
  }) => {
    test.setTimeout(420_000)
    useLog('forgot-password')
    const root = await rootClient()
    const roleId = await withPg((pg) => findRoleIdByName(pg, Role.ADMIN))
    const user = await createLoginableUser(root, {
      userNamePrefix: 'e2e-media-forgot',
      roleId,
    })
    const email = `e2e-forgot-${Date.now()}@example.test`
    const newPassword = 'N3w-Media-Reset!2026aA'
    // 独立匿名上下文：后续⑤ 在「OTP 登录后 hover 页头登出」处受阻（已改为不依赖浏览器先登录再登出）。
    // 忘记密码本来就是匿名入口；邮箱绑定 / TOTP 在协议层用真实 API 准备。
    const session = await openDevice(browser, '/auth')
    const page = session.page
    try {
      // ── 1) 测试账号（协议层，真实 API）：绑 TOTP + 绑定邮箱登录 identity ──────────────
      const userClient = await loginAs(user)
      const totpSecret = await userClient.bindTotp()
      const identityCheckAt = Date.now()
      const checkCode = await userClient.root<boolean>(
        'POST',
        `${SystemEndpointRoutes.USER_IDENTITY_CHECK}/emailAddress/login`,
        { identifier: email },
      )
      expect(checkCode).toBe(true)
      const bindCode = await waitOtpCode(
        `WALNUT_CACHE_AUTH:VERIFY_CODE:${user.userId}:identity:login:${email}`,
      )
      const bound = await userClient.root<boolean>(
        'POST',
        `${SystemEndpointRoutes.USER_IDENTITY_BIND}/emailAddress/login`,
        { identifier: email, verifyCode: bindCode },
      )
      expect(bound).toBe(true)
      note(
        'identity-bound',
        `新测试用户 ${user.userName} 已绑定邮箱登录 identity（真实 check + bind API；验证码从测试库 Redis 读入内存，不入日志）；TOTP 已绑定。`,
      )

      // ── 2) 匿名入口：/auth → OPAQUE tab → 忘记密码？→ 弹窗 ─────────────────────────────
      await waitBootSignSettled(page)
      const opaqueTab = page.locator('.w-tabs-tab[data-name="opaque"]')
      await expect(opaqueTab, '/auth 应出现 OPAQUE 账号登录 tab').toBeVisible({ timeout: 20_000 })
      await opaqueTab.click()
      await page.waitForTimeout(600)
      await page
        .locator('button')
        .filter({ hasText: /忘记密码/ })
        .first()
        .click()
      await page.getByTestId('forget-identifier').waitFor({ state: 'visible', timeout: 15_000 })
      await page.waitForTimeout(600)
      await shot(page, 'flows/forgot-password/01-entry-dialog')
      note(
        'forgot-entry',
        '匿名 /auth → 「忘记密码？」→ AuthForgetPassword 弹窗（邮箱 OTP + OPAQUE 重置入口；未登录）。',
      )

      // ── 3) 填邮箱 → 等 OTP 冷却 → 真实发码（验证码只从 Redis 读，不入日志/截图）──────────
      // Naive NInput 的 data-testid 落在组件根节点，真实 <input> 在其内部 → 先定位内部 input 再 fill
      await page.getByTestId('forget-identifier').locator('input').first().fill(email)
      // OtpAbuseService 冷却按 type+identifier 计（不分 purpose）：身份绑定 check 刚发过码 → 等满 62s
      const waitBeforeForget = identityCheckAt + 62_000 - Date.now()
      if (waitBeforeForget > 0) {
        note(
          'otp-cooldown-wait',
          `等待 OTP 60s 冷却（同邮箱 identity check 与 password-reset 共用冷却桶）：${Math.ceil(waitBeforeForget / 1000)}s（未绕过限流）。`,
        )
        await page.waitForTimeout(waitBeforeForget)
      }
      const forgetSendEnvelope = waitStableEnvelope(
        page,
        '/auth/opaque/user/password/forget/send',
        'POST',
      )
      await page.getByTestId('forget-send-code').click()
      const forgetSendBody = await forgetSendEnvelope
      expect(forgetSendBody.code, '忘记密码 send 失败').toBe(
        WalnutAdminConstAppResponseCode.SUCCESS,
      )
      logEnvelope(
        'forgot-send',
        forgetSendBody.code,
        '真实 POST /auth/opaque/user/password/forget/send → 20000（EMAIL_HOST 指向本地不可达端口，不发真实邮件）',
      )
      const resetCode = await waitOtpCode(
        `WALNUT_CACHE_AUTH:VERIFY_CODE:${user.userId}:password-reset:${email}`,
      )
      await page.waitForTimeout(600)
      await shot(page, 'flows/forgot-password/02-code-sent')

      // ── 4) 新口令两框（验证码框留空 → 截图不含码/口令明文）→ 填真实码 → OPAQUE 重置 ────
      await page.getByTestId('forget-new-password').locator('input').first().fill(newPassword)
      await page
        .getByTestId('forget-new-password-confirm')
        .locator('input')
        .first()
        .fill(newPassword)
      await page.waitForTimeout(400)
      await shot(page, 'flows/forgot-password/03-new-password-filled')
      await page.getByTestId('forget-verify-code').locator('input').first().fill(resetCode)
      const startEnvelope = waitStableEnvelope(
        page,
        '/auth/opaque/user/password/forget/start',
        'POST',
      )
      const finishEnvelope = waitStableEnvelope(
        page,
        '/auth/opaque/user/password/forget/finish',
        'POST',
      )
      finishEnvelope.catch(() => {})
      await page.getByTestId('forget-submit').click()
      const startBody = await startEnvelope
      expect(startBody.code, '忘记密码 start（OTP 验码 + OPAQUE registration start）失败').toBe(
        WalnutAdminConstAppResponseCode.SUCCESS,
      )
      logEnvelope(
        'forgot-start',
        startBody.code,
        '真实 password/forget/start（OTP 验码 + OPAQUE 注册首腿）→ 20000',
      )
      const resetBody = await finishEnvelope
      expect(resetBody.code, '忘记密码 finish 失败').toBe(WalnutAdminConstAppResponseCode.SUCCESS)
      logEnvelope(
        'forgot-finish',
        resetBody.code,
        '真实 password/forget/finish → 新 OPAQUE 凭据落库 20000',
      )
      await expect(page.getByTestId('forget-identifier')).toBeHidden({ timeout: 20_000 })
      await page.waitForTimeout(500)
      await shot(page, 'flows/forgot-password/04-reset-success')
      note(
        'forgot-reset-success',
        '忘记密码重置成功：匿名邮箱 OTP（purpose=password-reset，Redis 读码）→ OPAQUE forget/start+finish 20000 → 弹窗关闭回登录页。',
      )

      // ── 5) 新口令登录：填账号 + 新口令 → 提交 → CAP（如有）→ /mfa-verified → TOTP → 首页 ──
      await page.goto('/auth')
      await waitBootSignSettled(page)
      await expect(page.getByTestId('login-username').first(), '登录表单未出现').toBeVisible({
        timeout: 20_000,
      })
      await page.getByTestId('login-username').first().fill(user.userName)
      await page.getByTestId('login-password').first().fill(newPassword)
      await page.waitForTimeout(400)
      await shot(page, 'flows/forgot-password/05-login-new-password')
      await page.getByTestId('login-password').first().press('Enter')
      await settlePostLoginCap(page)
      await page.waitForURL((url) => url.pathname === '/mfa-verified', { timeout: 40_000 })
      await page
        .locator('[data-testid="mfa-method-card"]:visible')
        .first()
        .waitFor({ state: 'visible', timeout: 15_000 })
      await page.waitForTimeout(700)
      await shot(page, 'flows/forgot-password/06-mfa-verified-after-reset')
      await verifyMfaIfPresent(page, totpSecret)
      await page.waitForURL((url) => url.pathname !== '/mfa-verified' && url.pathname !== '/auth', {
        timeout: 40_000,
      })
      await page
        .locator('[data-testid="sidebar-menu"], .w-menu')
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      await page.waitForTimeout(1000)
      await shot(page, 'flows/forgot-password/07-home-after-new-password')
      note(
        'forgot-new-password-login',
        `新口令登录成功（旧 OPAQUE 凭据已被 forget/finish 覆盖）：${user.userName} + 新口令 → 真实 CAP（如有）→ /mfa-verified → 真实 TOTP → 首页 sidebar。测试账号 finally 删除；未单独断言旧口令失败。`,
      )
    } finally {
      await session.context.close()
      await deleteLoginableUser(user)
    }
  })
})

test.afterAll(() => {
  flushLog()
})
