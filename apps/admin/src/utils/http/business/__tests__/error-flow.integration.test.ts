import type { SessionPort, SessionSnapshot } from '@walnut/request/types'
import type { AxiosAdapter, AxiosResponse } from 'axios'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import { BusinessRequestError } from '@walnut/request/errors'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createAdminEffectPorts } from '../effects'
import {
  clearAccountLockState,
  peekLoginNotice,
  readDeviceBlockState,
  resetErrorFlowState,
} from '../error-flow-state'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'

/**
 * 真实请求层 → admin effects → 集中表现 → 页面状态的端到端流程（只 mock 外部 I/O）：
 * `createBusinessAxiosClient`（真实 runtime + 真实 ADMIN_CODE_OVERRIDES/ADMIN_ENDPOINTS/effects）
 * + `createAdminEffectPorts()`（真实 resolver 接线）。覆盖：
 * 40102 + revokeReason → 登录页 notice；40102+deviceBanned / 40607 → 设备页；40122 保留会话；
 * 40109 duplicateAuth 自愈 + notice。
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
  return { session, refresh, clearSession }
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
  const effects = createAdminEffectPorts()
  const client = createBusinessAxiosClient({
    profile: 'admin-web',
    originalConfig: { adapter },
    session,
    revokeServerSession,
    effects,
    codeOverrides: ADMIN_CODE_OVERRIDES,
    endpoints: ADMIN_ENDPOINTS,
  })
  return { client, revokeServerSession }
}

async function expectThrow(promise: Promise<unknown>): Promise<BusinessRequestError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(BusinessRequestError)
  return error as BusinessRequestError
}

beforeEach(() => {
  resetErrorFlowState()
  clearAccountLockState()
  vi.clearAllMocks()
  mocks.state.currentRoute = {
    name: 'SystemUser',
    path: '/system/user',
    fullPath: '/system/user?x=1',
    query: {},
  }
  mocks.geo.deviceId = 'd1_0123456789abcdef0123456789abcdef'
})

describe('请求 → effects 流程：会话终态原因（40102 + revokeReason）', () => {
  it('40101 → refresh 失败 40102 + forceQuitOnline → clearSession + 登录页 notice（不 toast）', async () => {
    const fake = createFakeSession()
    fake.refresh.mockRejectedValueOnce(
      new BusinessRequestError({
        code: 40102,
        msg: 'rt expired',
        meta: { revokeReason: 'forceQuitOnline' },
        kind: 'session-terminal',
      }),
    )
    const adapter: AxiosAdapter = async (config) =>
      ({ ...envelope(40101, 'access expired'), config }) as AxiosResponse
    const { client } = createClient(adapter, fake.session)

    const error = await expectThrow(client.get({ url: '/system/user/me/profile' }))
    expect(error.code).toBe(40102)
    expect(fake.clearSession).toHaveBeenCalledTimes(1)
    expect(mocks.msgError).not.toHaveBeenCalled()
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(peekLoginNotice()).toMatchObject({
      kind: 'session-end',
      reason: 'forceQuitOnline',
      fallbackTitle: '已被强制下线',
      fallbackMessage: '您已被管理员强制下线，请重新登录。',
    })
  })

  it('40101 → refresh 失败 40102 + userKickOther → notice reason=userKickOther', async () => {
    const fake = createFakeSession()
    fake.refresh.mockRejectedValueOnce(
      new BusinessRequestError({
        code: 40102,
        msg: 'rt expired',
        meta: { revokeReason: 'userKickOther' },
        kind: 'session-terminal',
      }),
    )
    const adapter: AxiosAdapter = async (config) =>
      ({ ...envelope(40101), config }) as AxiosResponse
    const { client } = createClient(adapter, fake.session)
    await expectThrow(client.get({ url: '/system/user/me/profile' }))
    expect(peekLoginNotice()).toMatchObject({
      reason: 'userKickOther',
      fallbackTitle: '已在其他设备登录',
    })
  })

  it('40102 + deviceBanned → 设备封禁页（不落登录 banner）', async () => {
    const fake = createFakeSession()
    fake.refresh.mockRejectedValueOnce(
      new BusinessRequestError({
        code: 40102,
        msg: 'rt expired',
        meta: { revokeReason: 'deviceBanned' },
        kind: 'session-terminal',
      }),
    )
    const adapter: AxiosAdapter = async (config) =>
      ({ ...envelope(40101), config }) as AxiosResponse
    const { client } = createClient(adapter, fake.session)
    await expectThrow(client.get({ url: '/system/user/me/profile' }))

    expect(peekLoginNotice()).toBeNull()
    expect(mocks.replace).toHaveBeenCalledWith({ name: 'DeviceBlocked', force: true })
    expect(readDeviceBlockState()).toMatchObject({
      page: 'device-blocked',
      code: 40102,
      returnTo: '/system/user?x=1',
      deviceIdMasked: 'd1_••••••cdef',
    })
  })
})

describe('请求 → effects 流程：设备页（40606/40607）与能力拒绝（40122）', () => {
  it('40607 → onForbidden → /device-blocked（状态记录；不 toast；不自动清会话）', async () => {
    const fake = createFakeSession()
    const adapter: AxiosAdapter = async (config) =>
      ({ ...envelope(40607, 'device banned'), config }) as AxiosResponse
    const { client } = createClient(adapter, fake.session)

    const error = await expectThrow(client.get({ url: '/system/user/me/profile' }))
    expect(error.code).toBe(40607)
    expect(fake.clearSession).not.toHaveBeenCalled()
    expect(mocks.msgError).not.toHaveBeenCalled()
    expect(mocks.replace).toHaveBeenCalledWith({ name: 'DeviceBlocked', force: true })
    expect(readDeviceBlockState()).toMatchObject({
      page: 'device-blocked',
      code: 40607,
      returnTo: '/system/user?x=1',
      deviceIdMasked: 'd1_••••••cdef',
    })
  })

  it('40606 → onForbidden → /device-locked', async () => {
    const fake = createFakeSession()
    const adapter: AxiosAdapter = async (config) =>
      ({ ...envelope(40606, 'device locked'), config }) as AxiosResponse
    const { client } = createClient(adapter, fake.session)
    await expectThrow(client.get({ url: '/system/user/me/profile' }))

    expect(mocks.replace).toHaveBeenCalledWith({ name: 'DeviceLocked', force: true })
    expect(readDeviceBlockState()).toMatchObject({ page: 'device-locked', code: 40606 })
    expect(fake.clearSession).not.toHaveBeenCalled()
    expect(mocks.msgError).not.toHaveBeenCalled()
  })

  it('42900 → onForbidden → /not-allowed?type=tooManyRequests（resolver notAllowedType）', async () => {
    const fake = createFakeSession()
    const adapter: AxiosAdapter = async (config) =>
      ({
        ...envelope(42900, 'too many requests', { retryAfterSec: 8 }),
        config,
      }) as AxiosResponse
    const { client } = createClient(adapter, fake.session)
    const error = await expectThrow(client.get({ url: '/system/user/me/profile' }))

    expect(error.code).toBe(42900)
    expect(mocks.replace).toHaveBeenCalledWith({
      name: 'AppErrorNotAllowed',
      force: true,
      query: { type: 'tooManyRequests' },
    })
    expect(mocks.msgError).not.toHaveBeenCalled()
  })

  it('40122 → onCapabilityDenied：toast 服务端 msg；保留会话（不 clear / 不 revoke / 不跳登录）', async () => {
    const fake = createFakeSession()
    const adapter: AxiosAdapter = async (config) =>
      ({ ...envelope(40122, '当前入口不支持该客户端类型'), config }) as AxiosResponse
    const { client, revokeServerSession } = createClient(adapter, fake.session)
    const error = await expectThrow(client.get({ url: '/system/user/me/profile' }))

    expect(error.code).toBe(40122)
    expect(fake.clearSession).not.toHaveBeenCalled()
    expect(revokeServerSession).not.toHaveBeenCalled()
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(mocks.msgError).toHaveBeenCalledWith('当前入口不支持该客户端类型')
  })
})

describe('请求 → effects 流程：40109 duplicateAuth 自愈 + 登录页 notice', () => {
  it('40109 → revoke + clearSession + onSessionExpired(duplicate-auth) → notice reason=duplicateAuth（不 toast）', async () => {
    const fake = createFakeSession()
    const adapter: AxiosAdapter = async (config) =>
      ({ ...envelope(40109, 'duplicate auth'), config }) as AxiosResponse
    const { client, revokeServerSession } = createClient(adapter, fake.session)
    const error = await expectThrow(client.get({ url: '/system/user/me/profile' }))

    expect(error.code).toBe(40109)
    expect(revokeServerSession).toHaveBeenCalledTimes(1)
    expect(fake.clearSession).toHaveBeenCalledTimes(1)
    expect(mocks.msgError).not.toHaveBeenCalled()
    expect(peekLoginNotice()).toMatchObject({
      kind: 'session-end',
      reason: 'duplicateAuth',
      fallbackTitle: '会话已结束',
      fallbackMessage: '已结束本设备旧会话，请重新登录。',
    })
  })
})
