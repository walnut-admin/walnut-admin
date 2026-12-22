import type { EffectPorts, InterpretContext, RequestState, SessionPort } from './types'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { createRequestState, withSentSession } from './request-state'
import { createBusinessRuntime } from './runtime'

/**
 * F5：迟到的会话终态（如 40102 + meta.revokeReason）在 FORCE_QUIT 清 AT 之后才被 interpret：
 * 陈旧守卫必须保持原结论（不 refresh / 不清态 / 不 onSessionExpired / 不 notify），但把具体原因
 * 交给可选端口 `onStaleSessionEnd`（端据此保留 code-specific banner）；新会话存在时绝不回调。
 */

function createFakeSession(init: { token?: string; version?: number } = {}) {
  let token = init.token ?? 'AT1'
  let version = init.version ?? 1
  const clearSession = vi.fn(async () => {
    token = ''
    version += 1
  })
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
      return 'AT_NEW'
    }),
    ensureSignMaterial: vi.fn(async () => 'aes-key'),
    invalidateSignMaterial: vi.fn(async () => undefined),
    clearSession,
  }
  return {
    session,
    clearSession,
    setToken(next: string, nextVersion: number) {
      token = next
      version = nextVersion
    },
  }
}

function sentState(accessToken = 'AT1', version = 1): RequestState {
  return withSentSession(createRequestState(), { accessToken, sessionVersion: version })
}

function context(overrides: Partial<InterpretContext> = {}): InterpretContext {
  return {
    method: 'GET',
    path: '/system/user/me/profile',
    state: sentState(),
    ...overrides,
  }
}

function envelope(code: number, meta?: Record<string, unknown>) {
  return {
    status: 200,
    body: { code, msg: `msg-${code}`, data: null, ...(meta === undefined ? {} : { meta }) },
  }
}

function createHarness() {
  const fake = createFakeSession()
  const effects = {
    notify: vi.fn(),
    onSessionExpired: vi.fn(),
    onStaleSessionEnd: vi.fn(),
  }
  const runtime = createBusinessRuntime({
    profile: 'test',
    session: fake.session,
    effects: effects as unknown as EffectPorts & typeof effects,
  })
  return { runtime, fake, effects }
}

async function interpretThrown(
  runtime: ReturnType<typeof createBusinessRuntime>,
  response: ReturnType<typeof envelope>,
  overrides: Partial<InterpretContext> = {},
) {
  const outcome = await runtime.interpret(response, context(overrides))
  expect(outcome.type).toBe('throw')
  return outcome.type === 'throw' ? outcome.error : null
}

describe('stale 守卫：迟到终态只保留原因（onStaleSessionEnd），不恢复副作用', () => {
  it('40102 + revokeReason：FORCE_QUIT 已清 AT → 回调保留 meta；不清态 / 不 onSessionExpired / 不 notify', async () => {
    const { runtime, fake, effects } = createHarness()
    fake.setToken('', 2) // socket FORCE_QUIT 的 Signout(false) 已清 AT

    const error = await interpretThrown(runtime, envelope(40102, { revokeReason: 'userKickOther' }))

    expect(error).toMatchObject({
      code: 40102,
      kind: 'stale-session',
      meta: { revokeReason: 'userKickOther' },
    })
    expect(effects.onStaleSessionEnd).toHaveBeenCalledTimes(1)
    expect(effects.onStaleSessionEnd).toHaveBeenCalledWith({
      reason: 'refresh-expired',
      code: 40102,
      msg: 'msg-40102',
      meta: { revokeReason: 'userKickOther' },
    })
    // 陈旧守卫原语义不变：迟到响应绝不二次清态 / 二次回调 / toast。
    expect(fake.clearSession).not.toHaveBeenCalled()
    expect(effects.onSessionExpired).not.toHaveBeenCalled()
    expect(effects.notify).not.toHaveBeenCalled()
  })

  it('新会话已建立（AT 已换）：迟到 40102 不回调、不污染新登录', async () => {
    const { runtime, fake, effects } = createHarness()
    fake.setToken('AT2', 2)

    const error = await interpretThrown(runtime, envelope(40102, { revokeReason: 'userKickOther' }))

    expect(error).toMatchObject({ code: 40102, kind: 'stale-session' })
    expect(effects.onStaleSessionEnd).not.toHaveBeenCalled()
    expect(effects.onSessionExpired).not.toHaveBeenCalled()
    expect(fake.clearSession).not.toHaveBeenCalled()
  })

  it('非终态码（40101 / 40000）迟到：不回调 onStaleSessionEnd', async () => {
    for (const code of [Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED, Code.BAD_REQUEST]) {
      const { runtime, fake, effects } = createHarness()
      fake.setToken('', 2)

      const error = await interpretThrown(runtime, envelope(code))

      expect(error).toMatchObject({ code, kind: 'stale-session' })
      expect(effects.onStaleSessionEnd).not.toHaveBeenCalled()
    }
  })

  it('请求显式 endSession:none（revoke 传输等）：迟到 40102 不回调原因端口', async () => {
    const { runtime, fake, effects } = createHarness()
    fake.setToken('', 2)

    const error = await interpretThrown(
      runtime,
      envelope(40102, { revokeReason: 'userKickOther' }),
      { policy: { endSession: 'none' } },
    )

    expect(error).toMatchObject({ code: 40102, kind: 'stale-session' })
    expect(effects.onStaleSessionEnd).not.toHaveBeenCalled()
  })

  it('40109 duplicateAuth 迟到同样回调（reason=duplicate-auth），仍不清态 / 不 onSessionExpired', async () => {
    const { runtime, fake, effects } = createHarness()
    fake.setToken('', 2)

    const error = await interpretThrown(runtime, envelope(40109))

    expect(error).toMatchObject({ code: 40109, kind: 'stale-session' })
    expect(effects.onStaleSessionEnd).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'duplicate-auth', code: 40109 }),
    )
    expect(effects.onSessionExpired).not.toHaveBeenCalled()
    expect(fake.clearSession).not.toHaveBeenCalled()
  })

  it('原因端口抛错不改变 stale 结论（best-effort，不升级为清态 / notify）', async () => {
    const fake = createFakeSession()
    fake.setToken('', 2)
    const effects = {
      notify: vi.fn(),
      onSessionExpired: vi.fn(),
      onStaleSessionEnd: vi.fn(async () => {
        throw new Error('reason sink failed')
      }),
    }
    const runtime = createBusinessRuntime({
      profile: 'test',
      session: fake.session,
      effects: effects as unknown as EffectPorts & typeof effects,
    })

    const error = await interpretThrown(
      runtime,
      envelope(40102, { revokeReason: 'currentUserBanned' }),
    )

    expect(error).toMatchObject({ code: 40102, kind: 'stale-session' })
    expect(effects.onStaleSessionEnd).toHaveBeenCalledTimes(1)
    expect(effects.onSessionExpired).not.toHaveBeenCalled()
    expect(effects.notify).not.toHaveBeenCalled()
    expect(fake.clearSession).not.toHaveBeenCalled()
  })
})
