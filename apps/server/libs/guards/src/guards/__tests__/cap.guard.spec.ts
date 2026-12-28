import type { ExecutionContext } from '@nestjs/common'
import type { IWalnutAdminClientType } from '@walnut/contract'
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { WalnutAdminExceptionRiskUnavailable } from '@walnut-server/exceptions/base/406'
import {
  WalnutAdminExceptionCapInteractionRequired,
  WalnutAdminExceptionCapRefreshRequired,
  WalnutAdminExceptionYouAreBot,
} from '@walnut-server/exceptions/business/auth'
import { ClientType } from '@walnut/contract'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WalnutAdminConstDecoratorCapFreeKey } from '../cap.decorator'
import { WalnutAdminGuardCap } from '../cap.guard'

/**
 * CAP guard 的三条出口：
 * | 输入 | 出口 | 为什么 |
 * |------|------|--------|
 * | cookie 缺失 / 签名错 / 空串 | 40116 / 40117 | 凭据不成立，拿新的即可自愈 |
 * | 不是 cap.js token 形态 | 40111 | 本地可证的伪造/损坏凭据 |
 * | 形态合法但 `success:false` | 40116 / 40117 | 一次性 token 已消费/过期 |
 * | `validateToken` 抛异常 | 40116 / 40117 | 设施故障不能冤枉用户 |
 * 桩法：注入假的 SecurityCapService（`validateToken` vi.fn），避免模块级 mock 跨文件泄漏。
 */

let validateTokenMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  validateTokenMock = vi.fn()
})

interface CapGuardMocks {
  getCapTokenCache: ReturnType<typeof vi.fn>
  setCapTokenCache: ReturnType<typeof vi.fn>
  runWithLock: ReturnType<typeof vi.fn>
  markChallengeHandled: ReturnType<typeof vi.fn>
}

const COOKIE_DEVICE = `d1_${'a'.repeat(32)}`
const HEADER_DEVICE = `d1_${'b'.repeat(32)}`

function createGuard(options: { capFree?: boolean; nativePreAuth?: boolean } = {}): {
  guard: WalnutAdminGuardCap
  mocks: CapGuardMocks
} {
  const mocks: CapGuardMocks = {
    getCapTokenCache: vi.fn(async () => null),
    setCapTokenCache: vi.fn(async () => undefined),
    runWithLock: vi.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn()),
    markChallengeHandled: vi.fn(async () => undefined),
  }

  const metadata = new Map<symbol, boolean>([
    [WalnutAdminConstDecoratorCapFreeKey, options.capFree === true],
    [WalnutAdminConstDecoratorAuthMetadataKey.NATIVE_PREAUTH, options.nativePreAuth === true],
  ])

  const guard = new WalnutAdminGuardCap(
    {
      getAllAndOverride: (key: symbol) => metadata.get(key) ?? false,
    } as never,
    { runWithLock: mocks.runWithLock } as never,
    { getCapTokenCache: mocks.getCapTokenCache, setCapTokenCache: mocks.setCapTokenCache } as never,
    { markChallengeHandled: mocks.markChallengeHandled } as never,
    undefined,
    { validateToken: validateTokenMock } as never,
  )

  return { guard, mocks }
}

function createContext(shouldChallenge: boolean, capToken: unknown): ExecutionContext {
  const request = {
    isPostman: false,
    signedCookies: {
      [WalnutAdminConstCookieKeys.CAPJS_TOKEN]: capToken,
      [WalnutAdminConstCookieKeys.DEVICE_ID]: COOKIE_DEVICE,
    },
    risk: {
      comprehensive: {
        recommendation: { shouldChallenge, criticalFactors: [] },
      },
    },
  }

  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
    getHandler: () => function capGuardSpecHandler() {},
    getClass: () => class CapGuardSpecController {},
  } as unknown as ExecutionContext
}

/** cap.js 真实 token 形态：`<id>:<vertoken>`，两段 hex */
const WELL_FORMED_TOKEN = 'deadbeefcafe1234:cafebabedead5678'

async function caught(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  )
}

// `validateTokenMock` 每例重建（见文件头 beforeEach），调用历史因此天然从零开始；
// 这里不再需要「清上一条残留」的 mockReset —— restoreMocks 已在每个用例前还原 spy。

describe('cap guard：畸形 cookie 不再 500（review CAP-4）', () => {
  it('签名错的 false（cookie-parser 的坏签名出口）+ shouldChallenge=true ⇒ 40116，且不进缓存/哈希', async () => {
    const { guard, mocks } = createGuard()

    const error = await caught(guard.canActivate(createContext(true, false)))

    expect(error).toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)
    // 旧写法：isNil(false) === false ⇒ 继续 ⇒ 带着 boolean 去 createHash.update ⇒ 50000
    expect(mocks.getCapTokenCache).not.toHaveBeenCalled()
    expect(validateTokenMock).not.toHaveBeenCalled()
  })

  it('签名错的 false + shouldChallenge=false ⇒ 40117（与「缺失」同一语义）', async () => {
    const { guard, mocks } = createGuard()

    const error = await caught(guard.canActivate(createContext(false, false)))

    expect(error).toBeInstanceOf(WalnutAdminExceptionCapRefreshRequired)
    expect(mocks.getCapTokenCache).not.toHaveBeenCalled()
  })

  it('cookie 缺失（undefined）⇒ 40116 / 40117（既有语义不变）', async () => {
    const { guard } = createGuard()

    await expect(guard.canActivate(createContext(true, undefined))).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapInteractionRequired,
    )

    await expect(guard.canActivate(createContext(false, undefined))).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
  })

  it('空串 cookie 按缺失处理（不会拿空串去算指纹）', async () => {
    const { guard, mocks } = createGuard()

    const error = await caught(guard.canActivate(createContext(true, '')))

    expect(error).toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)
    expect(mocks.getCapTokenCache).not.toHaveBeenCalled()
  })
})

describe('cap guard：40111 真能抛出来（review CAP-6 / P3-31 死码修复）', () => {
  it('cookie 是字符串但不是 cap.js token 形态 ⇒ 40111 YouAreBot（旧写法给 40116）', async () => {
    const { guard } = createGuard()

    const error = await caught(guard.canActivate(createContext(true, 'not-a-capjs-token')))

    expect(error).toBeInstanceOf(WalnutAdminExceptionYouAreBot)
    // 旧代码这一条只能观察 40116（throw 被 performCapVerification 自己的 catch 吞掉）
    expect(error).not.toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)
    // 形态非法在本地就拒，不必打第三方
    expect(validateTokenMock).not.toHaveBeenCalled()
  })

  it('shouldChallenge=false 时形态非法仍是 40111（不是 refresh）', async () => {
    const { guard } = createGuard()

    const error = await caught(guard.canActivate(createContext(false, 'forged:value:with:extra')))

    expect(error).toBeInstanceOf(WalnutAdminExceptionYouAreBot)
  })
})

describe('cap guard：真验失败 / 设施故障仍是可自愈的 40116 / 40117', () => {
  it('shouldChallenge=true + success:false + 缓存 miss ⇒ 40116，且不写验证缓存', async () => {
    validateTokenMock.mockResolvedValue({ success: false })
    const { guard, mocks } = createGuard()

    const error = await caught(guard.canActivate(createContext(true, WELL_FORMED_TOKEN)))

    expect(error).toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)
    expect(error).not.toBeInstanceOf(WalnutAdminExceptionYouAreBot)

    expect(mocks.getCapTokenCache).toHaveBeenCalled()
    expect(validateTokenMock).toHaveBeenCalledWith(WELL_FORMED_TOKEN)
    expect(mocks.setCapTokenCache).not.toHaveBeenCalled()
  })

  it('shouldChallenge=false + success:false ⇒ 40117（策略降级仍拒，但可无感刷新自愈）', async () => {
    validateTokenMock.mockResolvedValue({ success: false })
    const { guard } = createGuard()

    await expect(guard.canActivate(createContext(false, WELL_FORMED_TOKEN))).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
  })

  it('validateToken 抛异常（.data 存储坏 / 只读 FS）⇒ 40116，不是 40111（不冤枉用户）', async () => {
    validateTokenMock.mockRejectedValue(new Error('ENOENT: .data/tokensList.json'))
    const { guard } = createGuard()

    const error = await caught(guard.canActivate(createContext(true, WELL_FORMED_TOKEN)))

    expect(error).toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)
    expect(error).not.toBeInstanceOf(WalnutAdminExceptionYouAreBot)
  })
})

describe('cap guard：通过路径', () => {
  it('缓存命中 ⇒ 直接放行，不再问 cap.js', async () => {
    const { guard, mocks } = createGuard()
    mocks.getCapTokenCache.mockResolvedValue(true)

    await expect(guard.canActivate(createContext(true, WELL_FORMED_TOKEN))).resolves.toBe(true)
    expect(validateTokenMock).not.toHaveBeenCalled()
  })

  it('缓存 miss + 真验通过 ⇒ 写验证缓存并放行', async () => {
    validateTokenMock.mockResolvedValue({ success: true })
    const { guard, mocks } = createGuard()

    await expect(guard.canActivate(createContext(true, WELL_FORMED_TOKEN))).resolves.toBe(true)

    expect(mocks.setCapTokenCache).toHaveBeenCalledWith(COOKIE_DEVICE, WELL_FORMED_TOKEN)
  })
})

describe('cap guard：Risk 没留下 decision 时按端点分级（批次 8 / B2，守卫链第三腿）', () => {
  function contextWithoutRisk(method: string, path: string) {
    const request = {
      isPostman: false,
      method,
      path,
      signedCookies: {
        [WalnutAdminConstCookieKeys.CAPJS_TOKEN]: WELL_FORMED_TOKEN,
        [WalnutAdminConstCookieKeys.DEVICE_ID]: COOKIE_DEVICE,
      },
    }

    return {
      request,
      context: {
        switchToHttp: () => ({
          getRequest: () => request,
        }),
        getHandler: () => function capGuardSpecHandler() {},
        getClass: () => class CapGuardSpecController {},
      } as unknown as ExecutionContext,
    }
  }

  it('敏感端点（POST /auth/otp/verify）没有 risk decision ⇒ 40667，不再「allowing request」', async () => {
    const { guard } = createGuard()
    const { context } = contextWithoutRisk('POST', '/w/v1/auth/otp/verify')

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionRiskUnavailable,
    )
    // 旧实现 return true ⇒ 无人机验证也能过（负对照）
    expect(validateTokenMock).not.toHaveBeenCalled()
  })

  it('非敏感端点没有 risk decision ⇒ 放行 + riskDegraded = risk-recommendation-missing', async () => {
    const { guard } = createGuard()
    const { context, request } = contextWithoutRisk('GET', '/w/v1/system/locale/message/zh_CN')

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(request).toMatchObject({ riskDegraded: 'risk-recommendation-missing' })
  })
})

describe('cap guard：匿名请求不能靠自报 clientType 关闭 CAP（P1 安全复审）', () => {
  function createGuardWithPolicy() {
    const resolveByClientType = vi.fn(async (clientType: string) => ({
      clientType,
      allowConcurrent: true,
      shareToken: false,
      maxSessions: 5,
      onNewLogin: 'reject',
      replaceScope: 'same_client',
      absoluteTtlSeconds: null,
      // 关键：admin-desktop 档位 requireCap=false；admin-web 档位 requireCap=true
      requireDevice: true,
      requireSign: true,
      requireCap: clientType !== ClientType.ADMIN_DESKTOP,
      requireMfa: false,
      status: true,
    }))

    const resolveWithMeta = vi.fn(async (clientType: string) => ({
      policy: await resolveByClientType(clientType),
      readFailed: false,
      source: 'default',
      version: 0,
    }))

    const policy = new AuthPolicyService(undefined, {
      resolveByClientType,
      resolveWithMeta,
    } as never)

    const guard = new WalnutAdminGuardCap(
      { getAllAndOverride: () => false } as never,
      {
        runWithLock: vi.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn()),
      } as never,
      {
        getCapTokenCache: vi.fn(async () => null),
        setCapTokenCache: vi.fn(async () => undefined),
      } as never,
      { markChallengeHandled: vi.fn(async () => undefined) } as never,
      policy,
      { validateToken: validateTokenMock } as never,
    )

    return { guard, resolveByClientType, resolveWithMeta }
  }

  it('伪造 x-client-type: admin-desktop 的匿名 login/otp 请求仍按 admin-web 档位被 CAP 拦截（40116）', async () => {
    const { guard, resolveWithMeta } = createGuardWithPolicy()

    const request = {
      isPostman: false,
      method: 'POST',
      path: '/w/v1/auth/otp/verify',
      // 未登录：没有 request.user / AT ct
      headers: { 'x-client-type': ClientType.ADMIN_DESKTOP },
      body: { clientType: ClientType.ADMIN_DESKTOP },
      query: {},
      signedCookies: {},
      risk: {
        comprehensive: {
          recommendation: { shouldChallenge: true, criticalFactors: [] },
        },
      },
    }

    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => function capGuardSpecHandler() {},
      getClass: () => class CapGuardSpecController {},
    } as unknown as ExecutionContext

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapInteractionRequired,
    )

    // 档位解析必须用默认端，而不是攻击者自报的 admin-desktop
    expect(resolveWithMeta).toHaveBeenCalledExactlyOnceWith(ClientType.ADMIN_WEB)
  })
})

describe('cap guard：设备来源（统一 helper · 浏览器 cookie-only / 原生 header）', () => {
  function createDeviceContext(options: {
    shouldChallenge?: boolean
    capToken?: unknown
    deviceCookie?: unknown
    headers?: Record<string, unknown>
    user?: unknown
    declaration?: { clientType: IWalnutAdminClientType | null; valid?: boolean } | null
    auth?: Record<string, unknown> | null
  }): ExecutionContext {
    const signedCookies: Record<string, unknown> = {}

    if ('capToken' in options) {
      signedCookies[WalnutAdminConstCookieKeys.CAPJS_TOKEN] = options.capToken
    } else {
      signedCookies[WalnutAdminConstCookieKeys.CAPJS_TOKEN] = WELL_FORMED_TOKEN
    }

    if ('deviceCookie' in options) {
      signedCookies[WalnutAdminConstCookieKeys.DEVICE_ID] = options.deviceCookie
    }

    const request: Record<string, unknown> = {
      isPostman: false,
      method: 'GET',
      path: '/v1/auth/permissions',
      signedCookies,
      headers: options.headers ?? {},
      user: options.user,
      risk: {
        comprehensive: {
          recommendation: {
            shouldChallenge: options.shouldChallenge ?? true,
            criticalFactors: [],
          },
        },
      },
    }

    if (options.auth !== undefined) {
      request.auth = options.auth
    } else if (options.declaration !== undefined) {
      request.auth = { declaration: options.declaration }
    }

    return {
      switchToHttp: () => ({
        getRequest: () => request,
      }),
      getHandler: () => function capGuardDeviceSpecHandler() {},
      getClass: () => class CapGuardDeviceSpecController {},
    } as unknown as ExecutionContext
  }

  it('浏览器已登录（AT ct=admin-web）签名 cookie 解析设备，cookie 优先于裸 header', async () => {
    validateTokenMock.mockResolvedValue({ success: true })
    const { guard, mocks } = createGuard()

    await expect(
      guard.canActivate(
        createDeviceContext({
          deviceCookie: COOKIE_DEVICE,
          headers: { 'x-device-id': HEADER_DEVICE },
          user: { userId: 'u1', ct: ClientType.ADMIN_WEB },
          auth: { device: { deviceId: HEADER_DEVICE, source: 'header', verified: true } },
        }),
      ),
    ).resolves.toBe(true)

    expect(mocks.getCapTokenCache).toHaveBeenCalledWith(COOKIE_DEVICE, WELL_FORMED_TOKEN)
    expect(mocks.setCapTokenCache).toHaveBeenCalledWith(COOKIE_DEVICE, WELL_FORMED_TOKEN)
  })

  it('浏览器仅带裸 x-device-id header（无签名 cookie）→ header 被忽略，不命中以 header 设备为键的缓存', async () => {
    validateTokenMock.mockResolvedValue({ success: false })
    const { guard, mocks } = createGuard()

    const error = await caught(
      guard.canActivate(
        createDeviceContext({
          headers: { 'x-device-id': HEADER_DEVICE },
          user: { userId: 'u1', ct: ClientType.ADMIN_WEB },
          auth: { device: { deviceId: HEADER_DEVICE, source: 'header', verified: true } },
        }),
      ),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)
    expect(mocks.getCapTokenCache).toHaveBeenCalledWith(undefined, WELL_FORMED_TOKEN)
    expect(mocks.getCapTokenCache).not.toHaveBeenCalledWith(HEADER_DEVICE, WELL_FORMED_TOKEN)
    expect(mocks.setCapTokenCache).not.toHaveBeenCalled()
  })

  it('匿名请求（未登录、未声明端）带裸 header → 默认浏览器通道忽略 header', async () => {
    validateTokenMock.mockResolvedValue({ success: false })
    const { guard, mocks } = createGuard()

    await expect(
      guard.canActivate(
        createDeviceContext({
          shouldChallenge: true,
          headers: { 'x-device-id': HEADER_DEVICE },
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)

    expect(mocks.getCapTokenCache).toHaveBeenCalledWith(undefined, WELL_FORMED_TOKEN)
    expect(mocks.setCapTokenCache).not.toHaveBeenCalled()
  })

  it('浏览器签名错 cookie（false）+ 裸 header → header 被忽略，cookie 归一为 undefined（CAP-9）', async () => {
    validateTokenMock.mockResolvedValue({ success: true })
    const { guard, mocks } = createGuard()

    await expect(
      guard.canActivate(
        createDeviceContext({
          deviceCookie: false,
          headers: { 'x-device-id': HEADER_DEVICE },
          user: { userId: 'u1', ct: ClientType.ADMIN_WEB },
          auth: { device: { deviceId: HEADER_DEVICE, source: 'header', verified: true } },
        }),
      ),
    ).resolves.toBe(true)

    expect(mocks.getCapTokenCache).toHaveBeenCalledWith(undefined, WELL_FORMED_TOKEN)
    expect(mocks.getCapTokenCache).not.toHaveBeenCalledWith(false, WELL_FORMED_TOKEN)
    expect(mocks.getCapTokenCache).not.toHaveBeenCalledWith(HEADER_DEVICE, WELL_FORMED_TOKEN)
  })

  it.each([ClientType.MINIAPP, ClientType.MOBILE_APP] as const)(
    '原生端已登录（AT ct=%s）仅带 x-device-id header → 用 header 设备校验 CAP',
    async (clientType) => {
      validateTokenMock.mockResolvedValue({ success: true })
      const { guard, mocks } = createGuard()

      await expect(
        guard.canActivate(
          createDeviceContext({
            headers: { 'x-device-id': HEADER_DEVICE },
            user: { userId: 'u1', ct: clientType },
            auth: { device: { deviceId: HEADER_DEVICE, source: 'header', verified: true } },
          }),
        ),
      ).resolves.toBe(true)

      expect(mocks.getCapTokenCache).toHaveBeenCalledWith(HEADER_DEVICE, WELL_FORMED_TOKEN)
      expect(mocks.setCapTokenCache).toHaveBeenCalledWith(HEADER_DEVICE, WELL_FORMED_TOKEN)
    },
  )

  it('原生端预认证：仅自报声明 miniapp 不足以放行 header（无端点事实/设备事实）', async () => {
    validateTokenMock.mockResolvedValue({ success: false })
    const { guard, mocks } = createGuard()

    await expect(
      guard.canActivate(
        createDeviceContext({
          headers: { 'x-device-id': HEADER_DEVICE },
          declaration: { clientType: ClientType.MINIAPP, valid: true },
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)

    expect(mocks.getCapTokenCache).toHaveBeenCalledWith(undefined, WELL_FORMED_TOKEN)
    expect(mocks.setCapTokenCache).not.toHaveBeenCalled()
  })

  it('原生端预认证：@NativePreAuth 端点事实 + DeviceGuard verified 设备事实 → 接受 header', async () => {
    validateTokenMock.mockResolvedValue({ success: true })
    const { guard, mocks } = createGuard({ nativePreAuth: true })

    await expect(
      guard.canActivate(
        createDeviceContext({
          headers: { 'x-device-id': HEADER_DEVICE },
          auth: { device: { deviceId: HEADER_DEVICE, source: 'header', verified: true } },
        }),
      ),
    ).resolves.toBe(true)

    expect(mocks.setCapTokenCache).toHaveBeenCalledWith(HEADER_DEVICE, WELL_FORMED_TOKEN)
  })

  it('原生端预认证：有端点事实但 auth 上下文缺失 → header fail-closed', async () => {
    validateTokenMock.mockResolvedValue({ success: false })
    const { guard, mocks } = createGuard({ nativePreAuth: true })

    await expect(
      guard.canActivate(
        createDeviceContext({
          headers: { 'x-device-id': HEADER_DEVICE },
          declaration: { clientType: ClientType.MINIAPP, valid: true },
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)

    expect(mocks.getCapTokenCache).toHaveBeenCalledWith(undefined, WELL_FORMED_TOKEN)
    expect(mocks.setCapTokenCache).not.toHaveBeenCalled()
  })

  it('原生端声明无效 → 裸 header 被忽略', async () => {
    validateTokenMock.mockResolvedValue({ success: false })
    const { guard, mocks } = createGuard()

    await expect(
      guard.canActivate(
        createDeviceContext({
          headers: { 'x-device-id': HEADER_DEVICE },
          declaration: { clientType: ClientType.MINIAPP, valid: false },
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)

    expect(mocks.getCapTokenCache).toHaveBeenCalledWith(undefined, WELL_FORMED_TOKEN)
    expect(mocks.setCapTokenCache).not.toHaveBeenCalled()
  })

  it('原生端签名 cookie 优先于 header；坏签名 cookie（false）回落 header', async () => {
    const cookieFirst = createGuard()
    validateTokenMock.mockResolvedValue({ success: true })

    await expect(
      cookieFirst.guard.canActivate(
        createDeviceContext({
          deviceCookie: COOKIE_DEVICE,
          headers: { 'x-device-id': HEADER_DEVICE },
          user: { userId: 'u1', ct: ClientType.MINIAPP },
          auth: { device: { deviceId: HEADER_DEVICE, source: 'header', verified: true } },
        }),
      ),
    ).resolves.toBe(true)
    expect(cookieFirst.mocks.setCapTokenCache).toHaveBeenCalledWith(
      COOKIE_DEVICE,
      WELL_FORMED_TOKEN,
    )

    const badCookie = createGuard()
    validateTokenMock.mockResolvedValue({ success: true })

    await expect(
      badCookie.guard.canActivate(
        createDeviceContext({
          deviceCookie: false,
          headers: { 'x-device-id': HEADER_DEVICE },
          user: { userId: 'u1', ct: ClientType.MOBILE_APP },
          auth: { device: { deviceId: HEADER_DEVICE, source: 'header', verified: true } },
        }),
      ),
    ).resolves.toBe(true)
    expect(badCookie.mocks.setCapTokenCache).toHaveBeenCalledWith(HEADER_DEVICE, WELL_FORMED_TOKEN)
  })

  it('原生端带 header 也不豁免 CAP token 闸：缺 token ⇒ 40116', async () => {
    const { guard, mocks } = createGuard()

    const error = await caught(
      guard.canActivate(
        createDeviceContext({
          capToken: undefined,
          shouldChallenge: true,
          headers: { 'x-device-id': HEADER_DEVICE },
          user: { userId: 'u1', ct: ClientType.MINIAPP },
          auth: { device: { deviceId: HEADER_DEVICE, source: 'header', verified: true } },
        }),
      ),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)
    expect(mocks.getCapTokenCache).not.toHaveBeenCalled()
  })

  it('缺失设备身份：CAP token 仍走校验（传 undefined 给服务，不再强转字面量 "undefined"）', async () => {
    validateTokenMock.mockResolvedValue({ success: false })
    const { guard, mocks } = createGuard()

    const error = await caught(guard.canActivate(createDeviceContext({ shouldChallenge: true })))

    expect(error).toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)
    expect(mocks.getCapTokenCache).toHaveBeenCalledWith(undefined, WELL_FORMED_TOKEN)
    expect(mocks.getCapTokenCache).not.toHaveBeenCalledWith('undefined', WELL_FORMED_TOKEN)
    expect(mocks.setCapTokenCache).not.toHaveBeenCalled()
    expect(validateTokenMock).toHaveBeenCalledWith(WELL_FORMED_TOKEN)
  })
})

describe('cap guard：cookie-first + X-Cap-Token header 回落（ADR 0044）', () => {
  function mobileAuth(declarationClientType: IWalnutAdminClientType = ClientType.MOBILE_APP) {
    return {
      declaration: { clientType: declarationClientType, valid: true },
      device: { deviceId: HEADER_DEVICE, source: 'header', verified: true },
    }
  }

  function contextFor(options: {
    capToken?: unknown
    headerToken?: string
    headersExtra?: Record<string, unknown>
    user?: Record<string, unknown>
    auth?: Record<string, unknown> | null
    shouldChallenge?: boolean
    headers?: Record<string, unknown>
  }): ExecutionContext {
    const signedCookies: Record<string, unknown> = {}
    if ('capToken' in options) {
      signedCookies[WalnutAdminConstCookieKeys.CAPJS_TOKEN] = options.capToken
    }
    const request: Record<string, unknown> = {
      isPostman: false,
      method: 'GET',
      path: '/v1/auth/permissions',
      signedCookies,
      headers: options.headers ?? {
        'x-device-id': HEADER_DEVICE,
        ...(options.headerToken === undefined ? {} : { 'x-cap-token': options.headerToken }),
        ...options.headersExtra,
      },
      user: options.user,
      risk: {
        comprehensive: {
          recommendation: {
            shouldChallenge: options.shouldChallenge ?? true,
            criticalFactors: [],
          },
        },
      },
    }
    if (options.auth !== undefined) {
      request.auth = options.auth
    }
    return {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => function capGuardHeaderSpecHandler() {},
      getClass: () => class capGuardHeaderSpecController {},
    } as unknown as ExecutionContext
  }

  function headerContext(options: {
    capToken?: unknown
    headerToken?: string
    headersExtra?: Record<string, unknown>
    user?: Record<string, unknown>
    declarationClientType?: IWalnutAdminClientType
    auth?: Record<string, unknown> | null
  }): ExecutionContext {
    return contextFor({
      capToken: options.capToken,
      headers: {
        'x-device-id': HEADER_DEVICE,
        ...(options.headerToken === undefined ? {} : { 'x-cap-token': options.headerToken }),
        ...options.headersExtra,
      },
      user: options.user,
      auth:
        options.auth === undefined
          ? mobileAuth(options.declarationClientType ?? ClientType.MOBILE_APP)
          : options.auth,
    })
  }

  it('post-auth mobile-app：无 cookie 时回落 X-Cap-Token，仍走真验 / 设备缓存', async () => {
    validateTokenMock.mockResolvedValue({ success: true })
    const { guard, mocks } = createGuard()

    await expect(
      guard.canActivate(
        headerContext({
          capToken: undefined,
          headerToken: WELL_FORMED_TOKEN,
          user: { userId: 'u1', ct: ClientType.MOBILE_APP },
        }),
      ),
    ).resolves.toBe(true)

    expect(validateTokenMock).toHaveBeenCalledWith(WELL_FORMED_TOKEN)
    expect(mocks.getCapTokenCache).toHaveBeenCalledWith(HEADER_DEVICE, WELL_FORMED_TOKEN)
    expect(mocks.setCapTokenCache).toHaveBeenCalledWith(HEADER_DEVICE, WELL_FORMED_TOKEN)
  })

  it('pre-auth mobile-app（无 AT）：@NativePreAuth + verified header 设备接受 X-Cap-Token', async () => {
    validateTokenMock.mockResolvedValue({ success: true })
    const { guard, mocks } = createGuard({ nativePreAuth: true })

    await expect(
      guard.canActivate(headerContext({ capToken: undefined, headerToken: WELL_FORMED_TOKEN })),
    ).resolves.toBe(true)

    expect(mocks.setCapTokenCache).toHaveBeenCalledWith(HEADER_DEVICE, WELL_FORMED_TOKEN)
  })

  it('cookie 优先：cookie 与 header 同时提供时只用 cookie（即使 header 畸形）', async () => {
    validateTokenMock.mockResolvedValue({ success: true })
    const { guard, mocks } = createGuard()

    await expect(
      guard.canActivate(
        headerContext({
          capToken: WELL_FORMED_TOKEN,
          headerToken: 'not-a-capjs-token',
          user: { userId: 'u1', ct: ClientType.MOBILE_APP },
        }),
      ),
    ).resolves.toBe(true)

    expect(validateTokenMock).toHaveBeenCalledWith(WELL_FORMED_TOKEN)
    expect(mocks.getCapTokenCache).toHaveBeenCalledWith(HEADER_DEVICE, WELL_FORMED_TOKEN)
  })

  it('坏签名 cookie（false）视同缺失 → 回落 X-Cap-Token', async () => {
    validateTokenMock.mockResolvedValue({ success: true })
    const { guard, mocks } = createGuard()

    await expect(
      guard.canActivate(
        headerContext({
          capToken: false,
          headerToken: WELL_FORMED_TOKEN,
          user: { userId: 'u1', ct: ClientType.MOBILE_APP },
        }),
      ),
    ).resolves.toBe(true)

    expect(mocks.setCapTokenCache).toHaveBeenCalledWith(HEADER_DEVICE, WELL_FORMED_TOKEN)
  })

  it('畸形 X-Cap-Token → 40111（本地可证；不打 cap.js）', async () => {
    const { guard } = createGuard()

    const error = await caught(
      guard.canActivate(
        headerContext({
          capToken: undefined,
          headerToken: 'not-a-capjs-token',
          user: { userId: 'u1', ct: ClientType.MOBILE_APP },
        }),
      ),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionYouAreBot)
    expect(validateTokenMock).not.toHaveBeenCalled()
  })

  it('cookie / header 都缺失 → 40116 / 40117 语义不变', async () => {
    const { guard } = createGuard()

    await expect(
      guard.canActivate(
        headerContext({
          capToken: undefined,
          headerToken: undefined,
          user: { userId: 'u1', ct: ClientType.MOBILE_APP },
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)

    const noChallenge = createGuard()
    await expect(
      noChallenge.guard.canActivate(
        contextFor({
          capToken: undefined,
          shouldChallenge: false,
          headers: { 'x-device-id': HEADER_DEVICE },
          user: { userId: 'u1', ct: ClientType.MOBILE_APP },
          auth: mobileAuth(),
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionCapRefreshRequired)
  })

  it('设备门控：pre-auth 缺 @NativePreAuth / 设备未验证 → header 回落不生效（40116）', async () => {
    const noEndpointFact = createGuard()
    await expect(
      noEndpointFact.guard.canActivate(
        headerContext({
          capToken: undefined,
          headerToken: WELL_FORMED_TOKEN,
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)

    const unverifiedDevice = createGuard({ nativePreAuth: true })
    await expect(
      unverifiedDevice.guard.canActivate(
        contextFor({
          capToken: undefined,
          shouldChallenge: true,
          headers: { 'x-device-id': HEADER_DEVICE, 'x-cap-token': WELL_FORMED_TOKEN },
          auth: {
            declaration: { clientType: ClientType.MOBILE_APP, valid: true },
            device: { deviceId: HEADER_DEVICE, source: 'header', verified: false },
          },
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)
    expect(validateTokenMock).not.toHaveBeenCalled()
  })

  it('设备门控：post-auth mobile-app 无可信设备 → 忽略 header（40116）', async () => {
    const { guard } = createGuard()

    await expect(
      guard.canActivate(
        contextFor({
          capToken: undefined,
          shouldChallenge: true,
          headers: { 'x-cap-token': WELL_FORMED_TOKEN },
          user: { userId: 'u1', ct: ClientType.MOBILE_APP },
          // 无 auth 上下文 → resolveGuardDeviceId fail-closed
          auth: null,
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)
    expect(validateTokenMock).not.toHaveBeenCalled()
  })

  it('载体能力门控：miniapp（cap-wx）pre-auth 声明 + 设备可信时接受 X-Cap-Token', async () => {
    validateTokenMock.mockResolvedValue({ success: true })
    const { guard, mocks } = createGuard({ nativePreAuth: true })

    await expect(
      guard.canActivate(
        headerContext({
          capToken: undefined,
          headerToken: WELL_FORMED_TOKEN,
          declarationClientType: ClientType.MINIAPP,
        }),
      ),
    ).resolves.toBe(true)

    expect(validateTokenMock).toHaveBeenCalledWith(WELL_FORMED_TOKEN)
    expect(mocks.setCapTokenCache).toHaveBeenCalledWith(HEADER_DEVICE, WELL_FORMED_TOKEN)
  })

  it('载体能力门控：miniapp（cap-wx）post-auth AT ct + 设备可信时接受 X-Cap-Token', async () => {
    validateTokenMock.mockResolvedValue({ success: true })
    const { guard, mocks } = createGuard()

    await expect(
      guard.canActivate(
        headerContext({
          capToken: undefined,
          headerToken: WELL_FORMED_TOKEN,
          user: { userId: 'u1', ct: ClientType.MINIAPP },
          declarationClientType: ClientType.MINIAPP,
        }),
      ),
    ).resolves.toBe(true)

    expect(validateTokenMock).toHaveBeenCalledWith(WELL_FORMED_TOKEN)
    expect(mocks.setCapTokenCache).toHaveBeenCalledWith(HEADER_DEVICE, WELL_FORMED_TOKEN)
  })
})

describe('cap guard：Public optional + 非 CapFree 的登录页触发组合（preference/read 现状）', () => {
  const PREFERENCE_PATH = '/w/v1/system/user/preference/read'

  /**
   * 锁住 `GET /system/user/preference/read` 的现有组合语义（不重新实现）：
   * `@Public({ auth: 'optional' })` + 无 `@CapFree`，使用真实 `AuthPolicyService`；
   * `shouldChallenge` 决定 40116/40117；无 recommendation 且非敏感 → fail-open + `riskDegraded`。
   */
  function createPreferenceGuard() {
    const resolveByClientType = vi.fn(async (clientType: string) => ({
      clientType,
      allowConcurrent: true,
      shareToken: false,
      maxSessions: 5,
      onNewLogin: 'reject',
      replaceScope: 'same_client',
      absoluteTtlSeconds: null,
      requireDevice: true,
      requireSign: true,
      requireCap: true,
      requireMfa: false,
      status: true,
    }))
    const resolveWithMeta = vi.fn(async (clientType: string) => ({
      policy: await resolveByClientType(clientType),
      readFailed: false,
      source: 'default',
      version: 0,
    }))
    const policy = new AuthPolicyService(undefined, {
      resolveByClientType,
      resolveWithMeta,
    } as never)
    const metadata = new Map<symbol, unknown>([
      [WalnutAdminConstDecoratorCapFreeKey, false],
      [
        WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC,
        { reason: 'cap.guard.spec: public optional endpoint', auth: 'optional' },
      ],
    ])
    const guard = new WalnutAdminGuardCap(
      { getAllAndOverride: (key: symbol) => metadata.get(key) ?? false } as never,
      {
        runWithLock: vi.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn()),
      } as never,
      {
        getCapTokenCache: vi.fn(async () => null),
        setCapTokenCache: vi.fn(async () => undefined),
      } as never,
      { markChallengeHandled: vi.fn(async () => undefined) } as never,
      policy,
      { validateToken: validateTokenMock } as never,
    )

    return { guard, resolveWithMeta }
  }

  function preferenceContext(recommendation: 'challenge' | 'refresh' | 'none'): {
    context: ExecutionContext
    request: Record<string, unknown>
  } {
    const request: Record<string, unknown> = {
      isPostman: false,
      method: 'GET',
      path: PREFERENCE_PATH,
      headers: {},
      signedCookies: {
        [WalnutAdminConstCookieKeys.DEVICE_ID]: COOKIE_DEVICE,
      },
    }

    if (recommendation !== 'none') {
      request.risk = {
        comprehensive: {
          recommendation: {
            shouldChallenge: recommendation === 'challenge',
            criticalFactors: [],
          },
        },
      }
    }

    const context = {
      switchToHttp: () => ({
        getRequest: () => request,
      }),
      getHandler: () => function capGuardSpecHandler() {},
      getClass: () => class CapGuardSpecController {},
    } as unknown as ExecutionContext

    return { context, request }
  }

  it('shouldChallenge=true 且缺 CAP token ⇒ 40116（登录页弹 CAP 的现状出口）', async () => {
    const { guard, resolveWithMeta } = createPreferenceGuard()

    const error = await caught(guard.canActivate(preferenceContext('challenge').context))

    expect(error).toBeInstanceOf(WalnutAdminExceptionCapInteractionRequired)
    expect((error as { getResponse: () => { errCode?: number } }).getResponse().errCode).toBe(40116)
    expect(validateTokenMock).not.toHaveBeenCalled()
    // Public optional 不改变匿名请求的档位判定：仍按默认 admin-web 读策略
    expect(resolveWithMeta).toHaveBeenCalledWith(ClientType.ADMIN_WEB)
  })

  it('shouldChallenge=false 且缺 CAP token ⇒ 40117（仍是 CAP 要求，不是放行）', async () => {
    const { guard } = createPreferenceGuard()

    const error = await caught(guard.canActivate(preferenceContext('refresh').context))

    expect(error).toBeInstanceOf(WalnutAdminExceptionCapRefreshRequired)
    expect((error as { getResponse: () => { errCode?: number } }).getResponse().errCode).toBe(40117)
    expect(validateTokenMock).not.toHaveBeenCalled()
  })

  it('无 recommendation（Risk 未评估）且端点非敏感 ⇒ fail-open + riskDegraded，不要求 CAP', async () => {
    const { guard } = createPreferenceGuard()
    const { context, request } = preferenceContext('none')

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(request).toMatchObject({ riskDegraded: 'risk-recommendation-missing' })
    expect(validateTokenMock).not.toHaveBeenCalled()
  })
})
