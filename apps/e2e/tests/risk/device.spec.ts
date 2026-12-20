/**
 * 设备 ID 全生命周期（本批重点）。
 *
 * 已核实的机制（写用例时以此为准，别再假设 XFF 决定设备身份）：
 * - 设备身份 = 服务端签发的 **signed cookie**：`POST /system/device/initial` 是唯一签发点
 *   （`d1_` + 32 hex）；全新 context（无 cookie）天然就是一台新设备；
 * - `X-Forwarded-For` 只决定 `req.realIp`（黑名单 / throttle / 失败登录 / 定位），
 *   不参与设备身份；
 * - 40605 自愈：cookie 丢了但 `localStorage.GEO_IP_DEVICE_ID` 还在（或行被删）⇒ 前端重打
 */
import type { Browser, BrowserContext, Page } from '@playwright/test'
import {
  loginDevice,
  newBrowserContext,
  openDevice,
  resolveDeviceId,
  trackDevice,
  uniqueLocalIp,
  waitForRegisteredDevice,
} from '../../lib/device-fixtures.ts'
import {
  backdateDeviceCreatedAt,
  findDeviceLocation,
  findDeviceRow,
  LOOPBACK_IP_PATTERN,
  withPg,
} from '../../lib/pg.ts'
import { WalnutProtocolClient } from '../../lib/protocol/client.ts'
import {
  AuthRoutes,
  ClientType,
  SystemEndpointRoutes,
  SystemRoutes,
  WalnutAdminConstAppResponseCode,
} from '../../lib/protocol/contract.ts'
import {
  deleteDeviceKeys,
  deviceCookieRenewKey,
  readRiskDevice,
  riskChallengeKeyPattern,
  riskDeviceKey,
  scanKeys,
  withRedis,
} from '../../lib/redis.ts'
import {
  CAP_WIDGET_SELECTOR,
  captureEnvelopes,
  LOGIN_USERNAME_SELECTOR,
  loginViaUI,
  navigateInApp,
  readDeviceCookie,
  readLocalDeviceId,
  waitForDeviceHealSettled,
  waitForEnvelope,
} from '../../lib/ui.ts'
import { DEVICE_COOKIE_NAME, readCredentials, WEB_ORIGIN } from '../../scripts/env.ts'
import { expect, test } from '../fixtures.ts'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/**
 * 建一个已登录的 root 协议客户端（自带设备 + TOTP 设备验证）；设备随即登记给清理 fixture。
 * `clientType` 缺省 admin-web；U18 的 victim 是 admin-web 浏览器，root 用 admin-desktop 以免
 * 默认 `onNewLogin=replace(same_client)` 把 victim 的会话替换掉（1e093606）。
 */
async function rootClient(
  options: { clientType?: (typeof ClientType)[keyof typeof ClientType] } = {},
): Promise<{ client: WalnutProtocolClient; deviceId: string }> {
  const credentials = readCredentials()
  const client = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
  await client.bootstrap()
  trackDevice(client.deviceId)
  await client.login(
    credentials.userName,
    credentials.password,
    options.clientType === undefined ? {} : { clientType: options.clientType },
  )
  await client.verifyTotpForDevice(credentials.totpSecret)
  return { client, deviceId: client.deviceId }
}

async function deviceRowUuid(deviceId: string): Promise<string> {
  return withPg(async (pg) => {
    const row = await findDeviceRow(pg, deviceId)
    if (row === null) {
      throw new Error(`[e2e] sys_device 没有 ${deviceId} 的行`)
    }
    return row.id
  })
}

interface SeededDevice {
  deviceId: string
  realIp: string
  context: BrowserContext
  page: Page
}

/** 清 pre-auth 评估缓存 + 已处理挑战标记：下一次加载按回填后的 created_at 重新评估 */
async function resetDeviceRiskState(deviceId: string): Promise<void> {
  await withRedis(async (redis) => {
    await redis.del(riskDeviceKey(deviceId))
    const keys = await scanKeys(redis, riskChallengeKeyPattern(deviceId))
    if (keys.length > 0) {
      await redis.del(keys)
    }
  })
}

/** 等 boot 的风险评估落定：登录表单或 CAP widget 可见（回填后 reload 用） */
async function waitForBootRiskSettled(page: Page): Promise<void> {
  const deadline = Date.now() + 40_000
  for (;;) {
    const loginVisible = await page
      .locator(LOGIN_USERNAME_SELECTOR)
      .first()
      .isVisible()
      .catch(() => false)
    const capVisible = await page
      .locator(CAP_WIDGET_SELECTOR)
      .first()
      .isVisible()
      .catch(() => false)
    if (loginVisible || capVisible) return
    if (Date.now() > deadline) {
      throw new Error(
        '[e2e] 回填 created_at 后 40s 内登录表单与 CAP widget 都没出现（boot 卡住？）',
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

/**
 * 预置一台**由浏览器自己登记**的设备（同 context，RSA 私钥将由它在 IndexedDB 生成并持有），
 * 回填 created_at 到 N 毫秒前、清掉该设备的风控评估缓存与挑战处理标记。
 * R2-B（435ba90d）起换钥要求旧私钥 proof：不能再把协议客户端的 DEVICE_ID cookie 搬进新
 * context（浏览器无旧私钥 → sign/initial 被拒）；之后 loginViaUI 在回填后完成 CAP+签名登录。
 */
async function seedLoggedInDevice(browser: Browser, msAgo: number): Promise<SeededDevice> {
  const realIp = uniqueLocalIp()
  const context = await newBrowserContext(browser, { realIp })
  const page = await context.newPage()

  try {
    await page.goto('/auth')
    // 只等设备登记完成（localStorage / DEVICE_ID cookie 就绪）：后续 bootstrap（CAP / 签名握手）
    // 由 loginViaUI 在**回填之后**的页面加载里完成，浏览器自己生成并持有 RSA 私钥（同 context
    // 的 IndexedDB），不会再出现「服务端要求旧钥 proof 而本机没有旧钥」的 sign 启动失败。
    const deviceId = await waitForRegisteredDevice(page)
    // 立刻登记：后面的断言失败时，清理 fixture 仍要能找到这台设备
    trackDevice(deviceId)

    await withPg(async (pg) => {
      await backdateDeviceCreatedAt(pg, deviceId, msAgo)
    })
    await resetDeviceRiskState(deviceId)

    // 回填后先加载一次并等 boot 的评估落定（CAP 或登录表单出现），再清第二次：把回填前
    // 已开始、回填后才写回的旧评估也丢掉；loginViaUI 的加载会从 DB 重新评估 → 因子确定。
    await page.goto('/auth')
    await waitForBootRiskSettled(page)
    await resetDeviceRiskState(deviceId)

    return { deviceId, realIp, context, page }
  } catch (error) {
    await context.close()
    throw error
  }
}

test.describe('设备 ID 生命周期', { tag: '@risk' }, () => {
  test('U1 新设备签发：initial → d1_+32hex、DEVICE_ID cookie、sys_device 行', async ({
    browser,
  }) => {
    const context = await newBrowserContext(browser)
    const page = await context.newPage()
    const pending = page.waitForResponse(
      (response) =>
        response.url().includes(SystemEndpointRoutes.DEVICE_INITIAL) &&
        response.request().method() === 'POST',
      { timeout: 30_000 },
    )

    await page.goto('/auth')
    const initialResponse = await pending
    const body = (await initialResponse.json()) as { code: number; data: { deviceId: string } }
    trackDevice(body.data.deviceId)

    expect(body.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(body.data.deviceId).toMatch(/^d1_[0-9a-f]{32}$/)

    // cookie：stage 形态无前缀（不是 __Host-/__Secure-），值带 `s:` 签名
    const cookie = await readDeviceCookie(context)
    expect(cookie, 'DEVICE_ID cookie 没落盘').not.toBeNull()
    const cookieDeviceId = decodeURIComponent(cookie!.value).startsWith('s:')
      ? decodeURIComponent(cookie!.value).slice(2).split('.')[0]
      : decodeURIComponent(cookie!.value).split('.')[0]
    expect(cookieDeviceId).toBe(body.data.deviceId)

    // localStorage 同源（存储层 100ms 防抖 + 500ms maxWait，用 poll 等它落盘）
    await expect.poll(() => readLocalDeviceId(page), { timeout: 10_000 }).toBe(body.data.deviceId)

    // 库里有一行，且是本地 IP（127.0.0.x 不走外网定位）
    await withPg(async (pg) => {
      const row = await findDeviceRow(pg, body.data.deviceId)
      expect(row).not.toBeNull()
      expect(row!.ip).toMatch(LOOPBACK_IP_PATTERN)
      expect(row!.active).toBe(true)
    })

    await context.close()
  })

  test(
    'U1b Phase0-5：非 local IP 的 initial 走真实定位（api.ip.sb）',
    { tag: '@network' },
    async () => {
      const client = new WalnutProtocolClient({ realIp: '1.1.1.1' })
      await client.bootstrap()
      trackDevice(client.deviceId)

      const details = await withPg(async (pg) => findDeviceLocation(pg, client.deviceId))

      expect(details?.ip).toBe('1.1.1.1')
      // 真实外网定位：country 不应是 LOCAL，经纬度应被写入
      expect(details?.country, '非 local IP 走了 getLocalLocation（定位链路没被调用）').not.toBe(
        'LOCAL',
      )
      expect(typeof details?.country).toBe('string')
      expect(typeof details?.latitude).toBe('number')
      expect(typeof details?.longitude).toBe('number')
    },
  )

  test('Phase0-4 静态代理保留 XFF：经 /api 带 XFF 的设备登记，realIp 被后端采用', async ({
    browser,
  }) => {
    // 用 127/8 的 local IP（与其它用例同一套 uniqueLocalIp，每台设备一个）⇒ 后端
    // `getLocationInfoFromFreeAPI` 先判 `isLocalhostIp`、直接返回 `getLocalLocation`，
    // **不发任何外网请求** —— 这条用例在离线环境里成立（起）。
    const xff = uniqueLocalIp()
    const context = await browser.newContext()
    const response = await context.request.post(
      `${WEB_ORIGIN}/api${SystemEndpointRoutes.DEVICE_INITIAL}`,
      {
        headers: { 'x-forwarded-for': xff },
        data: {
          deviceInfo: {},
          hardwareInfo: {},
          sr: { height: 800, width: 1280 },
          vp: { height: 800, width: 1280 },
          private: false,
        },
      },
    )
    expect(response.ok()).toBe(true)
    const body = (await response.json()) as { code: number; data: { deviceId: string } }
    expect(body.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    trackDevice(body.data.deviceId)

    // 证据 1：设备行 ip = XFF 指定的地址（代理没有把它改写成 127.0.0.1）
    await withPg(async (pg) => {
      const row = await findDeviceRow(pg, body.data.deviceId)
      expect(row?.ip, `XFF 在静态代理处丢了（后端 realIp 退化成 127.0.0.1，期望 ${xff}）`).toBe(xff)
    })

    // 证据 2：local IP 走的是本地定位分支（country = LOCAL），geo 查询没有被触发
    const location = await withPg(async (pg) => findDeviceLocation(pg, body.data.deviceId))
    expect(location?.country, 'local IP 没走 getLocalLocation（定位链路被触发了外网查询）').toBe(
      'LOCAL',
    )

    // 证据 3：风控的 rate 记账仍然发生（键按 normalizeIp 归一后的 127.0.0.1 记）
    await withRedis(async (redis) => {
      const keys = await scanKeys(redis, 'risk:rate:ip:127.0.0.1:*')
      expect(keys.length, '风控 rate 没有记账（键 risk:rate:ip:127.0.0.1:*）').toBeGreaterThan(0)
    })

    await context.close()
  })

  test('U8 40605 自愈：cookie 丢、localStorage 在 → initial + 重放，不跳 /not-allowed', async ({
    browser,
  }) => {
    const session = await loginDevice(browser)
    const oldDeviceId = session.deviceId

    // 只删 cookie，保住 localStorage（这正是 自愈链路的触发条件）
    await session.context.clearCookies({ name: DEVICE_COOKIE_NAME })

    const captured = captureEnvelopes(session.page)
    // 不 reload：这里验证的是**已挂载**会话的 40605 运行期自愈（重放原请求）；整页重载时
    // sign 步骤先失败 40667、由 bootstrap 的设备身份自愈处理（见 U8b）。
    await navigateInApp(session.page, SystemRoutes.USER)

    // 先出现 40605（DeviceGuard 拒绝）
    const rejected = await waitForEnvelope(
      captured.entries,
      (entry) => entry.code === WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED,
      40_000,
    )

    // 自动重打 initial（出现 40605 之后）
    const initialIndex = captured.entries.findIndex((entry) => entry === rejected)
    const healed = await waitForEnvelope(
      captured.entries,
      (entry) =>
        entry.url.includes(SystemEndpointRoutes.DEVICE_INITIAL) &&
        entry.code === WalnutAdminConstAppResponseCode.SUCCESS,
      30_000,
    )
    expect(captured.entries.indexOf(healed)).toBeGreaterThan(initialIndex)

    // 原请求被重放：新设备先吃 40116（DEVICE_NEW critical）⇒ 必须解 CAP；解掉后旧会话按
    // 设备绑定失效（重放最终 40101、续期 40102），应用 Signout 回 /auth。旧判据
    // `code !== 40605` 会把 40116 误判成成功。
    const { capSolved } = await waitForDeviceHealSettled(
      session.page,
      captured.entries,
      rejected.url,
    )
    expect(
      capSolved,
      '自愈产生的新设备应触发 CAP（DEVICE_NEW critical）——若未弹 cap-widget，检查 risk 配置是否被改',
    ).toBe(true)

    // 新设备没有旧设备的 AUTH:SESSIONS / RT：续期必然 40102，应用按设计回登录页
    await waitForEnvelope(
      captured.entries,
      (entry) =>
        entry.url.includes(`/api${AuthRoutes.REFRESH}`) &&
        entry.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      30_000,
    )
    await session.page.waitForURL((url) => url.pathname === '/auth', { timeout: 30_000 })

    const pathname = new URL(session.page.url()).pathname
    expect(pathname, `自愈后落到了 ${session.page.url()}`).toBe('/auth')
    expect(pathname, '自愈失败才会被踢到 /not-allowed').not.toBe('/not-allowed')

    // 新设备身份合法（cookie 被删 ⇒ initial 签发了新 id），库里也有行
    const newDeviceId = await resolveDeviceId(session.page)
    trackDevice(newDeviceId)
    expect(newDeviceId).toMatch(/^d1_[0-9a-f]{32}$/)
    expect(newDeviceId).not.toBe(oldDeviceId)
    await withPg(async (pg) => {
      expect(await findDeviceRow(pg, newDeviceId)).not.toBeNull()
    })

    captured.stop()
    await session.context.close()
  })

  test('U8b 启动期 stale device 自愈：cookie 丢、localStorage 在 → reload 不落 40667 错误屏', async ({
    browser,
  }) => {
    const session = await loginDevice(browser)
    const oldDeviceId = session.deviceId

    // 复现线上返回用户的陈旧状态：localStorage 仍有 deviceId，HttpOnly DEVICE_ID cookie 已失效。
    // 修复前：setupDeviceId 因本地有值早退 → setupSign 无 deviceId → RiskGuard fail-close 40667 →
    // 应用停在「应用启动失败 / 失败的步骤：sign」。
    await session.context.clearCookies({ name: DEVICE_COOKIE_NAME })
    await session.page.reload()

    await session.page.waitForURL((url) => url.pathname === '/auth', { timeout: 90_000 })
    await expect(
      session.page.getByText('应用启动失败'),
      'stale deviceId 启动应自愈，不应停在启动失败错误屏',
    ).toHaveCount(0)

    // 自愈后：新设备身份签发（cookie + localStorage 一致）、库里有行、旧 deviceId 不再复用。
    const newDeviceId = await resolveDeviceId(session.page)
    trackDevice(newDeviceId)
    expect(newDeviceId).toMatch(/^d1_[0-9a-f]{32}$/)
    expect(newDeviceId).not.toBe(oldDeviceId)
    await expect.poll(() => readLocalDeviceId(session.page), { timeout: 10_000 }).toBe(newDeviceId)
    const cookie = await readDeviceCookie(session.context)
    expect(cookie, '自愈后应重新拿到 DEVICE_ID cookie').not.toBeNull()
    await withPg(async (pg) => {
      expect(await findDeviceRow(pg, newDeviceId)).not.toBeNull()
    })

    await session.context.close()
  })

  test('U9 40605 自愈：cookie 与 sys_device 行都被删 → 重新签发合法设备', async ({ browser }) => {
    const session = await loginDevice(browser)
    const oldDeviceId = session.deviceId

    // 删行 + 删设备缓存 + 清 cookie
    await withPg(async (pg) => {
      await pg.query('DELETE FROM sys_device WHERE device_id = $1', [oldDeviceId])
    })
    await withRedis(async (redis) => {
      await deleteDeviceKeys(redis, oldDeviceId)
    })
    await session.context.clearCookies({ name: DEVICE_COOKIE_NAME })

    const captured = captureEnvelopes(session.page)
    // 同 U8：不 reload（blocking sign 会先 40667），在已挂载的应用里触发业务请求
    await navigateInApp(session.page, SystemRoutes.USER)

    const rejected = await waitForEnvelope(
      captured.entries,
      (entry) => entry.code === WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED,
      40_000,
    )
    await waitForEnvelope(
      captured.entries,
      (entry) =>
        entry.url.includes(SystemEndpointRoutes.DEVICE_INITIAL) &&
        entry.code === WalnutAdminConstAppResponseCode.SUCCESS,
      30_000,
    )

    // 同 U8：新设备触发 CAP，解掉之后旧会话按设备绑定失效（40101 → 续期 40102）并回 /auth
    const { capSolved } = await waitForDeviceHealSettled(
      session.page,
      captured.entries,
      rejected.url,
    )
    expect(
      capSolved,
      '自愈产生的新设备应触发 CAP（DEVICE_NEW critical）——若未弹 cap-widget，检查 risk 配置是否被改',
    ).toBe(true)

    await waitForEnvelope(
      captured.entries,
      (entry) =>
        entry.url.includes(`/api${AuthRoutes.REFRESH}`) &&
        entry.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      30_000,
    )
    await session.page.waitForURL((url) => url.pathname === '/auth', { timeout: 30_000 })

    const pathname = new URL(session.page.url()).pathname
    expect(pathname, `自愈后落到了 ${session.page.url()}`).toBe('/auth')
    expect(pathname, '自愈失败才会被踢到 /not-allowed').not.toBe('/not-allowed')

    const newDeviceId = await resolveDeviceId(session.page)
    trackDevice(newDeviceId)
    expect(newDeviceId).toMatch(/^d1_[0-9a-f]{32}$/)
    await withPg(async (pg) => {
      const row = await findDeviceRow(pg, newDeviceId)
      expect(row, '重签后库里没有新行').not.toBeNull()
      expect(row!.ip).toMatch(LOOPBACK_IP_PATTERN)
    })

    captured.stop()
    await session.context.close()
  })

  test('滑动续期：删 COOKIE_RENEW 闸后下一次响应重发 DEVICE_ID（maxAge 拉回 30 天）', async ({
    browser,
  }) => {
    const session = await openDevice(browser)
    const deviceId = session.deviceId

    // 先把页面挪走（about:blank）：留在 /auth 上时，应用的 monitor beacon 等后台请求会
    // 在「删闸」与「下一次请求」之间把闸重新写回去（setIfAbsent），续期就不会发生。
    await session.page.goto('about:blank')

    const before = await readDeviceCookie(session.context)
    expect(before).not.toBeNull()

    // 用协议客户端复用浏览器已持有的 DEVICE_ID（值原样，含 `s%3A` 编码），以真实协议触发
    // DeviceGuard。为什么不用 context.request：APIRequestContext **不共享浏览器 context 的
    // cookie**（实测拿到 40605 Unsupported Device），根本走不到续期判定。
    const client = new WalnutProtocolClient({ realIp: session.realIp })
    client.setCookie(DEVICE_COOKIE_NAME, before!.value)

    // 预热：device-guarded 请求写入续期闸（首次通过即 setIfAbsent）
    await client.rawFetch('GET', SystemEndpointRoutes.USER_ME_PROFILE)

    // 删掉闸 = 距上次续期已超过窗口（有效期 30 天的 80%）
    const gateExisted = await withRedis(async (redis) => {
      const value = await redis.get(deviceCookieRenewKey(deviceId))
      await redis.del(deviceCookieRenewKey(deviceId))
      return value !== null
    })
    expect(gateExisted, 'COOKIE_RENEW 闸没写入（续期逻辑没跑过？）').toBe(true)

    // 删闸之后的下一次 device-guarded 响应必须重发 DEVICE_ID，且 maxAge 拉满 30 天。
    // /system/user/me/profile 的 DeviceGuard 在 Sign/JWT 之前，所以即使随后被 40112 拒绝，
    // Set-Cookie 也已经写在响应上。
    const renewed = await client.rawFetch('GET', SystemEndpointRoutes.USER_ME_PROFILE)
    const renewedCookies = renewed.headers
      .getSetCookie()
      .filter((value) => value.startsWith(`${DEVICE_COOKIE_NAME}=`))
    expect(
      renewedCookies.length,
      '删掉续期闸后，下一次 device-guarded 响应没有重发 DEVICE_ID',
    ).toBeGreaterThan(0)

    const issued = renewedCookies[0]!
    // 有效期 = 30 天（WalnutAdminConstDeviceCookieMaxAge）：这是滑动续期真正刷新的东西
    expect(issued).toContain('Max-Age=2592000')
    const issuedValue = issued.split(';')[0]!.split('=').slice(1).join('=')
    // 设备身份不变：签名的值相同（签名是确定性的）——「轮换」的真实语义是**寿命刷新**
    expect(issuedValue).toBe(before!.value)
    const idOf = (value: string): string => {
      const decoded = decodeURIComponent(value)
      return decoded.startsWith('s:')
        ? (decoded.slice(2).split('.')[0] ?? '')
        : (decoded.split('.')[0] ?? '')
    }
    expect(idOf(issuedValue)).toBe(deviceId)

    // 行还在
    await withPg(async (pg) => {
      expect(await findDeviceRow(pg, deviceId)).not.toBeNull()
    })

    // 负对照：闸已存在时再打一次，不应重发 DEVICE_ID（证明「重发」确实由这个键控制）
    const control = await client.rawFetch('GET', SystemEndpointRoutes.USER_ME_PROFILE)
    const controlCookies = control.headers
      .getSetCookie()
      .filter((value) => value.startsWith(`${DEVICE_COOKIE_NAME}=`))
    expect(controlCookies, '续期闸存在时仍重发了 DEVICE_ID —— 滑动续期的判据失效').toHaveLength(0)

    await session.context.close()
  })

  test('封禁 / 锁定跳转：同一台 victim 先 ban 再 lock，分别 40607 / 40606', async ({ browser }) => {
    // 3 个敏感操作（ban / unban / lock）各走一次 TOTP step-up，时间步单调递增 ⇒ 可能各等 ~30s
    test.slow()
    const victim = await loginDevice(browser)
    const victimId = victim.deviceId
    const uuid = await deviceRowUuid(victimId)
    // victim 是 admin-web 的浏览器会话（同 admin 账号）；root 协议客户端走真实 admin-desktop 端声明，
    // 避免默认 onNewLogin=replace(same_client) 把 victim 的会话替换掉（1e093606）。
    const root = await rootClient({ clientType: ClientType.ADMIN_DESKTOP })
    const captured = captureEnvelopes(victim.page)

    try {
      // 两个阶段用 test.step 分段：合并的是登录（同一条 victim 设备），失败定位仍在具体阶段。
      await test.step('ban：40607 → /device-blocked（B2 专用设备页）', async () => {
        // device 动作端点挂 sensitive（ADMIN_CRITICAL）：真实 40119 → TOTP verify → 带票重放
        await root.client.rootWithStepUp('PATCH', `${SystemRoutes.DEVICE}/${uuid}/ban`)
        await victim.page.reload()

        const banned = await waitForEnvelope(
          captured.entries,
          (entry) => entry.code === WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_BANNED,
          40_000,
        )
        expect(banned.code).toBe(WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_BANNED)
        await victim.page.waitForURL((url) => url.pathname === '/device-blocked', {
          timeout: 30_000,
        })
        await expect(victim.page.getByTestId('device-status-result')).toBeVisible({
          timeout: 20_000,
        })
        // blocked 页只给退出 / 联系管理员：没有会循环的「重新检测」；设备号只显示脱敏值
        await expect(victim.page.getByTestId('device-retry')).toHaveCount(0)
        await expect(victim.page.getByTestId('device-logout')).toBeVisible()
        const maskedId =
          (await victim.page.getByTestId('device-id-masked').textContent())?.trim() ?? ''
        expect(maskedId, '设备页只应展示脱敏 deviceId（不得出现完整值）').not.toContain(victimId)

        await withPg(async (pg) => {
          const row = await findDeviceRow(pg, victimId)
          expect(row?.banned).toBe(true)
        })
      })

      await test.step('lock：解封后锁定，40606 → /device-locked（B2 专用设备页）', async () => {
        // DeviceGuard 的判定顺序是 banned 先于 locked：不先解封，锁定状态永远看不到 40606。
        await root.client.rootWithStepUp('PATCH', `${SystemRoutes.DEVICE}/${uuid}/unban`)
        await root.client.rootWithStepUp('PATCH', `${SystemRoutes.DEVICE}/${uuid}/lock`)
        // 不能 reload /not-allowed：那页只是按 query 渲染错误文案，不会发受设备守卫保护的请求，
        // 也就不会有新的 40606。回首页重新走一次应用引导，让受保护请求去撞 DeviceGuard。
        await victim.page.goto('/')

        const locked = await waitForEnvelope(
          captured.entries,
          (entry) => entry.code === WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_LOCKED,
          40_000,
        )
        expect(locked.code).toBe(WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_LOCKED)
        await victim.page.waitForURL((url) => url.pathname === '/device-locked', {
          timeout: 30_000,
        })
        await expect(victim.page.getByTestId('device-status-result')).toBeVisible({
          timeout: 20_000,
        })
        // locked 页：重新检测 + 退出登录 都可操作
        await expect(victim.page.getByTestId('device-retry')).toBeVisible()
        await expect(victim.page.getByTestId('device-logout')).toBeVisible()

        await withPg(async (pg) => {
          const row = await findDeviceRow(pg, victimId)
          expect(row?.locked).toBe(true)
          expect(row?.banned).toBe(false)
        })
      })
    } finally {
      captured.stop()
      await victim.context.close()
    }
  })

  test(
    '回填 created_at=1h → 重登触发 DEVICE_NEW critical 因子的 CAP',
    { tag: '@slow' },
    async ({ browser }) => {
      // 浏览器自身 bootstrap + 回填后一次 UI 登录（CAP PoW + TOTP），距 120s 默认上限余量不大
      test.slow()
      const seeded = await seedLoggedInDevice(browser, HOUR_MS)

      try {
        const page = seeded.page
        const result = await loginViaUI(page)
        expect(result.capSolved, 'DEVICE_NEW（1 小时内新设备）应触发 cap-widget').toBe(true)
        // 同一浏览器 context 的设备（RSA 私钥在其 IndexedDB 里）—— 若不是同一台，CAP 证明不了预置路径
        expect(await resolveDeviceId(page), 'UI 登录应沿用预置的同一台浏览器设备').toBe(
          seeded.deviceId,
        )

        const risk = await withRedis(async (redis) => readRiskDevice(redis, seeded.deviceId))
        expect(
          risk?.factors ?? [],
          `风险因子应含 DEVICE_NEW，实际 ${JSON.stringify(risk?.factors)}`,
        ).toContain('DEVICE_NEW')
      } finally {
        await seeded.context.close()
      }
    },
  )

  test(
    '回填 created_at=3d → 重登触发 DEVICE_RECENT critical 因子的 CAP',
    { tag: '@slow' },
    async ({ browser }) => {
      // 浏览器自身 bootstrap + 回填后一次 UI 登录（CAP PoW + TOTP），距 120s 默认上限余量不大
      test.slow()
      const seeded = await seedLoggedInDevice(browser, 3 * DAY_MS)

      try {
        const page = seeded.page
        const result = await loginViaUI(page)
        expect(result.capSolved, 'DEVICE_RECENT（3 天前设备）应触发 cap-widget').toBe(true)
        // 同一浏览器 context 的设备；若自愈成新设备会带 DEVICE_NEW，测不到 RECENT
        expect(await resolveDeviceId(page), 'UI 登录应沿用预置的同一台浏览器设备').toBe(
          seeded.deviceId,
        )

        const risk = await withRedis(async (redis) => readRiskDevice(redis, seeded.deviceId))
        expect(
          risk?.factors ?? [],
          `风险因子应含 DEVICE_RECENT，实际 ${JSON.stringify(risk?.factors)}`,
        ).toContain('DEVICE_RECENT')
      } finally {
        await seeded.context.close()
      }
    },
  )
})
