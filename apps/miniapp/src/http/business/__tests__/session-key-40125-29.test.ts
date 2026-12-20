import { Buffer } from 'node:buffer'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import {
  createRequestState,
  withSentSession,
  withSentSignVersion,
} from '@walnut/request/request-state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAuthSession, getAccessToken, setAuthSession } from '@/api/auth-token'
import {
  createMiniAppSessionKeyController,
  resetMiniAppSessionKeyForTests,
  setMiniAppSessionKeyControllerForTests,
} from '@/api/session-key'
import {
  createFakeSessionKeyServer,
  createMemoryStorage,
  createTestP256Provider,
  TEST_SID,
} from '@/api/session-key/__tests__/test-session-key-harness'
import { createMiniAppSessionKeyStore } from '@/api/session-key/session-key-store'
import { axiosInstance, miniappAxiosConfig } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'

/**
 * miniapp 业务层 40125–40129 自愈接线（axios 拦截器 + 真实 runtime + 端侧端口 + 真实纯 JS P-256）：
 * 40125 → heal ensure 后重放；40126 → 只重签重放（不发任何材料请求）；40127 → 终态清 key + 清会话；
 * 40128 → 不重试；40129 → 仅 auto（status.recommended=2 且非 required）回退 v2 重放，required 拒绝。
 * 单测直接驱动响应拦截器（不启动 HTTP / wx.request），`replay` 以 spy 的 axiosInstance.request 承接。
 */

const SESSION_KEY = Buffer.alloc(32, 12).toString('base64')

function accessTokenFor(sid: string, jti = 'j1'): string {
  const payload = Buffer.from(
    JSON.stringify({ userId: 'u1', userName: 'admin', sid, jti, ct: 'miniapp' }),
    'utf8',
  ).toString('base64url')
  return `header.${payload}.signature`
}

type ResponseInterceptor = NonNullable<
  (typeof miniappAxiosConfig.transformers)['responseInterceptors']
>

function throughInterceptor(status: number, data: unknown, config: Record<string, unknown>) {
  const interceptor = miniappAxiosConfig.transformers.responseInterceptors
  if (!interceptor) throw new Error('response interceptor not configured')
  return interceptor({
    status,
    data,
    headers: {},
    config,
  } as unknown as Parameters<ResponseInterceptor>[0]) as Promise<unknown>
}

function envelope(code: number, msg = `code ${code}`, meta?: Record<string, unknown>) {
  return JSON.stringify({ code, msg, data: null, ...(meta === undefined ? {} : { meta }) })
}

/** 服务端 40125–40129 通常带 meta.reason；按真实业务信封（HTTP 200 + code）喂入。 */
function failure(code: number, reason: string) {
  return { status: 200, body: JSON.parse(envelope(code, `code ${code}`, { reason })) }
}

function configFor(url = '/x') {
  return { url, headers: { Authorization: `Bearer ${accessTokenFor(TEST_SID)}` } }
}

/** 真实 v3 已发请求（state.sentSignVersion='3'）：40112-on-v3 的共享 runtime 判定依据。 */
function configForV3(url = '/x') {
  const accessToken = accessTokenFor(TEST_SID)
  return {
    url,
    headers: { Authorization: `Bearer ${accessToken}` },
    _walnut: {
      state: withSentSignVersion(
        withSentSession(createRequestState(), { accessToken, sessionVersion: null }),
        '3',
      ),
    },
  }
}

interface Harness {
  server: ReturnType<typeof createFakeSessionKeyServer>
  controller: ReturnType<typeof createMiniAppSessionKeyController>
  requestSpy: ReturnType<typeof vi.spyOn>
}

function installHarness(options: Parameters<typeof createFakeSessionKeyServer>[0] = {}): Harness {
  const provider = createTestP256Provider()
  const store = createMiniAppSessionKeyStore({
    provider,
    storage: createMemoryStorage(),
    prepare: async () => true,
  })
  const server = createFakeSessionKeyServer({ mode: 'prefer', ...options })
  const controller = createMiniAppSessionKeyController({
    provider,
    store,
    transport: server,
    getSid: () => TEST_SID,
  })
  setMiniAppSessionKeyControllerForTests(controller)
  const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue('replayed' as never)
  return { server, controller, requestSpy }
}

beforeEach(() => {
  clearAuthSession()
  setAuthSession({
    accessToken: accessTokenFor(TEST_SID, 'j1'),
    sessionKey: SESSION_KEY,
    userName: 'admin',
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setMiniAppSessionKeyControllerForTests(null)
  resetMiniAppSessionKeyForTests()
  clearAuthSession()
})

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function rejection(promise: Promise<unknown>): Promise<MiniAppHttpError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(MiniAppHttpError)
    return error as MiniAppHttpError
  }
  throw new Error('expected promise to reject')
}

describe('miniapp 40125 sessionKey：heal ensure 后重放一次', () => {
  it('40125 → sessionKeyHeal.ensure()（真 challenge+register）→ 重放 1 次（不降级 v2）', async () => {
    const { server, controller, requestSpy } = installHarness({ mode: 'prefer' })
    const { status, body } = failure(Code.UNAUTHORIZED_SESSION_KEY_REQUIRED, 'no_session_key')
    await expect(throughInterceptor(status, body, configFor())).resolves.toBe('replayed')

    expect(server.calls.challenge).toBe(1)
    expect(server.calls.register).toBe(1)
    expect(controller.resolveSignVersion(TEST_SID)).toBe(3)
    expect(requestSpy).toHaveBeenCalledTimes(1)
    const replay = requestSpy.mock.calls[0]?.[0] as {
      _walnut?: { state?: { attempts?: Record<string, number> } }
    }
    expect(replay._walnut?.state?.attempts?.sessionKey).toBe(1)
    // 不算 refresh / v2 sign 重试。
    expect(replay._walnut?.state?.attempts?.refresh ?? 0).toBe(0)
  })

  it('40125 heal 失败（required 下登记 40128 耗尽）→ 不重放、抛 40125（已清态重登）', async () => {
    const { server, controller, requestSpy } = installHarness({
      mode: 'required',
      registerFailures: 5,
    })
    const { status, body } = failure(Code.UNAUTHORIZED_SESSION_KEY_REQUIRED, 'no_session_key')
    const error = await rejection(throughInterceptor(status, body, configFor()))
    expect(error.code).toBe(Code.UNAUTHORIZED_SESSION_KEY_REQUIRED)
    expect(requestSpy).not.toHaveBeenCalled()
    expect(server.calls.register).toBe(2)
    expect(controller.resolveSignVersion(TEST_SID)).toBeUndefined()
  })
})

describe('miniapp 40126 session-key-invalid：只重签重放，不换 key / 不取材料', () => {
  it('40126 → resign 重放 1 次（无 sessionKeyHeal / refresh / v2 sign 调用）', async () => {
    const { server, requestSpy } = installHarness({ mode: 'prefer' })
    const { status, body } = failure(Code.UNAUTHORIZED_SESSION_KEY_INVALID, 'signature_invalid')
    await expect(throughInterceptor(status, body, configFor())).resolves.toBe('replayed')

    expect(requestSpy).toHaveBeenCalledTimes(1)
    const replay = requestSpy.mock.calls[0]?.[0] as {
      _walnut?: { state?: { attempts?: Record<string, number> } }
    }
    expect(replay._walnut?.state?.attempts?.resign).toBe(1)
    expect(replay._walnut?.state?.attempts?.sessionKey ?? 0).toBe(0)
    expect(server.calls.challenge).toBe(0)
    expect(server.calls.register).toBe(0)
  })
})

describe('miniapp 40127 终态：清本地 key + 清会话', () => {
  it('40127 → 清会话（sessionEnded）+ 清本地会话密钥封存槽；不重放', async () => {
    const { controller, requestSpy } = installHarness({ mode: 'prefer' })
    await controller.ensureAfterLogin()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    const { status, body } = failure(Code.UNAUTHORIZED_SESSION_KEY_REVOKED, 'key_state_revoked')
    const error = await rejection(throughInterceptor(status, body, configFor()))

    expect(error.code).toBe(Code.UNAUTHORIZED_SESSION_KEY_REVOKED)
    expect(error.sessionEnded).toBe(true)
    expect(requestSpy).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe('')
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
    // clearSession 的清理广播 → 会话密钥封存槽清空（异步队列落定后）。
    await waitFor(() => controller.resolveSignVersion(TEST_SID) === undefined)
    await expect(controller.manager.getActiveKid(TEST_SID)).resolves.toBeNull()
  })
})

describe('miniapp 40128 challenge：不重试（SDK ensure 已重试一次）', () => {
  it('40128 → 直接抛错（kind business），不重放', async () => {
    const { requestSpy } = installHarness({ mode: 'prefer' })
    const { status, body } = failure(
      Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID,
      'challenge_invalid',
    )
    const error = await rejection(throughInterceptor(status, body, configFor()))
    expect(error.code).toBe(Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID)
    expect(error.kind).toBe('business')
    expect(requestSpy).not.toHaveBeenCalled()
  })
})

describe('miniapp 40129 sign-version：仅 auto + recommended=2 回退 v2 一次', () => {
  it('off（recommended=2）→ fallbackToV2 true → 重放 1 次；版本记 2', async () => {
    const { server, controller, requestSpy } = installHarness({ mode: 'off' })
    const { status, body } = failure(Code.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED, 'v3_disabled')
    await expect(throughInterceptor(status, body, configFor())).resolves.toBe('replayed')

    expect(requestSpy).toHaveBeenCalledTimes(1)
    expect(controller.resolveSignVersion(TEST_SID)).toBe(2)
    expect(server.calls.register).toBe(0)
  })

  it('required → 不回退：抛 40129、不重放（不静默降级 v2）', async () => {
    const { server, controller, requestSpy } = installHarness({ mode: 'required' })
    const { status, body } = failure(Code.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED, 'v3_disabled')
    const error = await rejection(throughInterceptor(status, body, configFor()))
    expect(error.code).toBe(Code.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED)
    expect(requestSpy).not.toHaveBeenCalled()
    expect(controller.resolveSignVersion(TEST_SID)).toBeUndefined()
    expect(server.calls.register).toBe(0)
  })
})

describe('miniapp V3R-06：v3 请求 40112（旧服务端）→ auto 回退 v2', () => {
  it('40112 + status 探针失败（旧服务端无 status / 404）→ 粘性切 v2 并重放 1 次；不失效材料 / 不清会话', async () => {
    const { controller, requestSpy } = installHarness({
      mode: 'prefer',
      statusError: { code: 404, reason: 'not_found' },
    })
    const { status, body } = failure(Code.UNAUTHORIZED_INVALID_SIGNATURE, 'invalid_signature')
    await expect(throughInterceptor(status, body, configForV3())).resolves.toBe('replayed')

    expect(requestSpy).toHaveBeenCalledTimes(1)
    const replay = requestSpy.mock.calls[0]?.[0] as {
      _walnut?: { state?: { attempts?: Record<string, number> } }
    }
    expect(replay._walnut?.state?.attempts?.signVersionFallback).toBe(1)
    expect(controller.resolveSignVersion(TEST_SID)).toBe(2)
    // 不失效材料 / 不清会话：AT 仍在（40112 不是 40113，不触发 v2 的 invalidateSignMaterial）。
    expect(getAccessToken()).not.toBe('')
  })

  it('40112 + 正常 status（prefer，accepted 含 2）→ 回退 v2 重放 1 次', async () => {
    const { controller, requestSpy } = installHarness({ mode: 'prefer' })
    const { status, body } = failure(Code.UNAUTHORIZED_INVALID_SIGNATURE, 'invalid_signature')
    await expect(throughInterceptor(status, body, configForV3())).resolves.toBe('replayed')
    expect(requestSpy).toHaveBeenCalledTimes(1)
    expect(controller.resolveSignVersion(TEST_SID)).toBe(2)
  })

  it('40112 + required → 不降级：保留 40112 错误，不重放，不清会话', async () => {
    const { controller, requestSpy } = installHarness({ mode: 'required' })
    const { status, body } = failure(Code.UNAUTHORIZED_INVALID_SIGNATURE, 'invalid_signature')
    const error = await rejection(throughInterceptor(status, body, configForV3()))
    expect(error.code).toBe(Code.UNAUTHORIZED_INVALID_SIGNATURE)
    expect(requestSpy).not.toHaveBeenCalled()
    expect(controller.resolveSignVersion(TEST_SID)).toBeUndefined()
    expect(getAccessToken()).not.toBe('')
  })

  it('40129 + status 探针失败 → 仍不降级（40129 必须 status 明确确认）', async () => {
    const { controller, requestSpy } = installHarness({
      mode: 'off',
      statusError: { code: 404, reason: 'not_found' },
    })
    const { status, body } = failure(Code.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED, 'v3_disabled')
    const error = await rejection(throughInterceptor(status, body, configForV3()))
    expect(error.code).toBe(Code.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED)
    expect(requestSpy).not.toHaveBeenCalled()
    expect(controller.resolveSignVersion(TEST_SID)).toBeUndefined()
  })
})
