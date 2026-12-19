import type { SessionPort } from '@walnut/request/types'
import type { AxiosAdapter, AxiosResponse } from 'axios'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import { BusinessRequestError } from '@walnut/request/errors'
import { describe, expect, it, vi } from 'vitest'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'

/**
 * 旧调用点兼容：`_duplicateAuthRetried: true`（QR 兑换 / 桌面登录 claim / signout）→ 不触发 40109 自愈；
 * `_carryToken: false` → 不发 Authorization。让旧 API 函数在**不改造**的情况下也能安全切到新层。
 */
function createFakeSession() {
  let token = 'AT1'
  let version = 1
  const counters = { clears: 0 }
  const session: SessionPort = {
    getSnapshot: () => ({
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
    refresh: vi.fn(async () => {
      token = 'AT_NEW'
      version += 1
      return token
    }),
    ensureSignMaterial: vi.fn(async () => null),
    invalidateSignMaterial: vi.fn(async () => undefined),
    clearSession: vi.fn(async () => {
      counters.clears += 1
      token = ''
      version += 1
    }),
  }
  return { session, counters }
}

describe('旧调用点兼容：_duplicateAuthRetried / _carryToken', () => {
  it('_duplicateAuthRetried:true → 40109 不自愈、不清态；QR/device 端点静默（页面内联承接）', async () => {
    const calls: unknown[] = []
    const adapter: AxiosAdapter = async (config) => {
      calls.push(config)
      return {
        data: { code: 40109, msg: 'duplicate auth' },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      } as AxiosResponse
    }
    const fake = createFakeSession()
    const notify = vi.fn()
    const onSessionExpired = vi.fn()
    const revoke = vi.fn()
    const client = createBusinessAxiosClient({
      profile: 'admin-web',
      originalConfig: { adapter },
      session: fake.session,
      revokeServerSession: revoke,
      codeOverrides: ADMIN_CODE_OVERRIDES,
      endpoints: ADMIN_ENDPOINTS,
      effects: { notify, onSessionExpired },
    })

    const error = await client
      .post({ url: '/auth/qr/exchange', _duplicateAuthRetried: true })
      .catch((e: unknown) => e)
    expect((error as { code: number }).code).toBe(40109)
    expect(calls).toHaveLength(1)
    expect(revoke).not.toHaveBeenCalled()
    expect(fake.counters.clears).toBe(0)
    expect(onSessionExpired).not.toHaveBeenCalled()
    // 四端错误码矩阵：QR / device 端点由页面状态机 inline 展示（40109 页内有「退出当前会话」出口），
    // 端点级 silent 抑制全局 toast，避免与页面文案重复。
    expect(notify).not.toHaveBeenCalled()
  })

  it('_duplicateAuthRetried:true 在普通端点 → 仍不自愈 / 不清态，按 canonical notify 一次', async () => {
    const adapter: AxiosAdapter = async (config) => ({
      data: { code: 40109, msg: 'duplicate auth' },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    })
    const fake = createFakeSession()
    const notify = vi.fn()
    const client = createBusinessAxiosClient({
      profile: 'admin-web',
      originalConfig: { adapter },
      session: fake.session,
      codeOverrides: ADMIN_CODE_OVERRIDES,
      endpoints: ADMIN_ENDPOINTS,
      effects: { notify },
    })
    const error = await client
      .post({ url: '/system/user/profile', _duplicateAuthRetried: true })
      .catch((e: unknown) => e)
    expect((error as { code: number }).code).toBe(40109)
    expect(fake.counters.clears).toBe(0)
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('_carryToken:false → 请求不带 Authorization（公共端点）', async () => {
    let seenAuthorization: string | undefined
    const adapter: AxiosAdapter = async (config) => {
      const headers = config.headers as unknown as { get?: (k: string) => unknown }
      seenAuthorization = headers.get?.('Authorization') as string | undefined
      return {
        data: { code: 20000, data: { ok: true } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      } as AxiosResponse
    }
    const fake = createFakeSession()
    const client = createBusinessAxiosClient({
      profile: 'admin-web',
      originalConfig: { adapter },
      session: fake.session,
      codeOverrides: ADMIN_CODE_OVERRIDES,
      endpoints: ADMIN_ENDPOINTS,
      effects: {},
    })
    await client.post({ url: '/auth/public', data: {}, _carryToken: false })
    expect(seenAuthorization).toBeUndefined()
  })
})

/**
 * 40122 是能力拒绝（capability-denied）：只拒绝本次请求、保留登录态 —— 不清本地会话、
 * 不撤 RT、不跳登录页、不误触发 refresh/sign 重放（与 miniapp / mobile-app 一致）。
 * 旧回滚拦截器（USE_LEGACY_INTERCEPTORS=true）保留 legacy 终态。
 */
describe('40122 新管线（canonical capability）：保留会话、只拒绝本次请求', () => {
  const NOT_ALLOWED_MESSAGE = '当前登录入口不支持该客户端类型'

  function capabilityClient(adapter: AxiosAdapter) {
    const fake = createFakeSession()
    const revoke = vi.fn(async () => undefined)
    const onSessionExpired = vi.fn()
    const onCapabilityDenied = vi.fn()
    const notify = vi.fn()
    const client = createBusinessAxiosClient({
      profile: 'admin-web',
      originalConfig: { adapter },
      session: fake.session,
      revokeServerSession: revoke,
      codeOverrides: ADMIN_CODE_OVERRIDES,
      endpoints: ADMIN_ENDPOINTS,
      effects: { notify, onCapabilityDenied, onSessionExpired },
    })
    return { client, fake, revoke, onSessionExpired, onCapabilityDenied, notify }
  }

  it('40122 → capability 错误 + 服务端文案可读；不清态 / 不 revoke / 不跳登录 / 不 notify', async () => {
    const adapter: AxiosAdapter = async (config) =>
      ({
        data: { code: 40122, msg: NOT_ALLOWED_MESSAGE, data: null },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      }) as AxiosResponse

    const h = capabilityClient(adapter)
    const error = await h.client.get({ url: '/system/user/me/profile' }).catch((e: unknown) => e)

    expect(error).toMatchObject({
      code: 40122,
      msg: NOT_ALLOWED_MESSAGE,
      kind: 'capability',
      path: '/system/user/me/profile',
    })
    expect((error as Error).message).toContain(NOT_ALLOWED_MESSAGE)
    expect((error as Error).message).not.toBe('Session Ended')

    // 保留会话：不清本地、不撤 RT、不跳登录（onSessionExpired 是清态后的回调）
    expect(h.revoke).not.toHaveBeenCalled()
    expect(h.fake.counters.clears).toBe(0)
    expect(h.onSessionExpired).not.toHaveBeenCalled()
    // 用户可见反馈走 onCapabilityDenied（runtime 对 capability 不自动 notify）
    expect(h.onCapabilityDenied).toHaveBeenCalledTimes(1)
    expect(h.onCapabilityDenied).toHaveBeenCalledWith(
      expect.objectContaining({ code: 40122, msg: NOT_ALLOWED_MESSAGE }),
    )
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('40101 → refresh 失败为 40122：保留会话，不 revoke/清态（不误当终态）', async () => {
    const adapter: AxiosAdapter = async (config) =>
      ({
        data: { code: 40101, msg: 'access expired' },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      }) as AxiosResponse

    const h = capabilityClient(adapter)
    vi.mocked(h.fake.session.refresh).mockRejectedValueOnce(
      new BusinessRequestError({
        code: 40122,
        msg: NOT_ALLOWED_MESSAGE,
        kind: 'capability',
      }),
    )

    const error = await h.client.get({ url: '/system/user/me/profile' }).catch((e: unknown) => e)

    expect(error).toMatchObject({ code: 40122, msg: NOT_ALLOWED_MESSAGE, kind: 'capability' })
    expect(h.revoke).not.toHaveBeenCalled()
    expect(h.fake.counters.clears).toBe(0)
    expect(h.onSessionExpired).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
    // refresh 只尝试一次：40122 不触发 refresh 重试 / sign 重放
    expect(h.fake.session.refresh).toHaveBeenCalledTimes(1)
  })
})
