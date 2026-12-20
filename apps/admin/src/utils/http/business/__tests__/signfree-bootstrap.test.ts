import type { SessionPort } from '@walnut/request/types'
import type { AxiosAdapter, AxiosResponse } from 'axios'
import { AuthRoutes, SecurityRoutes, SystemEndpointRoutes } from '@walnut/contract'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import { describe, expect, it, vi } from 'vitest'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'

/**
 * 冷启动 SignFree 端点不签名回归：signer 对空 aesKey fail-closed，引导端点必须 sign:'none'；
 * 这里用真实 runtime + 「空 aesKey 即抛」signer，保证 sign none 不调 signer 且请求可达。
 */

function createAnonymousSession(): SessionPort {
  return {
    getSnapshot: () => ({
      status: 'anonymous',
      version: 0,
      session: null,
    }),
    getCredentials: () => ({ accessToken: '', refreshToken: '', deviceId: null, version: 0 }),
    refresh: vi.fn(async () => undefined),
    ensureSignMaterial: vi.fn(async () => null),
    invalidateSignMaterial: vi.fn(async () => undefined),
    clearSession: vi.fn(async () => undefined),
  }
}

function createHarness() {
  const adapterCalls: string[] = []
  const adapter: AxiosAdapter = async (config) => {
    adapterCalls.push(`${String(config.method).toUpperCase()} ${String(config.url)}`)
    return {
      data: { code: 20000, msg: 'ok', data: { ok: true } },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    } as AxiosResponse
  }
  const session = createAnonymousSession()
  // 与真实 admin signer 的空 aesKey fail-closed 同形：一旦被调用就抛（prepare 失败）。
  const sign = vi.fn(() => {
    throw new Error('[admin] v2 signing requires aesKey')
  })
  const client = createBusinessAxiosClient({
    profile: 'admin-web',
    originalConfig: { adapter },
    session,
    signer: { sign },
    codeOverrides: ADMIN_CODE_OVERRIDES,
    endpoints: ADMIN_ENDPOINTS,
    effects: {},
  })
  return { client, session, sign, adapterCalls }
}

const SIGN_FREE_PATHS = [
  SystemEndpointRoutes.DEVICE_INITIAL,
  SecurityRoutes.SIGN_CHALLENGE,
  SecurityRoutes.SIGN_INITIAL,
  SecurityRoutes.SIGN_AES_KEY,
  SecurityRoutes.SIGN_RESET,
  SecurityRoutes.RSA_PUBLIC_KEY,
] as const

describe('冷启动 signFree 端点不签名（空 aesKey 下仍可发请求）', () => {
  it.each(SIGN_FREE_PATHS)('%s：sign:none → 不调 signer / 不读签名材料，请求成功', async (path) => {
    const h = createHarness()
    const data = await h.client.post({ url: path, data: {} })

    expect(data).toEqual({ ok: true })
    expect(h.sign).not.toHaveBeenCalled()
    expect(h.session.ensureSignMaterial).not.toHaveBeenCalled()
    expect(h.adapterCalls).toEqual([`POST ${path}`])
  })

  it('登录端点仍走签名（v3-pre/v2）：signer 被调用，空 aesKey fail-closed 仍会冒泡（不误伤登录签名）', async () => {
    const h = createHarness()
    const error = (await h.client
      .post({ url: AuthRoutes.OPAQUE_LOGIN_START, data: {} })
      .catch((e: unknown) => e)) as { code?: number; kind?: string; message?: string }

    expect(h.sign).toHaveBeenCalledTimes(1)
    expect(error.code).toBe(0)
    expect(error.kind).toBe('prepare')
    expect(error.message).toContain('v2 signing requires aesKey')
    expect(h.adapterCalls).toEqual([])
  })

  it('普通业务端点仍签名（默认 sign:auto）', async () => {
    const h = createHarness()
    const error = (await h.client
      .get({ url: '/system/user/me/profile' })
      .catch((e: unknown) => e)) as { kind?: string }
    expect(h.sign).toHaveBeenCalledTimes(1)
    expect(error.kind).toBe('prepare')
  })
})
