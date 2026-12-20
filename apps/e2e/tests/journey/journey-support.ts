/**
 * journey（E5）共享 fixture：一次性账号、UI 登录会话、socket 帧采集。
 *
 * 与 `lock-support.ts` 的分工：那边只服务锁屏闭环（锁偏好 / 锁设备 / 解锁）；这里的
 * `createJourneyUser` / `openLoggedInDevice` 是五条旅程都要的「造可登录账号 + 起一台
 * 真设备」两件事。锁屏用例继续用自己那份（锁屏对账号有额外状态假设），本文件不搬它。
 *
 * 纪律（与 L2 同口径）：
 * - **一次性账号**：每条用例建自己的用户，结束后硬删；不要复用 stack 的 admin。
 */
import type { Browser, Page } from '@playwright/test'
import type { LoginableUser } from '../../lib/account-fixtures.ts'
import type { DeviceSession } from '../../lib/device-fixtures.ts'
import type { ClientType } from '../../lib/protocol/contract.ts'
import { createLoginableUser, loginAs } from '../../lib/account-fixtures.ts'
import {
  openDevice,
  resolveDeviceId,
  trackDevice,
  uniqueLocalIp,
} from '../../lib/device-fixtures.ts'
import { findRoleIdByName, withPg } from '../../lib/pg.ts'
import { WalnutProtocolClient } from '../../lib/protocol/client.ts'
import { Role, SystemEndpointRoutes } from '../../lib/protocol/contract.ts'
import {
  describeFailureContext,
  LOGIN_PASSWORD_SELECTOR,
  LOGIN_USERNAME_SELECTOR,
  loginViaUI,
  markAppIntroSeen,
  settlePostLoginCap,
  snapshotRecentEnvelopes,
  solveCapWidget,
} from '../../lib/ui.ts'

export interface JourneyUser {
  user: LoginableUser
  roleId: string
  /** 已绑定 TOTP 时的 secret（`bindTotp:false` 时为 null） */
  totpSecret: string | null
  /** 建号时登录的协议设备（已 MFA 验证；`bindTotp:false` 时未验证） */
  client: WalnutProtocolClient
}

/** clientType 的封闭值集（contract 单一真源） */
export type JourneyClientType = (typeof ClientType)[keyof typeof ClientType]

/**
 * 真实协议登录一台新设备；缺省沿用 `loginAs` 的 admin-web。
 * 需要与浏览器 admin-web 会话并存时传 admin-desktop：admin-web 缺省
 * `onNewLogin=replace/same_client` 会撤销同账号旧 admin-web 会话（旧 AT 40101）；
 * admin-desktop 同 realm / 同守卫，只是 client_type 不同（same_client 不互相替换）。
 */
async function loginJourneyDevice(
  user: Pick<LoginableUser, 'userName' | 'password'>,
  options: { clientType?: JourneyClientType } = {},
): Promise<WalnutProtocolClient> {
  if (options.clientType === undefined) {
    return loginAs(user)
  }

  const client = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
  await client.bootstrap()
  trackDevice(client.deviceId)
  await client.login(user.userName, user.password, { clientType: options.clientType })
  return client
}

/**
 * root 建号 → 真实 OPAQUE 登录 →（可选）绑 TOTP。
 *
 * `bindTotp` 决定账号的 MFA 状态，也决定之后 UI 登录走到哪一页：
 * - `true`（默认）：登录后 `/mfa-verified`，`loginViaUI` + TOTP 直接进系统；
 */
export async function createJourneyUser(
  root: WalnutProtocolClient,
  prefix: string,
  options: {
    roleName?: string
    roleId?: string
    bindTotp?: boolean
    /** 协议设备端类型（缺省 admin-web；需与浏览器 admin-web 会话并存时传 admin-desktop） */
    clientType?: JourneyClientType
  } = {},
): Promise<JourneyUser> {
  const roleName = options.roleName ?? Role.ADMIN
  const roleId = options.roleId ?? (await withPg((pg) => findRoleIdByName(pg, roleName)))
  const user = await createLoginableUser(root, { userNamePrefix: prefix, roleId })
  const client = await loginJourneyDevice(user, {
    ...(options.clientType === undefined ? {} : { clientType: options.clientType }),
  })
  const totpSecret = options.bindTotp === false ? null : await client.bindTotp()

  return { user, roleId, totpSecret, client }
}

/** Policy Center 有效值项里本仓用到的字段（`GET /system/policy-center/effective?key=…`） */
export interface PolicyFamilySnapshot {
  key: string
  value: unknown
  version: number
  source: string
}

interface PolicyFamilyEffectiveResponse {
  items: Array<{ key: string; value: unknown; version: number; source: string }>
}

interface PolicyFamilyMutationResponse {
  revision?: { version?: number }
  effective?: { value?: unknown; version?: number }
}

/**
 * 读 Policy Center 权威有效值（`sys_policy_value`；未配置 = descriptor default）。
 * `app.auth.*` / `app.functional.role` 已迁出 `app_setting`，旧 fixture 读该表必然 0 行；
 * 读写一律走真实 API，返回项的 `version` 即下一次写入的 `expectedVersion`。
 */
export async function readPolicyFamily(
  client: WalnutProtocolClient,
  key: string,
): Promise<PolicyFamilySnapshot> {
  const path = `${SystemEndpointRoutes.POLICY_CENTER_EFFECTIVE}?key=${encodeURIComponent(key)}`
  const effective = await client.root<PolicyFamilyEffectiveResponse>('GET', path)
  const item = effective.items.find((entry) => entry.key === key)
  if (item === undefined) {
    throw new Error(
      `[e2e/journey] Policy Center effective 缺 ${key}（items=${effective.items
        .map((entry) => entry.key)
        .join(', ')}）`,
    )
  }
  return item
}

/**
 * 经真实 `PATCH /system/policy-center/app-settings` 更新策略族（ADMIN_CRITICAL 高敏端点；
 * `rootWithStepUp` 完成 40119 → 真实 TOTP verify → 一次性 `X-Sign-Ticket` 重放）。
 * 返回更新后的有效值 / version（供恢复原值时作 CAS 的 `expectedVersion`）。
 */
export async function updatePolicyFamily(
  client: WalnutProtocolClient,
  key: string,
  value: unknown,
  expectedVersion: number,
  reason: string,
): Promise<PolicyFamilySnapshot> {
  const response = await client.rootWithStepUp<PolicyFamilyMutationResponse>(
    'PATCH',
    SystemEndpointRoutes.POLICY_CENTER_APP_SETTINGS,
    { key, value, expectedVersion, reason },
  )
  const version = response.effective?.version ?? response.revision?.version
  if (typeof version !== 'number' || !Number.isFinite(version)) {
    throw new TypeError(
      `[e2e/journey] Policy Center 更新 ${key} 响应缺 version：${JSON.stringify(response)}`,
    )
  }
  return {
    key,
    value: response.effective?.value ?? value,
    version,
    source: 'policy-center',
  }
}

/**
 * 临时改一个策略族的值，返回幂等的 `restore()`（带当前 version 写回原值）。
 * 目标值与当前有效值相同则不发写请求（`restore` 也是 no-op）。
 */
export async function overridePolicyFamily(
  client: WalnutProtocolClient,
  key: string,
  next: unknown | ((current: unknown) => unknown),
  reason: string,
): Promise<{
  before: PolicyFamilySnapshot
  after: PolicyFamilySnapshot
  restore: () => Promise<void>
}> {
  const before = await readPolicyFamily(client, key)
  const target =
    typeof next === 'function' ? (next as (current: unknown) => unknown)(before.value) : next

  if (JSON.stringify(target) === JSON.stringify(before.value)) {
    return { before, after: before, restore: async () => {} }
  }

  const after = await updatePolicyFamily(client, key, target, before.version, reason)

  let restored = false
  const restore = async (): Promise<void> => {
    if (restored) {
      return
    }
    restored = true
    await updatePolicyFamily(client, key, before.value, after.version, `${reason} (restore)`)
  }

  return { before, after, restore }
}

/**
 * 密码登录到 MFA 页（**不处理 MFA 本身**）：启动 CAP → 提交 → 登录后 CAP 竞速
 * （`settlePostLoginCap`，与 `loginViaUI` 同一口径，不盲等 10s）→ 等 `/mfa-required`
 * 或 `/mfa-verified`。`expected` 由调用方声明 —— 走错页面是「账号 MFA 状态与预期不符」，
 * 要在这一步说清，而不是后面点不到卡片。
 */
export async function loginUntilMfaPage(
  page: Page,
  user: Pick<LoginableUser, 'userName' | 'password'>,
  expected: '/mfa-required' | '/mfa-verified',
): Promise<void> {
  await page.goto('/auth')
  // 之后会进 default layout（driver.js 全屏引导无法关闭）—— 与 loginViaUI 同口径预置
  await markAppIntroSeen(page)

  await solveCapWidget(page, { appearTimeoutMs: 6_000 })
  const userName = page.locator(LOGIN_USERNAME_SELECTOR).first()
  await userName.waitFor({ state: 'visible', timeout: 30_000 })
  await userName.fill(user.userName)
  const password = page.locator(LOGIN_PASSWORD_SELECTOR).first()
  await password.fill(user.password)
  await password.press('Enter')

  await settlePostLoginCap(page)
  await page.waitForURL((url) => url.pathname === expected, { timeout: 40_000 })
}

/** 新设备 + 完整 UI 登录（CAP + MFA），返回已登录会话（设备已登记给清理 fixture） */
export async function openLoggedInDevice(
  browser: Browser,
  user: LoginableUser,
  totpSecret: string,
  options: { origin?: string } = {},
): Promise<DeviceSession> {
  const session = await openDevice(browser, '/auth', { origin: options.origin })
  await loginViaUI(session.page, {
    userName: user.userName,
    password: user.password,
    totpSecret,
  })
  session.deviceId = await resolveDeviceId(session.page)
  trackDevice(session.deviceId)
  return session
}

/**
 * 监听 socket.io 的服务端事件（机器证据）。
 *
 * 同时收两条腿：WebSocket 帧（升级完成后）与 `/socket/` 的 HTTP 长轮询响应
 * （engine.io 在 upgrade 之前 / 被代理挡住时会走 polling）。只按事件名包含判断，
 */
export function captureSocketFrames(page: Page): string[] {
  const frames: string[] = []

  page.on('websocket', (socket) => {
    socket.on('framereceived', (event) => {
      frames.push(
        typeof event.payload === 'string' ? event.payload : event.payload.toString('utf8'),
      )
    })
  })

  page.on('response', (response) => {
    if (!response.url().includes('/socket/')) {
      return
    }
    void response
      .text()
      .then((body) => {
        frames.push(body)
      })
      .catch(() => {})
  })

  return frames
}

/** socket.io 的命名空间连接确认帧（engine.io open 之后是 `40/<namespace>,{...}`） */
export async function waitForSocketConnected(frames: string[], timeoutMs = 30_000): Promise<void> {
  await waitForSocketEvent(
    frames,
    '40/',
    'socket 命名空间没有完成连接（login 后的 setupSocket 没跑 / 握手被拒）',
    timeoutMs,
  )
}

/**
 * 等某个 socket 事件出现在采集帧里（轮询，**带失败上下文**）。
 *
 * 超时错误里带：目标事件名、最近 20 条帧（截断）、页面 URL / CAP / 设备 id、最近 12 条
 * 业务响应 —— 与 `waitForEnvelope` 同一份取证口径（socket 故障的现场往往同时是
 */
export async function waitForSocketEvent(
  frames: string[],
  needle: string,
  what: string,
  timeoutMs = 20_000,
  page?: Page,
): Promise<string> {
  const started = Date.now()
  for (;;) {
    const hit = frames.find((frame) => frame.includes(needle))
    if (hit !== undefined) {
      return hit
    }
    if (Date.now() - started > timeoutMs) {
      const context =
        page === undefined
          ? ''
          : `\n${await describeFailureContext(page, snapshotRecentEnvelopes(12))}`
      const tail = frames
        .slice(-20)
        .map((frame) => `  ${frame.slice(0, 240)}`)
        .join('\n')
      throw new Error(
        `[e2e/journey] ${Math.round(timeoutMs / 1000)}s 内没等到 socket 事件 ${needle}（${what}）。` +
          `\n最近 ${Math.min(frames.length, 20)} 条 socket 帧：\n${tail === '' ? '  <一条都没有采集到 —— captureSocketFrames 是否在登录前挂上？>' : tail}${
            context
          }`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
