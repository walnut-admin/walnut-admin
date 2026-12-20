import type { Page } from '@playwright/test'
/**
 * Web+Desktop 认证流程 / 错误码 UI 真实影像采集（capture-only）。
 * 运行：`node scripts/run.ts --project=media`（default profile；restore 基线 → 起 3001/4173 → 采集 → 关服务）。
 * 输出：本轮 `verification-artifacts/.../media/raw/web/<flow-or-code>/<step>.png` + `capture-log.json`
 * （只记 envelope code / msg / 白名单 meta 与界面文案；不记 headers / token / cookie / 请求体）。
 * 真实性口径与未采集项见同轮 `media-report`；不放实现日期。
 * LINK: apps/docs/src/zh-CN/content/errors/evidence.md
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  createLoginableUser,
  deleteLoginableUser,
  loginAs,
  setUserPasswordViaAdmin,
} from '../../lib/account-fixtures.ts'
import {
  loginDevice,
  openDevice,
  resolveDeviceId,
  trackDevice,
  uniqueLocalIp,
} from '../../lib/device-fixtures.ts'
import {
  backdateDeviceCreatedAt,
  findDeviceRow,
  findRoleIdByName,
  findUserIdByUserName,
  setUserDeviceTrustExpiredAt,
  withPg,
} from '../../lib/pg.ts'
import { WalnutProtocolClient } from '../../lib/protocol/client.ts'
import { Role, SystemRoutes, WalnutAdminConstAppResponseCode } from '../../lib/protocol/contract.ts'
import {
  deleteCapTokenCache,
  deleteDeviceKeys,
  deleteRiskDeviceState,
  lockCacheKey,
  withRedis,
} from '../../lib/redis.ts'
import {
  captureEnvelopes,
  completeSensitiveVerifyWithTotp,
  LOGIN_PASSWORD_SELECTOR,
  LOGIN_USERNAME_SELECTOR,
  loginViaUI,
  navigateInApp,
  SIDEBAR_MENU_SELECTOR,
  solveCapWidget,
  waitForCapWidget,
  waitForEnvelope,
} from '../../lib/ui.ts'
import { CAPJS_COOKIE_NAME, E2E_ROOT, readCredentials } from '../../scripts/env.ts'
import { expect, test } from '../fixtures.ts'

const OUT_DIR = path.resolve(
  E2E_ROOT,
  '../../verification-artifacts/2026-12-22-round13/media/raw/web',
)
const LOG_FILE = path.join(OUT_DIR, 'capture-log.json')

interface CaptureEvent {
  step: string
  kind: 'screenshot' | 'envelope' | 'ui-text' | 'note'
  file?: string
  code?: number
  msg?: string
  meta?: Record<string, unknown>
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

/** 把本机设备置为 banned/locked（DB 真值）并清设备缓存 → 下一次受保护请求由真实 DeviceGuard 拦截 */
async function setDeviceFlags(
  deviceId: string,
  flags: { banned?: boolean; locked?: boolean },
): Promise<void> {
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

async function createTotpUser(root: WalnutProtocolClient, prefix: string) {
  const roleId = await withPg((pg) => findRoleIdByName(pg, Role.ADMIN))
  const user = await createLoginableUser(root, { userNamePrefix: prefix, roleId })
  const client = await loginAs(user)
  const totpSecret = await client.bindTotp()
  return { user, totpSecret }
}

/**
 * 等 `/auth` 的 sign bootstrap 收尾（含启动 CAP）再让 `loginViaUI` 重新 goto ——
 * 新设备 openDevice 返回后 sign/challenge 可能仍在途，立刻 goto 会把请求 abort，20s 后落
 * 「应用启动失败」错误页、登录表单永不出现。启动 CAP 若出现则按真实方式求解。
 */
async function waitBootSignSettled(page: Page): Promise<void> {
  await page.locator(LOGIN_USERNAME_SELECTOR).first().waitFor({ state: 'visible', timeout: 30_000 })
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

test.describe('Round13 media capture · Web+Desktop', { tag: '@media' }, () => {
  test('login + 40103 口令错', async ({ browser }) => {
    const session = await openDevice(browser, '/auth')
    const page = session.page
    try {
      await page
        .locator(LOGIN_USERNAME_SELECTOR)
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      // 新设备 bootstrap 可能先弹 CAP（DEVICE_NEW）：出现就按真实方式解掉，再截登录页
      await page.waitForTimeout(1200)
      if (
        await page
          .locator('cap-widget')
          .first()
          .isVisible()
          .catch(() => false)
      ) {
        await solveCapWidget(page, { timeoutMs: 60_000 })
      }
      await shot(page, 'flows/login/01-login-page')

      const credentials = readCredentials()
      await page.locator(LOGIN_USERNAME_SELECTOR).first().fill(credentials.userName)
      await page.locator(LOGIN_PASSWORD_SELECTOR).first().fill('Wrong-Media-Pass-1')
      const captured = captureEnvelopes(page)
      await page.locator(LOGIN_PASSWORD_SELECTOR).first().press('Enter')
      const bad = await waitForEnvelope(
        captured.entries,
        (entry) => entry.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
        20_000,
      )
      events.push({ step: '40103', kind: 'envelope', code: bad.code, msg: bad.msg })
      flushLog()
      // 等 toast / inline 文案落地
      await page.waitForTimeout(600)
      await shot(page, 'errors/40103-wrong-password')
      captured.stop()

      // 正确口令 → 完整登录（CAP + MFA 由既有 helper 走真实流程）
      await loginViaUI(page)
      session.deviceId = await resolveDeviceId(page)
      trackDevice(session.deviceId)
      await shot(page, 'flows/login/02-home-after-login')
      note('login', '40103 错误口令 → 登录页提示；随后真实 CAP/MFA 登录成功到首页')
    } finally {
      await session.context.close()
    }
  })

  test('40607 设备禁用页 → 退出 → 原因 banner → 重登回设备页（防循环）→ 解禁后恢复', async ({
    browser,
  }) => {
    test.slow()
    const session = await openDevice(browser, '/auth')
    const page = session.page
    let banned = false
    try {
      await waitBootSignSettled(page)
      await loginViaUI(page)
      session.deviceId = await resolveDeviceId(page)
      trackDevice(session.deviceId)
      await page
        .locator(SIDEBAR_MENU_SELECTOR)
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })

      await setDeviceFlags(session.deviceId, { banned: true })
      banned = true
      const captured = captureEnvelopes(page)
      await page.reload()
      await waitForEnvelope(
        captured.entries,
        (entry) => entry.code === WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_BANNED,
        40_000,
      )
      captured.stop()
      await page.waitForURL((url) => url.pathname === '/device-blocked', { timeout: 30_000 })
      await expect(page.getByTestId('device-status-result')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('device-retry')).toHaveCount(0)
      const masked = (await page.getByTestId('device-id-masked').textContent())?.trim() ?? ''
      events.push({ step: 'device-blocked', kind: 'ui-text', text: masked })
      flushLog()
      await shot(page, 'flows/device-banned/01-device-blocked-page')

      // 退出登录 → 登录页一次性原因 banner
      await page.getByTestId('device-logout').click()
      await page.waitForURL((url) => url.pathname === '/auth', { timeout: 30_000 })
      const notice = page.getByTestId('login-notice')
      await expect(notice).toBeVisible({ timeout: 20_000 })
      events.push({
        step: 'device-banned-notice',
        kind: 'ui-text',
        text: (await notice.textContent())?.trim() ?? '',
      })
      flushLog()
      await shot(page, 'flows/device-banned/02-login-notice-banner')

      // 重登：登录接口同样被 DeviceGuard 挡（40607）→ 回设备页（不出现登录循环）
      await page.locator(LOGIN_USERNAME_SELECTOR).first().fill(readCredentials().userName)
      await page.locator(LOGIN_PASSWORD_SELECTOR).first().fill(readCredentials().password)
      await page.locator(LOGIN_PASSWORD_SELECTOR).first().press('Enter')
      await page.waitForURL((url) => url.pathname === '/device-blocked', { timeout: 40_000 })
      await expect(page.getByTestId('device-status-result')).toBeVisible({ timeout: 20_000 })
      await shot(page, 'flows/device-banned/03-relogin-back-to-blocked')

      // 解禁 → 重新登录恢复
      await setDeviceFlags(session.deviceId, { banned: false })
      banned = false
      await page.goto('/auth')
      await waitBootSignSettled(page)
      await loginViaUI(page)
      await page.waitForURL((url) => url.pathname !== '/auth', { timeout: 30_000 })
      await page
        .locator(SIDEBAR_MENU_SELECTOR)
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      await shot(page, 'flows/device-banned/04-unbanned-relogin-home')
      note('device-banned', '解禁后重新登录成功（真实 DeviceGuard 放行）')
    } finally {
      if (banned) await setDeviceFlags(session.deviceId, { banned: false })
      await session.context.close()
    }
  })

  test('40606 设备锁定页 → 重新检测仍锁 → 解锁后恢复首页', async ({ browser }) => {
    test.slow()
    const session = await openDevice(browser, '/auth')
    const page = session.page
    let locked = false
    try {
      await waitBootSignSettled(page)
      await loginViaUI(page)
      session.deviceId = await resolveDeviceId(page)
      trackDevice(session.deviceId)
      await page
        .locator(SIDEBAR_MENU_SELECTOR)
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      await setDeviceFlags(session.deviceId, { locked: true })
      locked = true
      // 已挂载应用内导航触发受保护请求 → 真实 40606 → onForbidden → /device-locked；
      // 不用 reload（reload 时路由可能先落 /auth，returnTo 丢成 /auth，重新检测就不再撞 40606）
      const lockedCaptured = captureEnvelopes(page)
      await navigateInApp(page, '/system/user')
      await waitForEnvelope(
        lockedCaptured.entries,
        (entry) => entry.code === WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_LOCKED,
        40_000,
      )
      lockedCaptured.stop()
      await page.waitForURL((url) => url.pathname === '/device-locked', { timeout: 40_000 })
      await expect(page.getByTestId('device-status-result')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('device-retry')).toBeVisible()
      await shot(page, 'flows/device-locked/01-device-locked-page')

      // 仍锁定时点「重新检测」：目标页请求再次 40606 → 回设备页（不自动重试、不死循环）
      const retryCaptured = captureEnvelopes(page)
      await page.getByTestId('device-retry').click()
      await waitForEnvelope(
        retryCaptured.entries,
        (entry) => entry.code === WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_LOCKED,
        30_000,
      )
      await page.waitForURL((url) => url.pathname === '/device-locked', { timeout: 30_000 })
      await expect(page.getByTestId('device-status-result')).toBeVisible({ timeout: 20_000 })
      retryCaptured.stop()
      await shot(page, 'flows/device-locked/02-retry-still-locked')

      // 解锁 → 重新检测 → 回被拦路径（/system/user）并成功
      await setDeviceFlags(session.deviceId, { locked: false })
      locked = false
      await page.getByTestId('device-retry').click()
      await page.waitForURL((url) => url.pathname === '/system/user', { timeout: 40_000 })
      await page
        .locator(SIDEBAR_MENU_SELECTOR)
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      await shot(page, 'flows/device-locked/03-unlocked-retry-recovered')
      note('device-locked', '解锁后点重新检测 → 回到原被拦路由（/system/user）；未自动重试')
    } finally {
      if (locked) await setDeviceFlags(session.deviceId, { locked: false })
      await session.context.close()
    }
  })

  test('40119 敏感操作二次验证（设备管理锁定 → VerifyAuth 弹窗）', async ({ browser }) => {
    test.slow()
    const credentials = readCredentials()
    const victim = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
    await victim.bootstrap()
    trackDevice(victim.deviceId)
    const victimRow = await withPg((pg) => findDeviceRow(pg, victim.deviceId))
    expect(victimRow, 'victim 设备行不存在').not.toBeNull()

    const session = await openDevice(browser, '/auth')
    const page = session.page
    const captured = captureEnvelopes(page)
    try {
      await waitBootSignSettled(page)
      await loginViaUI(page)
      session.deviceId = await resolveDeviceId(page)
      trackDevice(session.deviceId)
      await page.goto(SystemRoutes.DEVICE)
      await page
        .locator(SIDEBAR_MENU_SELECTOR)
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      const queryForm = page.locator('form').first()
      const nameInput = queryForm.locator('input').first()
      await nameInput.waitFor({ state: 'visible', timeout: 15_000 })
      await nameInput.fill(victimRow!.device_name)
      await nameInput.press('Enter')
      const card = page.locator('.w-card').filter({ hasText: victimRow!.device_name }).first()
      await expect(card, '设备卡片未出现').toBeVisible({ timeout: 20_000 })
      await card.locator('button').first().click()
      const drawer = page.locator('.w-drawer')
      const footerButtons = drawer.locator('.w-drawer-footer button')
      await expect(footerButtons.first()).toBeVisible({ timeout: 20_000 })
      await footerButtons.first().click()
      const confirmButton = page.locator('.w-dialog__action button:visible').last()
      await expect(confirmButton).toBeVisible({ timeout: 15_000 })
      await confirmButton.click()

      const lockPath = `${SystemRoutes.DEVICE}/${victimRow!.id}/lock`
      await waitForEnvelope(
        captured.entries,
        (entry) =>
          entry.url.endsWith(lockPath) &&
          entry.code ===
            WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
        30_000,
      )
      await expect(page.locator('[data-testid="verify-auth-method-totp"]')).toBeVisible({
        timeout: 20_000,
      })
      await shot(page, 'errors/40119-step-up-verify-dialog')
      await completeSensitiveVerifyWithTotp(page, credentials.totpSecret)
      await waitForEnvelope(
        captured.entries,
        (entry) =>
          entry.url.endsWith(lockPath) && entry.code === WalnutAdminConstAppResponseCode.SUCCESS,
        40_000,
      )
      note('40119', '设备管理锁定首次 40119 → TOTP 验证 → 带一次性 ticket 重放 20000')
    } finally {
      captured.stop()
      await session.context.close()
    }
  })

  test('40102 会话终止原因（updatePass）：无 socket 下一次请求 → 登录页 banner', async ({
    browser,
  }) => {
    test.slow()
    const root = await (async () => {
      const client = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
      await client.bootstrap()
      trackDevice(client.deviceId)
      const credentials = readCredentials()
      await client.login(credentials.userName, credentials.password)
      await client.verifyTotpForDevice(credentials.totpSecret)
      return client
    })()
    const { user, totpSecret } = await createTotpUser(root, 'e2e-media-40102')
    const newPassword = `Media-New-Pass-${Date.now()}`

    const session = await openDevice(browser, '/auth')
    const page = session.page
    try {
      // 阻断 socket：模拟「无实时断线通道」的端（native 语义），让 40102 meta 走 HTTP 路径
      await page.route('**/socket.io/**', (route) => route.abort())
      await loginViaUI(page, { userName: user.userName, password: user.password, totpSecret })
      session.deviceId = await resolveDeviceId(page)
      trackDevice(session.deviceId)
      await page
        .locator(SIDEBAR_MENU_SELECTOR)
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })

      // 真实管理员重置口令 → security-policy：revokeReason=updatePass，清会话缓存/RT
      await setUserPasswordViaAdmin(root, user, newPassword)

      // 已挂载的应用内导航触发受保护请求：40101 → refresh 40102+meta → 登录页一次性 banner
      await navigateInApp(page, '/system/user')
      await page.waitForURL((url) => url.pathname === '/auth', { timeout: 40_000 })
      const notice = page.getByTestId('login-notice')
      await expect(notice).toBeVisible({ timeout: 20_000 })
      events.push({
        step: '40102-updatePass-banner',
        kind: 'ui-text',
        text: (await notice.textContent())?.trim() ?? '',
      })
      flushLog()
      await shot(page, 'errors/40102-revoked-updatePass-banner')
      note(
        '40102',
        '无 socket 端：改密后下一次请求 → 40101 → refresh 40102 + meta.revokeReason=updatePass → 登录页 banner',
      )
    } finally {
      await deleteLoginableUser(user)
      await session.context.close()
    }
  })

  test('40118 账号锁定：本机锁定态 → /lock + AccountLockBanner', async ({ browser }) => {
    test.slow()
    const credentials = readCredentials()
    const session = await loginDevice(browser)
    const page = session.page
    let lockedUserId: string | null = null
    try {
      await page
        .locator(SIDEBAR_MENU_SELECTOR)
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      const userId = await withPg((pg) => findUserIdByUserName(pg, credentials.userName))
      lockedUserId = userId ?? null
      expect(userId, 'root 用户行不存在').toBeTruthy()
      // 真实 LockGuard 的 DB 判据：sys_user_device.locked；清锁屏缓存让守卫回源 DB
      await withPg(async (pg) => {
        await pg.query(
          'UPDATE sys_user_device SET locked = true WHERE user_id = $1 AND device_id = $2',
          [userId, session.deviceId],
        )
      })
      await withRedis(async (redis) => {
        await redis.del([lockCacheKey(userId!, session.deviceId), lockCacheKey(userId!, 'global')])
      })
      // 已挂载应用内导航：内存 AT 仍在 → 受保护请求被真实 LockGuard 40118 拦截 → onAccountLocked → /lock
      await navigateInApp(page, '/system/user')
      await page.waitForURL((url) => url.pathname === '/lock', { timeout: 40_000 })
      await expect(page.getByTestId('account-lock-banner')).toBeVisible({ timeout: 20_000 })
      events.push({
        step: '40118-account-lock-banner',
        kind: 'ui-text',
        text: (await page.getByTestId('account-lock-banner').textContent())?.trim() ?? '',
      })
      flushLog()
      await shot(page, 'errors/40118-account-locked-lock-page')
      note(
        '40118',
        '本机 sys_user_device.locked=true + 清锁屏缓存 → 真实 LockGuard 40118 → /lock（AccountLockBanner）',
      )
    } finally {
      if (lockedUserId !== null) {
        const uid = lockedUserId
        await withPg(async (pg) => {
          await pg.query(
            'UPDATE sys_user_device SET locked = false WHERE user_id = $1 AND device_id = $2',
            [uid, session.deviceId],
          )
        })
        await withRedis(async (redis) => {
          await redis.del([lockCacheKey(uid, session.deviceId), lockCacheKey(uid, 'global')])
        })
      }
      await session.context.close()
    }
  })

  test('40116 CAP 交互弹窗：清 CAP 凭据 + 风险状态 → 导航触发 40116 → cap-widget 求解 → 重放 20000', async ({
    browser,
  }) => {
    test.slow()
    const credentials = readCredentials()
    const session = await loginDevice(browser)
    const page = session.page
    try {
      const userId = await withPg((pg) => findUserIdByUserName(pg, credentials.userName))
      await withPg(async (pg) => {
        const row = await findDeviceRow(pg, session.deviceId)
        expect(row, '设备行不存在').not.toBeNull()
      })
      expect(userId, 'root 用户行不存在').toBeTruthy()
      await withRedis(async (redis) => {
        await deleteRiskDeviceState(redis, session.deviceId)
        await deleteCapTokenCache(redis, session.deviceId)
      })
      await session.context.clearCookies({ name: CAPJS_COOKIE_NAME })

      const captured = captureEnvelopes(page)
      await navigateInApp(page, SystemRoutes.USER)
      const rejected = await waitForEnvelope(
        captured.entries,
        (entry) =>
          entry.url.endsWith(`${SystemRoutes.USER}/list`) &&
          entry.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
        40_000,
      )
      await waitForCapWidget(page, 15_000)
      await shot(page, 'errors/40116-cap-interaction-modal')
      const solved = await solveCapWidget(page, { timeoutMs: 60_000 })
      expect(solved, 'cap-widget 可见但求解失败').toBe(true)
      await waitForEnvelope(
        captured.entries,
        (entry) =>
          entry.url === rejected.url && entry.code === WalnutAdminConstAppResponseCode.SUCCESS,
        40_000,
        captured.entries.indexOf(rejected) + 1,
      )
      captured.stop()
      note('40116', '清风险/CAP 缓存后真实 40116 → 交互 cap-widget → 求解 → 同一请求重放 20000')
    } finally {
      await session.context.close()
    }
  })

  test('40117 CAP 刷新失败回退交互弹窗：低风险设备清 CAP 凭据 + 阻断 /security/cap 刷新 → 回退 cap-widget → 求解重放', async ({
    browser,
  }) => {
    test.slow()
    const credentials = readCredentials()
    const session = await loginDevice(browser)
    const page = session.page
    try {
      const userId = await withPg((pg) => findUserIdByUserName(pg, credentials.userName))
      await withPg(async (pg) => {
        // 30 天前：清掉 DEVICE_NEW（1 天）与 DEVICE_RECENT（7 天）两个 critical 因子，才可能落到 40117 而非 40116
        await backdateDeviceCreatedAt(pg, session.deviceId, 30 * 24 * 60 * 60 * 1000)
        await setUserDeviceTrustExpiredAt(
          pg,
          userId,
          session.deviceId,
          new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        )
        // USER_DEVICE_UNTRUSTED 因子读 sys_user_device.trusted（不只是过期时间）—— 两列一起置真
        await pg.query(
          'UPDATE sys_user_device SET trusted = true WHERE user_id = $1 AND device_id = $2',
          [userId, session.deviceId],
        )
      })
      await withRedis(async (redis) => {
        // 只清 CAP token 缓存，保留登录时已写入的「critical factor 已处理」标记：
        // RiskGuard 才不会再次要求交互挑战（shouldChallenge=false）→ CAP guard 走 40117 刷新分支
        // （若像 40116 用例那样一并清风险状态，就会重新触发 DEVICE_NEW → 40116 交互挑战）
        await deleteCapTokenCache(redis, session.deviceId)
      })
      await session.context.clearCookies({ name: CAPJS_COOKIE_NAME })

      // 让 40117 后的「无感刷新 CAP」失败（cap.solve 的 challenge/redeem 被阻断）→ 触发 B2 回退交互弹窗
      await page.route('**/security/cap/**', (route) => route.abort())
      const captured = captureEnvelopes(page)
      await navigateInApp(page, SystemRoutes.USER)
      const first = await waitForEnvelope(
        captured.entries,
        (entry) =>
          entry.url.endsWith(`${SystemRoutes.USER}/list`) &&
          (entry.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED ||
            entry.code ===
              WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED),
        40_000,
      )
      events.push({ step: '40117-first-code', kind: 'envelope', code: first.code, msg: first.msg })
      flushLog()
      await waitForCapWidget(page, 30_000)
      await shot(
        page,
        first.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED
          ? 'errors/40117-cap-refresh-fallback'
          : 'errors/cap-interaction-fallback-other',
      )
      await page.unroute('**/security/cap/**')
      const solved = await solveCapWidget(page, { timeoutMs: 90_000 })
      expect(solved, '回退交互 CAP 求解失败').toBe(true)
      await waitForEnvelope(
        captured.entries,
        (entry) =>
          entry.url === first.url && entry.code === WalnutAdminConstAppResponseCode.SUCCESS,
        40_000,
        captured.entries.indexOf(first) + 1,
      )
      captured.stop()
      note(
        '40117',
        `真实 40117（首码 ${first.code}）→ 阻断 /security/cap 刷新使无感刷新失败 → 回退交互 cap-widget → 求解后重放 20000`,
      )
    } finally {
      await page.unroute('**/security/cap/**').catch(() => {})
      await session.context.close()
    }
  })

  test('not-allowed：B2 补齐的 4 个 key（页面渲染）（tooManyRequests / capjsTokenInvalid / riskTooHigh / userAgent）', async ({
    browser,
  }) => {
    const session = await openDevice(browser, '/auth')
    const page = session.page
    try {
      for (const type of [
        'tooManyRequests',
        'capjsTokenInvalid',
        'riskTooHigh',
        'userAgent',
      ] as const) {
        await page.goto(`/not-allowed?type=${type}`)
        await expect(page.getByTestId('not-allowed-result')).toBeVisible({ timeout: 20_000 })
        await shot(page, `errors/not-allowed-${type}`)
      }
      note(
        'not-allowed',
        '页面渲染直达（合法受控 type）；服务端 forbidden → notAllowedType 映射由 error-presentation 单测/既有 E2E 覆盖，本图不冒充触发链',
      )
    } finally {
      await session.context.close()
    }
  })
})

// 让测试进程结束时也有一份完整日志（防止中途失败丢事件）
test.afterAll(() => {
  flushLog()
})
