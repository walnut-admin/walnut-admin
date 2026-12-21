/**
 * 敏感操作二次验证（40119）→ 全局 VerifyAuth → 验证后**自动重放原请求**（E2 回归）。
 *
 * ## 被测的那个断层
 *
 * `DELETE /system/user/identity/unbind/:type/:purpose`（以及 update / status）挂着
 * `@WalnutAdminGuardRequireSensitive({ level: 'account_critical', type: 'identity_manage' })`：
 * 本设备在 `sensitive_op:<userId>:<deviceId>:<level>` 没有授权时抛 **40119**。
 * 之前 admin 的响应拦截器在这一分支只有 `TODO + console.log(123)` ——
 */
import type { Page, Request } from '@playwright/test'
import type { WalnutProtocolClient } from '../../lib/protocol/client.ts'
import { createLoginableUser, deleteLoginableUser, loginAs } from '../../lib/account-fixtures.ts'
import { newBrowserContext, resolveDeviceId, trackDevice } from '../../lib/device-fixtures.ts'
import { findRoleIdByName, withPg } from '../../lib/pg.ts'
import {
  Role,
  SystemEndpointRoutes,
  WalnutAdminConstAppResponseCode,
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
} from '../../lib/protocol/contract.ts'
import { rootClient } from '../../lib/protocol/root-client.ts'
import { deleteOtpAbuseStateForIdentifier, withRedis } from '../../lib/redis.ts'
import { countNewUsedTicketKeys } from '../../lib/sensitive-ticket-evidence.ts'
import {
  SENSITIVE_OP_KEY_PREFIX,
  SENSITIVE_TICKET_USED_KEY_PREFIX,
  ServerCacheKey,
} from '../../lib/server-consts.ts'
import { captureEnvelopes, loginViaUI, waitForEnvelope } from '../../lib/ui.ts'
import { expect, test } from '../fixtures.ts'

/** 验证码缓存的键前缀（`WalnutAdminConstAppCacheKeys.AUTH_VERIFY_CODE` + 服务端统一前缀） */
const VERIFY_CODE_KEY_PREFIX = `${ServerCacheKey.PREFIX}_${ServerCacheKey.AUTH_VERIFY_CODE}`

/** 40119 的 level（守卫装饰器写死 account_critical；verify 端点的必填入参） */
const SENSITIVE_LEVEL = WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL

const IDENTITY_EMAIL = WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS
const PURPOSE_LOGIN = WalnutAdminConstSysUserIdentityPurpose.LOGIN
const PURPOSE_SECURITY = WalnutAdminConstSysUserIdentityPurpose.SECURITY

/**
 * 验证码缓存键的 purpose 段（服务端 `otp.shared` 的键形：
 * `WALNUT_CACHE_AUTH:VERIFY_CODE:<userId>:<purpose>:<identifier>`）。
 *
 * 身份绑定/校验经 `user_identity.service` 传 `identity:<purpose>`；敏感操作二次验证的
 * email/sms 校验固定 `identity:security`（`security/sensitive.service` 与 identity send-code 同键）。
 */
const VERIFY_CODE_PURPOSE_IDENTITY_LOGIN = `identity:${PURPOSE_LOGIN}`
const VERIFY_CODE_PURPOSE_IDENTITY_SECURITY = `identity:${PURPOSE_SECURITY}`

function verifyCodeKey(userId: string, identifier: string, purpose: string): string {
  return `${VERIFY_CODE_KEY_PREFIX}:${userId}:${purpose}:${identifier}`
}

/** 本用例只消费 email / phone 两类身份（identity type 全集在 contract，UI 面是窄化） */
type IdentityType =
  | typeof WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS
  | typeof WalnutAdminConstSysUserIdentityType.PHONE_NUMBER

/** unbind 端点的 URL 片段（前端经 /api 反代，用 endsWith 判） */
const UNBIND_EMAIL_SECURITY = `${SystemEndpointRoutes.USER_IDENTITY_UNBIND}/${IDENTITY_EMAIL}/${PURPOSE_SECURITY}`

/**
 * naive-ui 的确认对话框（`useAppConfirm` → `dialog.warning`）**没有 testid**
 * （E1 遗留第 4 条）：按结构取 action 区的最后一个按钮 = 肯定按钮
 * （`positiveText` = `app.base.yes`）。这是结构选择器，不是文案选择器 —— 换语言不断。
 *
 * 类名前缀是 **`w-` 不是 `n-`**：`App/src/naive/UIProvider.vue` 给 `n-config-provider`
 * 设了 `cls-prefix="w"`，所有 naive 组件的 DOM class 都跟着改（首次跑这一条时按 `n-dialog`
 * 选是选不到的 —— 弹窗明明开着，选择器等了一整个用例超时）。
 */
const CONFIRM_DIALOG_POSITIVE = '.w-dialog__action button:last-child'

/** 二次验证弹窗的元素（testid 见 admin `components/Global/VerifyAuth`） */
const METHOD_EMAIL = '[data-testid="verify-auth-method-email"]'
const METHOD_TOTP = '[data-testid="verify-auth-method-totp"]'
const VERIFY_CODE_BOX = '[data-testid="verify-auth-code"]'
const VERIFY_CODE_INPUTS = `${VERIFY_CODE_BOX} input`

interface SensitiveFixtureUser {
  userName: string
  password: string
  userId: string
  totpSecret: string
  /** 已绑定并验证的 security 用途邮箱（敏感验证的可用方式） */
  email: string
}

function uniqueEmail(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`
}

/**
 * 读 auth-user 的验证码缓存（`{v: <code>, ...}`）。发码是 `check` / `send-code` 的同步写，
 * 这里仍轮询 —— 避免「弹窗已切到输入步但缓存写入还没落地」的时序假设。
 */
async function waitForVerifyCode(
  userId: string,
  identifier: string,
  purpose: string,
  timeoutMs = 15_000,
): Promise<string> {
  const key = verifyCodeKey(userId, identifier, purpose)
  const raw = await withRedis(async (redis) => {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const value = await redis.get(key)
      if (value !== null) {
        return value
      }
      if (Date.now() > deadline) {
        throw new Error(
          `[e2e/sensitive] ${timeoutMs}ms 内 ${key} 没有写入验证码（send-code 没发出去？）`,
        )
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  })

  const parsed = JSON.parse(raw) as { v?: number | string }
  const code = parsed.v
  if (code === undefined || code === null) {
    throw new Error(`[e2e/sensitive] 验证码缓存的形状不是 {v:<code>}：${raw}`)
  }
  return String(code).padStart(6, '0')
}

/** 清掉本用例造的验证码键（login / security 两个 purpose 精确删；用户随后会被硬删，键否则残留到 TTL） */
async function deleteVerifyCode(userId: string, identifier: string): Promise<void> {
  await withRedis((redis) =>
    redis.del([
      verifyCodeKey(userId, identifier, VERIFY_CODE_PURPOSE_IDENTITY_LOGIN),
      verifyCodeKey(userId, identifier, VERIFY_CODE_PURPOSE_IDENTITY_SECURITY),
    ]),
  )
}

/** security 用途的身份行数（`/me` 安全页的解绑对象就是它） */
async function countSecurityIdentity(userId: string, type: IdentityType): Promise<number> {
  return withPg(async (pg) => {
    const { rows } = await pg.query<{ c: number }>(
      'SELECT count(*)::int AS c FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
      [userId, type, PURPOSE_SECURITY],
    )
    return rows[0]?.c ?? 0
  })
}

/**
 * Round7：敏感操作改为一次性 step-up ticket（`X-Sign-Ticket`，消费即焚）。验证通过并重放后：
 * - 旧 `sensitive_op:<userId>:<deviceId>:<level>` 设备级授权键不存在；
 * - `SECURITY:SENSITIVE:TICKET:USED:<sha256>` 墓碑相对动作前新增 1 个。
 *
 * USED 键是 ticket hash、无 userId/deviceId、TTL 300s：不能扫「存量 > 0」（上一轮 / 上一用例的
 * 墓碑会导致假红 / 假绿），只能动作前后快照差集（`countNewUsedTicketKeys`），old grant 单独断言。
 */
interface SensitiveTicketEvidence {
  /** 旧 15 分钟设备级授权键是否仍存在（Round7 起必须始终为 false）。 */
  legacyGrant: boolean
  /** 当前 Redis 里全部已消费 ticket 墓碑 key（不含用户 / 设备维度；仅用于前后差集）。 */
  usedTicketKeys: string[]
}

async function readSensitiveTicketEvidence(
  userId: string,
  deviceId: string,
): Promise<SensitiveTicketEvidence> {
  return withRedis(async (redis) => {
    const legacy = await redis.exists(
      `${SENSITIVE_OP_KEY_PREFIX}:${userId}:${deviceId}:${SENSITIVE_LEVEL}`,
    )
    const used = new Set<string>()
    for await (const batch of redis.scanIterator({
      MATCH: `${SENSITIVE_TICKET_USED_KEY_PREFIX}:*`,
      COUNT: 100,
    })) {
      const keys = Array.isArray(batch) ? batch : [batch]
      for (const key of keys) {
        if (typeof key === 'string') used.add(key)
      }
    }
    return { legacyGrant: legacy === 1, usedTicketKeys: [...used].sort() }
  })
}

/**
 * 造一个可登录、已绑 TOTP、且**绑定了 security 用途邮箱**的用户。
 *
 * 角色用 seed 里的 `admin`：`/me` 页是认证自助页（不挂权限点），`admin` 角色已有 `/me` 菜单
 *（`root` 角色**不能**用 —— 它是 safe role）。
 */
async function createSensitiveUser(userNamePrefix: string): Promise<SensitiveFixtureUser> {
  const root = await rootClient()
  const roleId = await withPg((pg) => findRoleIdByName(pg, Role.ADMIN))

  const user = await createLoginableUser(root, { userNamePrefix, roleId })

  // 协议侧把账号弄成「能过 MFA 的真实账号」：TOTP 绑定 + 设备级验证（mfa_setup=true）
  const client: WalnutProtocolClient = await loginAs(user)
  const totpSecret = await client.bindTotp()

  // 绑定 security 用途邮箱：check（发码）→ 读缓存 → bind（verified=true；setAsSecurity 建
  // purpose=security 的第二行）。这条路径与 `/me` 页「绑定」按钮完全一致。
  const email = uniqueEmail('e2e-sensitive')
  await client.root<boolean>(
    'POST',
    `${SystemEndpointRoutes.USER_IDENTITY_CHECK}/${IDENTITY_EMAIL}/${PURPOSE_LOGIN}`,
    { identifier: email },
  )
  const code = await waitForVerifyCode(user.userId, email, VERIFY_CODE_PURPOSE_IDENTITY_LOGIN)
  await client.root<boolean>(
    'POST',
    `${SystemEndpointRoutes.USER_IDENTITY_BIND}/${IDENTITY_EMAIL}/${PURPOSE_LOGIN}`,
    {
      identifier: email,
      verifyCode: code,
      setAsSecurity: true,
    },
  )

  const bound = await countSecurityIdentity(user.userId, IDENTITY_EMAIL)
  if (bound !== 1) {
    throw new Error(`[e2e/sensitive] security 用途邮箱应有 1 行，实际 ${bound}`)
  }

  // OtpAbuse 60s 冷却在 bind 前那次真实 send-code 已占上：不清则 UI 点 email 再发码吃 42901
  // （dimension=cooldown）→ 弹窗停在选择步、verify-auth-code 永远 hidden。只清本用例唯一
  // 新邮箱自己的 abuse 计数（不改服务端限流；验证码仍由服务端真实签发、从真实缓存读取）。
  await withRedis((redis) => deleteOtpAbuseStateForIdentifier(redis, 'email', email))

  return { ...user, totpSecret, email }
}

/** 在页面里把 6 位码敲进 OTP（每格一个 input；输满由 onFinish 自动提交） */
async function typeOtp(page: Page, code: string): Promise<void> {
  const inputs = page.locator(VERIFY_CODE_INPUTS)
  await expect(inputs, '验证码输入框应有 6 格').toHaveCount(6)

  const current = await Promise.all(
    Array.from({ length: 6 }, (_, index) => inputs.nth(index).inputValue()),
  )
  if (current.some((value) => value !== '')) {
    // 上一轮（负对照）留下的数字必须先清掉，否则 onFinish 会被旧值提前触发
    for (let index = 0; index < 6; index += 1) {
      await inputs.nth(index).fill('')
    }
  }

  await inputs.first().click()
  await page.keyboard.type(code, { delay: 40 })
}

/** 走「点解绑 → 确认」：这一步之后拦截器应该拿到 40119 并弹窗 */
async function requestUnbindEmailSecurity(page: Page): Promise<void> {
  const emailAction = page.locator('[data-testid="me-security-email-action"]')
  await expect(emailAction, '/me 安全页应有邮箱操作菜单').toBeVisible({ timeout: 30_000 })

  // n-dropdown 是 hover 触发；testid 落在 dropdown 选项的 label 内（E1 加的）
  await emailAction.hover()
  await page.locator('[data-testid="me-security-email-unbind"]').click()
  await page.locator(CONFIRM_DIALOG_POSITIVE).click()
}

test.describe('敏感操作二次验证（40119）', { tag: '@risk' }, () => {
  test('S1 解绑安全邮箱：40119 → VerifyAuth → 验证后自动重放一次并成功', async ({ browser }) => {
    // R-D 风险 3：这条链是「造号 + 绑 TOTP/邮箱 + UI 登录 + 两次弹窗交互」，
    // 8 核满载实测 37–41s（无负载 23–26s），历史 CI 读数见过 ~87s。120s 全局上限
    // 在共机噪声下余量不足；`test.slow()` 给到 300s，真卡死仍会红（不掩盖问题）。
    test.slow()

    const user = await createSensitiveUser('e2e-sensitive-s1')
    const context = await newBrowserContext(browser)
    const page = await context.newPage()

    try {
      await page.goto('/auth')
      await loginViaUI(page, {
        userName: user.userName,
        password: user.password,
        totpSecret: user.totpSecret,
      })

      const deviceId = await resolveDeviceId(page)
      trackDevice(deviceId)

      // 前置：本设备还没有旧 15 分钟设备级授权（USED 墓碑可能是上一轮 / 上一用例留下的，
      // 不进前置断言；后面对比动作前后差集）。
      const evidenceBefore = await readSensitiveTicketEvidence(user.userId, deviceId)
      expect(evidenceBefore.legacyGrant, '登录后不应已有旧敏感授权键').toBe(false)

      const envelopes = captureEnvelopes(page)
      // 采集两次 unbind 的真实请求头：验证 Sign v3 已生效、且只有重放那一次带一次性 ticket。
      const unbindRequests: Array<{ ticket?: string; version?: string; sign?: string }> = []
      const onRequest = (request: Request): void => {
        if (!request.url().endsWith(UNBIND_EMAIL_SECURITY)) return
        const headers = request.headers()
        unbindRequests.push({
          ticket: headers['x-sign-ticket'],
          version: headers['x-sign-version'],
          sign: headers['x-sign'],
        })
      }
      page.on('request', onRequest)

      try {
        await page.goto('/me/security/4')

        // ① 先钉服务端 wire：40119 的 availableMethods 必须含 email + mfa（C10-1）。
        // 这条比 UI 卡片断言更早失败、也更能定位问题：的终局跑在下面的
        //    totp 卡断言变红，根因是 dist-stage 仍是 C10-1 之前的产物（40119 只回 email），
        const challengeResponse = page.waitForResponse(
          (response) => response.url().endsWith(UNBIND_EMAIL_SECURITY) && response.status() === 200,
          { timeout: 20_000 },
        )
        await requestUnbindEmailSecurity(page)
        const challenge = await challengeResponse
        const challengeBody = (await challenge.json()) as {
          code: number
          meta?: { availableMethods?: string[] }
        }
        expect(challengeBody.code, '首次 unbind 应被 40119 拦下').toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
        )
        expect(
          challengeBody.meta?.availableMethods,
          '40119 的 availableMethods 应由服务端给出 email + mfa（C10-1；旧产物只回 email）',
        ).toEqual(expect.arrayContaining(['email', 'mfa']))

        // ② 弹窗出现，方式按 meta.availableMethods 列出：email + totp 都在
        //    （C10-1：mfa 校验落地后 identity_manage 覆盖补回 mfa，TOTP 已绑定即下发）
        await expect(
          page.locator(METHOD_EMAIL),
          '40119 应弹出全局二次验证（email 方式）',
        ).toBeVisible({ timeout: 20_000 })
        await expect(
          page.locator(METHOD_TOTP),
          'C10-1 起 40119 的 availableMethods 含 mfa，TOTP 卡应出现',
        ).toBeVisible()

        // ③ 选 email：组件这一侧主动 send-code（40119 没有调用方，弹窗就是入口）
        await page.locator(METHOD_EMAIL).click()
        await expect(page.locator(VERIFY_CODE_BOX)).toBeVisible({ timeout: 20_000 })

        // ④ 从真实缓存读码（敏感操作 email 校验用 identity:security 键）→ 输满 6 位 → onFinish
        const code = await waitForVerifyCode(
          user.userId,
          user.email,
          VERIFY_CODE_PURPOSE_IDENTITY_SECURITY,
        )
        await typeOtp(page, code)

        // ⑤ 弹窗关闭 + 原 DELETE 被自动重放
        await expect(page.locator(METHOD_EMAIL), '验证成功后弹窗应关闭').toBeHidden({
          timeout: 20_000,
        })
        await waitForEnvelope(
          envelopes.entries,
          (entry) =>
            entry.url.endsWith(UNBIND_EMAIL_SECURITY) &&
            entry.code === WalnutAdminConstAppResponseCode.SUCCESS,
          20_000,
        )

        // ⑥ 恰好两次 unbind：40119（被拦）→ 20000（重放成功）。多于两次 = 重入 / 无限弹窗。
        const unbindCalls = envelopes.entries.filter((entry) =>
          entry.url.endsWith(UNBIND_EMAIL_SECURITY),
        )
        expect(
          unbindCalls.map((entry) => entry.code),
          'unbind 应恰好两次：先 40119 再 20000（验证后只重放一次）',
        ).toEqual([
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
          WalnutAdminConstAppResponseCode.SUCCESS,
        ])

        // ⑦ 真实 wire：两次 unbind 都是 Sign v3（v3-only）；首次（40119）不带 ticket，重放必须带 X-Sign-Ticket
        expect(unbindRequests, '应采到 40119 与重放两次 unbind 请求').toHaveLength(2)
        expect(
          unbindRequests.map((entry) => entry.version),
          '两次 unbind 都应为 Sign v3（X-Sign-Version: 3）',
        ).toEqual(['3', '3'])
        for (const entry of unbindRequests) {
          expect(entry.sign, 'X-Sign 应为 v3.<sk1-kid>.<sig> 信封').toMatch(
            /^v3\.(?:sk1|pk1)-[\w-]{16}\.[\w-]{86}$/,
          )
        }
        expect(unbindRequests[0]?.ticket, '首次 40119 请求不应带 X-Sign-Ticket').toBeUndefined()
        expect(unbindRequests[1]?.ticket, '验证后的重放必须带 X-Sign-Ticket').toMatch(/\S+/)

        // ⑧ 一次性 ticket 已签发并消费：动作前后 USED 墓碑新增恰好 1 个；旧 15 分钟设备级授权键不存在
        const evidenceAfter = await readSensitiveTicketEvidence(user.userId, deviceId)
        expect(evidenceAfter.legacyGrant, '不得出现旧 sensitive_op 设备级授权键').toBe(false)
        expect(
          countNewUsedTicketKeys(evidenceBefore.usedTicketKeys, evidenceAfter.usedTicketKeys),
          '验证通过后应新增恰好 1 个已消费 ticket 墓碑（只重放一次）',
        ).toBe(1)

        // ⑨ UI 状态跟着变：邮箱行回到「未绑定」（操作菜单消失）
        await expect(page.locator('[data-testid="me-security-email-action"]')).toHaveCount(0, {
          timeout: 20_000,
        })

        // ⑩ PG：security 用途行被删、login 用途行不动（业务腿真的执行了）
        expect(
          await countSecurityIdentity(user.userId, IDENTITY_EMAIL),
          'security 身份行应已删除',
        ).toBe(0)
        const loginRows = await withPg(async (pg) => {
          const { rows } = await pg.query<{ c: number }>(
            'SELECT count(*)::int AS c FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
            [user.userId, IDENTITY_EMAIL, PURPOSE_LOGIN],
          )
          return rows[0]?.c ?? 0
        })
        expect(loginRows, 'login 用途的邮箱身份不该被这条旅程动到').toBe(1)
      } finally {
        page.off('request', onRequest)
        envelopes.stop()
      }
    } finally {
      await context.close()
      await deleteVerifyCode(user.userId, user.email)
      await withRedis((redis) =>
        deleteOtpAbuseStateForIdentifier(redis, 'email', user.email),
      ).catch((error: unknown) => {
        console.warn(
          `[e2e] S1 清理 OTP abuse 状态失败：${error instanceof Error ? error.message : String(error)}`,
        )
      })
      await deleteLoginableUser(user)
    }
  })

  test('S2 负对照：验证码错 → 弹窗不关、原解绑请求不放行；改对后恢复', async ({ browser }) => {
    // 同 S1：同一套造号 + UI 登录 + 两轮验证码交互，共机噪声下需要 3x 余量。
    test.slow()

    const user = await createSensitiveUser('e2e-sensitive-s2')
    const context = await newBrowserContext(browser)
    const page = await context.newPage()

    try {
      await page.goto('/auth')
      await loginViaUI(page, {
        userName: user.userName,
        password: user.password,
        totpSecret: user.totpSecret,
      })

      const deviceId = await resolveDeviceId(page)
      trackDevice(deviceId)

      const evidenceBefore = await readSensitiveTicketEvidence(user.userId, deviceId)
      expect(evidenceBefore.legacyGrant, '登录后不应已有旧敏感授权键').toBe(false)

      const envelopes = captureEnvelopes(page)

      try {
        await page.goto('/me/security/4')
        await requestUnbindEmailSecurity(page)

        await expect(page.locator(METHOD_EMAIL)).toBeVisible({ timeout: 20_000 })
        await page.locator(METHOD_EMAIL).click()
        await expect(page.locator(VERIFY_CODE_BOX)).toBeVisible({ timeout: 20_000 })

        const code = await waitForVerifyCode(
          user.userId,
          user.email,
          VERIFY_CODE_PURPOSE_IDENTITY_SECURITY,
        )
        // 错码 = 真码 +1（同一长度，必不相等；服务端对 email 通道只做等值比较，不消费码）
        const wrongCode = String((Number(code) + 1) % 1_000_000).padStart(6, '0')
        expect(wrongCode).not.toBe(code)

        await typeOtp(page, wrongCode)

        // ① 弹窗不关：错误提示由拦截器 toast，弹窗留在验证码步
        //    （方法卡是 v-show 隐藏而不是卸载 —— 判据用「不可见」，不是「不在 DOM」）
        await expect(page.locator(VERIFY_CODE_BOX), '错码不应关闭弹窗').toBeVisible({
          timeout: 10_000,
        })
        await expect(
          page.locator(METHOD_EMAIL),
          '错码后仍应停在验证码步，不该回到方式选择',
        ).toBeHidden()

        // ② 原请求不放行：unbind 只有一次 40119，没有 20000
        const unbindCalls = envelopes.entries.filter((entry) =>
          entry.url.endsWith(UNBIND_EMAIL_SECURITY),
        )
        expect(
          unbindCalls.map((entry) => entry.code),
          '错码时原解绑请求应一直挂着（只有 40119，没有重放）',
        ).toEqual([WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED])

        // ③ 业务状态没被动过：身份行还在、没有旧授权键、也没有新增 USED 墓碑（错码没签发 ticket）
        expect(await countSecurityIdentity(user.userId, IDENTITY_EMAIL), '错码不应删掉身份行').toBe(
          1,
        )
        const evidenceAfterWrong = await readSensitiveTicketEvidence(user.userId, deviceId)
        expect(evidenceAfterWrong.legacyGrant, '错码不应写旧敏感授权键').toBe(false)
        expect(
          countNewUsedTicketKeys(evidenceBefore.usedTicketKeys, evidenceAfterWrong.usedTicketKeys),
          '错码不应签发 / 消费 ticket（相对动作前不得新增 USED 墓碑）',
        ).toBe(0)

        // ④ 恢复：改对码 → 弹窗关闭 → 挂着的原请求被重放并成功
        await typeOtp(page, code)
        await expect(page.locator(VERIFY_CODE_BOX), '正确验证码应关闭弹窗').toBeHidden({
          timeout: 20_000,
        })
        await waitForEnvelope(
          envelopes.entries,
          (entry) =>
            entry.url.endsWith(UNBIND_EMAIL_SECURITY) &&
            entry.code === WalnutAdminConstAppResponseCode.SUCCESS,
          20_000,
        )
        expect(
          await countSecurityIdentity(user.userId, IDENTITY_EMAIL),
          '验证通过后身份行应删除',
        ).toBe(0)
        const evidenceAfter = await readSensitiveTicketEvidence(user.userId, deviceId)
        expect(evidenceAfter.legacyGrant, '验证通过后仍不得出现旧敏感授权键').toBe(false)
        expect(
          countNewUsedTicketKeys(evidenceBefore.usedTicketKeys, evidenceAfter.usedTicketKeys),
          '改对后成功重放应新增恰好 1 个已消费 ticket 墓碑',
        ).toBe(1)
      } finally {
        envelopes.stop()
      }
    } finally {
      await context.close()
      await deleteVerifyCode(user.userId, user.email)
      await withRedis((redis) =>
        deleteOtpAbuseStateForIdentifier(redis, 'email', user.email),
      ).catch((error: unknown) => {
        console.warn(
          `[e2e] S2 清理 OTP abuse 状态失败：${error instanceof Error ? error.message : String(error)}`,
        )
      })
      await deleteLoginableUser(user)
    }
  })
})
