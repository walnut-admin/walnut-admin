import type { Axios } from '@walnut/http/instance'
import type { SessionPort } from '@walnut/request/types'
import type { SessionKeyManager } from '@walnut/session-key-sdk'
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import { Buffer } from 'node:buffer'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionKeyStatusAPI } from '@/api/auth/session-key'
import { getAccessTokenRef } from '@/store/modules/user/access-token'
import { bindAppAxios } from '@/utils/http/instance'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'
import {
  createAdminSignVersionFallbackPort,
  isAdminV3Suppressed,
  resetAdminSessionKeyRuntimeForTests,
  setAdminSessionKeyManagerForTests,
} from '../session-key'
import { createAdminHybridSigner } from '../session-key-signer'

/**
 * V3R-06 客户端/请求层跨层：旧服务端（不识别 X-Sign-Version: 3，一律 40112）下，admin 真实
 * runtime + 真实 hybrid signer + 真实 admin fallback 端口：
 * - v3 请求 40112 → `signVersionFallback`（不 invalidateSignMaterial / 不 ensure 材料）；
 * - 端口用 v2 发 status 探针（旧服务端无该路由 → 404）→ 失败也切 v2（auto），不递归；
 * - 重放一次走 v2 成功，后续粘性 v2；会话不清。
 * - 对照：status 探测为 required → 不降级，保留 unsignable 40112 错误（sign-version），不清会话。
 */

const SID = '0123456789abcdef0123456789abcdef'
const UA = 'WalnutAdmin40112Test/1.0'
const AT = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(
  JSON.stringify({ sid: SID, userId: 'u1' }),
).toString('base64url')}.sig`

const statusAxiosCalls: Array<Record<string, unknown>> = []
const statusAxios = {
  get: async (config: Record<string, unknown>) => {
    statusAxiosCalls.push(config)
    return { data: { signVersions: { mode: 'off' } } }
  },
}

function headerOf(config: InternalAxiosRequestConfig, name: string): string | undefined {
  const headers = config.headers as unknown as {
    get?: (key: string) => unknown
    [key: string]: unknown
  }
  if (typeof headers?.get === 'function') {
    const value = headers.get(name)
    if (value !== undefined && value !== null) return String(value)
  }
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() === name.toLowerCase() && value !== undefined && value !== null) {
      return String(value)
    }
  }
  return undefined
}

function envelope(code: number, data: unknown, msg = 'ok', meta?: Record<string, unknown>): string {
  return JSON.stringify({ code, data, msg, ...(meta === undefined ? {} : { meta }) })
}

const REQUIRED_STATUS = {
  key: {
    state: 'none',
    activeKid: null,
    alg: null,
    registeredAt: null,
    previousKid: null,
    previousRetireAt: null,
  },
  registration: { allowed: true, reason: 'fresh_login_ok' },
  signVersions: { mode: 'required', accepted: [3], recommended: 3, required: true },
}

function createHarness(statusMode: 'old-404' | 'required') {
  getAccessTokenRef().value = AT
  const calls: Array<{ url: string; version?: string }> = []
  const cleared: Array<string | undefined> = []
  const sessionExpired: unknown[] = []
  const notify = vi.fn()
  const v2Signs: number[] = []
  let v3SignCalls = 0
  let statusCalls = 0

  const session: SessionPort = {
    getSnapshot: () => ({
      status: 'authenticated',
      version: 1,
      session: {
        userName: 'u',
        userId: 'u1',
        realm: 'admin',
        clientType: 'admin-web',
        sid: SID,
        mfaVerified: true,
      },
    }),
    getCredentials: () => ({ accessToken: 'AT1', refreshToken: '', deviceId: null, version: 1 }),
    refresh: async () => undefined,
    ensureSignMaterial: async () => null,
    invalidateSignMaterial: async () => undefined,
    clearSession: async (reason) => {
      cleared.push(reason)
    },
  }

  const adapter: AxiosAdapter = async (config) => {
    const url = config.url ?? ''
    const version = headerOf(config, 'X-Sign-Version')
    calls.push({ url, ...(version === undefined ? {} : { version }) })
    const respond = (text: string, status = 200): AxiosResponse => ({
      data: text,
      status,
      statusText: status === 200 ? 'OK' : 'Not Found',
      headers: { 'content-type': 'application/json' },
      config,
    })
    // 旧服务端：任何 v3 请求都不认识 → 40112。
    if (version === '3') return respond(envelope(40112, null, 'invalid signature'))
    if (url === '/auth/session-key/status') {
      return statusMode === 'required'
        ? respond(envelope(20000, REQUIRED_STATUS))
        : respond(envelope(40400, null, 'not found'))
    }
    if (url === '/x') return respond(envelope(20000, { ok: true }))
    return respond(envelope(40400, null, 'not found'))
  }

  let client!: ReturnType<typeof createBusinessAxiosClient>
  const manager = {
    status: vi.fn(async (_sid: string) => {
      statusCalls += 1
      // 生产 transport 在 quietStatusProbe 期间会带 notify:'none'；这里模拟同样的静默探针。
      return await client.get({
        url: '/auth/session-key/status',
        _walnut: { policy: { notify: 'none' as const } },
      })
    }),
    createSigner: () => ({
      sign: async (input: { headers?: Record<string, string> }) => {
        void input
        v3SignCalls += 1
        return {
          'X-Sign-Version': '3',
          'X-Sign': `v3.sk1-${'A'.repeat(16)}.${'a'.repeat(86)}`,
          'X-Timestamp': '1',
          'X-Nonce': 'a'.repeat(32),
        }
      },
    }),
  } as unknown as SessionKeyManager

  client = createBusinessAxiosClient({
    profile: 'admin-web',
    originalConfig: { baseURL: '', adapter },
    session,
    signer: createAdminHybridSigner({
      v2Signer: {
        sign: async () => {
          v2Signs.push(1)
          return {
            'X-Sign-Version': '2',
            'X-Sign': `v2.e1.${'c'.repeat(64)}`,
            'X-Timestamp': '1',
            'X-Nonce': 'b'.repeat(32),
          }
        },
      },
      getSid: () => SID,
      getManager: async () => manager,
      getUa: () => UA,
      isV3Suppressed: () => isAdminV3Suppressed(SID),
    }),
    signVersionFallback: createAdminSignVersionFallbackPort(),
    codeOverrides: ADMIN_CODE_OVERRIDES,
    endpoints: ADMIN_ENDPOINTS,
    effects: {
      notify,
      onSessionExpired: (input) => {
        sessionExpired.push(input)
      },
    },
  })
  setAdminSessionKeyManagerForTests(manager)

  return {
    client,
    calls,
    cleared,
    sessionExpired,
    notify,
    v2Signs,
    statusCalls: () => statusCalls,
    v3SignCalls: () => v3SignCalls,
  }
}

beforeEach(() => {
  resetAdminSessionKeyRuntimeForTests()
})

afterEach(() => {
  resetAdminSessionKeyRuntimeForTests()
  getAccessTokenRef().value = ''
})

describe('v3r-06：旧服务端 v3 40112 → signVersionFallback 回 v2（admin 真实 runtime/端口）', () => {
  it('v3 40112 → 用 v2 发 status 探针（旧服务端 404）→ 粘性回退 v2 重放一次成功；不失效材料 / 不清会话 / 不递归', async () => {
    const h = createHarness('old-404')
    await expect(h.client.get({ url: '/x' })).resolves.toEqual({ ok: true })

    // 请求序列：v3 业务请求 → 40112 → 端口 status 探针（已临时抑制 v3，用 v2）→ 404 → 切 v2 → 原请求 v2 重放。
    expect(h.calls).toEqual([
      { url: '/x', version: '3' },
      { url: '/auth/session-key/status', version: '2' },
      { url: '/x', version: '2' },
    ])
    expect(h.v3SignCalls()).toBe(1)
    expect(h.v2Signs).toHaveLength(2)
    expect(h.statusCalls()).toBe(1)
    expect(h.cleared).toEqual([])
    expect(h.sessionExpired).toEqual([])
    expect(h.notify).not.toHaveBeenCalled()
    expect(isAdminV3Suppressed(SID)).toBe(true)

    // 粘性：后续请求直接 v2，不再发 v3 / 不再探 status。
    await expect(h.client.get({ url: '/x' })).resolves.toEqual({ ok: true })
    expect(h.calls).toEqual([
      { url: '/x', version: '3' },
      { url: '/auth/session-key/status', version: '2' },
      { url: '/x', version: '2' },
      { url: '/x', version: '2' },
    ])
    expect(h.statusCalls()).toBe(1)
  })

  it('status 探针明确 required → 不自动降级（保留 40112 sign-version 错误）、不清会话、不重放', async () => {
    const h = createHarness('required')
    const error = await h.client.get({ url: '/x' }).catch((reason: unknown) => reason)
    expect(error).toMatchObject({ code: 40112, kind: 'sign-version' })
    expect(h.calls).toEqual([
      { url: '/x', version: '3' },
      { url: '/auth/session-key/status', version: '2' },
    ])
    expect(h.statusCalls()).toBe(1)
    expect(h.cleared).toEqual([])
    expect(h.sessionExpired).toEqual([])
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(isAdminV3Suppressed(SID)).toBe(false)
  })

  it('sessionKeyStatusAPI：quiet 选项只带 notify:none（40112 探针）；普通调用不改变通知语义', async () => {
    // 仅本用例注入伪 AppAxios（验证 sessionKeyStatusAPI 的 quiet 选项）；其它用例走 createBusinessAxiosClient。
    bindAppAxios(statusAxios as unknown as Axios)
    statusAxiosCalls.length = 0
    await sessionKeyStatusAPI({ quiet: true })
    await sessionKeyStatusAPI()
    expect(statusAxiosCalls).toHaveLength(2)
    expect(statusAxiosCalls[0]).toMatchObject({
      url: expect.stringContaining('/auth/session-key/status'),
      _walnut: { policy: { notify: 'none' } },
    })
    expect(statusAxiosCalls[1]?._walnut).toBeUndefined()
  })
})
