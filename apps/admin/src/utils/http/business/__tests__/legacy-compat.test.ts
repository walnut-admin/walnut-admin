import type { SessionPort } from '@walnut/request/types'
import type { AxiosAdapter, AxiosResponse } from 'axios'
import { createBusinessAxiosClient } from '@walnut/request/axios'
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
  it('_duplicateAuthRetried:true → 40109 不自愈、不清态，只 notify + 抛错（旧 QR / device-login 行为）', async () => {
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
