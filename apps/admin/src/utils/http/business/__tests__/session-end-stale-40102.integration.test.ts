import type { SessionPort, SessionSnapshot } from '@walnut/request/types'
import type { AxiosAdapter, AxiosResponse } from 'axios'
import { AuthRoutes } from '@walnut/contract'
import { describeSessionEndNotice } from '@walnut/error-presentation'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import { BusinessRequestError } from '@walnut/request/errors'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createAdminEffectPorts } from '../effects'
import {
  peekLoginNotice,
  readDeviceBlockState,
  rememberLoginNotice,
  resetErrorFlowState,
} from '../error-flow-state'
import { loginNoticeFromSessionEnd } from '../error-presentation'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'

/**
 * F5 残余①真实回归（真实 request runtime + 真实 admin effects/resolver + mock 传输）：
 *
 * 服务端撤销 RT 后，socket `FORCE_QUIT` 先到 → `Signout(false)` 清 AT；随后在途/刚返回的
 * 40102（`meta.revokeReason=userKickOther`）才被 interpret → 陈旧守卫判 stale，旧代码直接
 * 返回 stale-session（不 endSession / 不 onSessionExpired），登录页只剩通用 forceQuitOnline。
 * 修复：stale 守卫把 code/meta 交给 `onStaleSessionEnd`，admin 复用同一终态表现落具体原因；
 * 仍不清态 / 不 toast / 不改 stale 结论；新会话已建立时不回调。
 */

const mocks = vi.hoisted(() => {
  const routePaths: Record<string, string> = {
    AppErrorNotAllowed: '/not-allowed',
    DeviceBlocked: '/device-blocked',
    DeviceLocked: '/device-locked',
    Lock: '/lock',
  }
  const state = {
    currentRoute: {
      name: 'SystemUser' as string | undefined,
      path: '/system/user',
      fullPath: '/system/user?x=1',
      query: {} as Record<string, unknown>,
    },
  }
  const replace = vi.fn(
    async (to: { name?: string; path?: string; query?: Record<string, unknown> }) => {
      const name = to?.name ?? state.currentRoute.name
      const path = to?.path ?? (name !== undefined ? (routePaths[name] ?? `/${name}`) : '/')
      const query = to?.query ?? {}
      state.currentRoute = { name, path, fullPath: path, query }
    },
  )
  return {
    state,
    replace,
    push: vi.fn(async () => undefined),
    addDynamicAuthRoute: vi.fn(),
    removeRequests: vi.fn(),
    msgError: vi.fn(),
    notiError: vi.fn(),
    geo: { deviceId: 'd1_0123456789abcdef0123456789abcdef' as string | null },
  }
})

vi.mock('@/router/index', () => ({
  AppRouter: {
    get currentRoute() {
      return { value: mocks.state.currentRoute }
    },
    replace: mocks.replace,
  },
  useAppRouterPush: mocks.push,
}))
vi.mock('@/store/modules/app/app-route', () => ({
  useAppStoreRoute: () => ({ addDynamicAuthRoute: mocks.addDynamicAuthRoute }),
}))
vi.mock('@/store/modules/app/app-geo-ip', () => ({
  useAppStoreGeoIP: () => ({ getDeviceId: mocks.geo.deviceId }),
}))
vi.mock('@/hooks/component/useMessage', () => ({ useAppMsgError: mocks.msgError }))
vi.mock('@/hooks/component/useNoti', () => ({ useAppNotiError: mocks.notiError }))
vi.mock('@/locales/index', () => ({
  AppI18n: () => ({ global: { t: (key: string) => key } }),
}))
vi.mock('@walnut/http/adapters/cancel', () => ({
  removeCurrentPageRequests: mocks.removeRequests,
}))
vi.mock('@/utils/http/interceptors/response/capJSToken', () => ({
  SingletonPromiseCapJSInteraction: vi.fn(),
  SingletonPromiseCapJSRefresh: vi.fn(),
}))
vi.mock('@/utils/http/interceptors/response/sensitiveVerify', () => ({
  SingletonPromiseSensitiveVerify: vi.fn(),
}))
vi.mock('@/utils/http/interceptors/response/device', () => ({
  SingletonPromiseDeviceReset: vi.fn(),
}))

function createFakeSession() {
  let token = 'AT1'
  let version = 1
  const clearSession = vi.fn(async () => {
    token = ''
    version += 1
  })
  const refresh = vi.fn(async (): Promise<unknown> => {
    token = 'AT2'
    version += 1
    return token
  })
  const session: SessionPort = {
    getSnapshot: (): SessionSnapshot => ({
      status: token === '' ? 'anonymous' : 'authenticated',
      version,
      session:
        token === ''
          ? null
          : {
              userName: 'u',
              userId: '1',
              realm: null,
              clientType: 'admin-web',
              sid: null,
              mfaVerified: true,
            },
    }),
    getCredentials: () => ({ accessToken: token, refreshToken: '', deviceId: null, version }),
    refresh,
    ensureSignMaterial: vi.fn(async () => 'aes-key'),
    invalidateSignMaterial: vi.fn(async () => undefined),
    clearSession,
  }
  return {
    session,
    refresh,
    clearSession,
    setToken(next: string, nextVersion: number) {
      token = next
      version = nextVersion
    },
  }
}

function envelope(code: number, msg = 'x', meta?: Record<string, unknown>) {
  return {
    data: { code, msg, data: null, ...(meta === undefined ? {} : { meta }) },
    status: 200,
    statusText: 'OK',
    headers: {},
  }
}

function createClient(adapter: AxiosAdapter, session: SessionPort) {
  const revokeServerSession = vi.fn(async () => undefined)
  const client = createBusinessAxiosClient({
    profile: 'admin-web',
    originalConfig: { adapter },
    session,
    revokeServerSession,
    effects: createAdminEffectPorts(),
    codeOverrides: ADMIN_CODE_OVERRIDES,
    endpoints: ADMIN_ENDPOINTS,
  })
  return { client, revokeServerSession }
}

function forceQuitNotice() {
  return loginNoticeFromSessionEnd(describeSessionEndNotice({ revokeReason: 'forceQuitOnline' }))
}

/** 模拟服务端 kick socket 推 FORCE_QUIT + 客户端 socket handler 写通用提示并清 AT。 */
async function simulateForcedQuit(fake: ReturnType<typeof createFakeSession>) {
  rememberLoginNotice(forceQuitNotice())
  await fake.clearSession()
}

beforeEach(() => {
  resetErrorFlowState()
  vi.clearAllMocks()
  mocks.state.currentRoute = {
    name: 'SystemUser',
    path: '/system/user',
    fullPath: '/system/user?x=1',
    query: {},
  }
  mocks.geo.deviceId = 'd1_0123456789abcdef0123456789abcdef'
})

describe('f5 残余①：40102 在 FORCE_QUIT 之后才到（stale 守卫）', () => {
  it('40102 + userKickOther 迟到 → 登录页 notice 为具体原因（非 forceQuitOnline），不 toast / 不重复清态', async () => {
    const fake = createFakeSession()
    const adapter: AxiosAdapter = async (config) => {
      await simulateForcedQuit(fake)
      return {
        ...envelope(40102, 'rt revoked', { revokeReason: 'userKickOther' }),
        config,
      } as AxiosResponse
    }
    const { client } = createClient(adapter, fake.session)

    const error = await client.get({ url: '/system/user/me/profile' }).then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({
      code: 40102,
      kind: 'stale-session',
      meta: { revokeReason: 'userKickOther' },
    })
    // 具体原因覆盖通用 forceQuitOnline（固定标题/文案来自集中表）。
    expect(peekLoginNotice()).toMatchObject({
      kind: 'session-end',
      reason: 'userKickOther',
      fallbackTitle: '已在其他设备登录',
      fallbackMessage: '您已在其他设备登录，本会话已结束。',
    })
    // stale 仍不做副作用：仅 socket 本地清过一次，不 toast、不导航。
    expect(fake.clearSession).toHaveBeenCalledTimes(1)
    expect(mocks.msgError).not.toHaveBeenCalled()
    expect(mocks.replace).not.toHaveBeenCalled()
  })

  it('refresh 响应晚于 FORCE_QUIT（`/auth/refresh` 自身 stale 40102）→ 仍保留 userKickOther', async () => {
    const fake = createFakeSession()
    const adapter: AxiosAdapter = async (config) => {
      await simulateForcedQuit(fake)
      return {
        ...envelope(40102, 'rt revoked', { revokeReason: 'userKickOther' }),
        config,
      } as AxiosResponse
    }
    const { client } = createClient(adapter, fake.session)

    const error = await client.post({ url: AuthRoutes.REFRESH, data: {} }).then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({
      code: 40102,
      kind: 'stale-session',
      meta: { revokeReason: 'userKickOther' },
    })
    expect(peekLoginNotice()).toMatchObject({
      kind: 'session-end',
      reason: 'userKickOther',
      fallbackTitle: '已在其他设备登录',
      fallbackMessage: '您已在其他设备登录，本会话已结束。',
    })
    // `/auth/refresh` 端点 silent（lifecycle），无论是否 stale 都不 toast。
    expect(mocks.msgError).not.toHaveBeenCalled()
    expect(fake.clearSession).toHaveBeenCalledTimes(1)
  })

  it('40102 + deviceBanned 迟到 → 仍落设备封禁页（同一终态表现），不 toast', async () => {
    const fake = createFakeSession()
    const adapter: AxiosAdapter = async (config) => {
      await simulateForcedQuit(fake)
      return {
        ...envelope(40102, 'device banned', { revokeReason: 'deviceBanned' }),
        config,
      } as AxiosResponse
    }
    const { client } = createClient(adapter, fake.session)

    const error = await client.get({ url: '/system/user/me/profile' }).then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({ code: 40102, kind: 'stale-session' })
    expect(mocks.replace).toHaveBeenCalledWith(expect.objectContaining({ name: 'DeviceBlocked' }))
    expect(readDeviceBlockState()).toMatchObject({
      page: 'device-blocked',
      code: 40102,
      deviceIdMasked: 'd1_••••••cdef',
    })
    expect(mocks.msgError).not.toHaveBeenCalled()
  })

  it('手动登出后（无 FORCE_QUIT 提示）迟到 40102 无 revokeReason → 不凭空写 generic banner', async () => {
    const fake = createFakeSession()
    const adapter: AxiosAdapter = async (config) => {
      await fake.clearSession() // 用户主动 Signout：清 AT，但不写登录页原因
      return { ...envelope(40102, 'rt revoked'), config } as AxiosResponse
    }
    const { client } = createClient(adapter, fake.session)

    const error = await client.get({ url: '/system/user/me/profile' }).then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({ code: 40102, kind: 'stale-session' })
    expect(peekLoginNotice()).toBeNull()
    expect(mocks.msgError).not.toHaveBeenCalled()
  })

  it('forceQuitOnline 已写 + 迟到 40102 无 revokeReason → 保留通用强制下线提示（不被 generic 覆盖）', async () => {
    const fake = createFakeSession()
    const adapter: AxiosAdapter = async (config) => {
      await simulateForcedQuit(fake)
      return { ...envelope(40102, 'rt revoked'), config } as AxiosResponse
    }
    const { client } = createClient(adapter, fake.session)

    const error = await client.get({ url: '/system/user/me/profile' }).then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({ code: 40102, kind: 'stale-session' })
    expect(peekLoginNotice()).toMatchObject({
      kind: 'session-end',
      reason: 'forceQuitOnline',
      fallbackTitle: '已被强制下线',
    })
    expect(mocks.msgError).not.toHaveBeenCalled()
  })

  it('新会话已建立（AT 已换）→ 迟到 40102 不写 notice、不导航、不 toast', async () => {
    const fake = createFakeSession()
    const adapter: AxiosAdapter = async (config) => {
      fake.setToken('AT2', 2)
      return {
        ...envelope(40102, 'stale', { revokeReason: 'userKickOther' }),
        config,
      } as AxiosResponse
    }
    const { client } = createClient(adapter, fake.session)

    const error = await client.get({ url: '/system/user/me/profile' }).then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({ code: 40102, kind: 'stale-session' })
    expect(peekLoginNotice()).toBeNull()
    expect(readDeviceBlockState()).toBeNull()
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(mocks.msgError).not.toHaveBeenCalled()
    expect(fake.clearSession).not.toHaveBeenCalled()
  })
})

describe('f5 残余①对照：40101 → refresh 返回 40102 时 onSessionExpired 仍执行', () => {
  it('refresh 期间 FORCE_QUIT 清 AT 后再抛 40102 + userKickOther → 具体原因覆盖通用提示', async () => {
    const fake = createFakeSession()
    fake.refresh.mockImplementationOnce(async () => {
      await simulateForcedQuit(fake)
      throw new BusinessRequestError({
        code: 40102,
        msg: 'rt revoked',
        meta: { revokeReason: 'userKickOther' },
        kind: 'session-terminal',
      })
    })
    const adapter: AxiosAdapter = async (config) =>
      ({ ...envelope(40101, 'access expired'), config }) as AxiosResponse
    const { client } = createClient(adapter, fake.session)

    const error = await client.get({ url: '/system/user/me/profile' }).then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({ code: 40102 })
    // 此路径 identity（anonymous）未变 → endCoordinator 仍走 clear + onSessionExpired。
    expect(fake.clearSession).toHaveBeenCalled()
    expect(peekLoginNotice()).toMatchObject({
      kind: 'session-end',
      reason: 'userKickOther',
      fallbackTitle: '已在其他设备登录',
    })
    expect(mocks.msgError).not.toHaveBeenCalled()
  })
})
