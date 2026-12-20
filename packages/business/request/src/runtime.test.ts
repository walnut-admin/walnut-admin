import type {
  BusinessRuntimeOptions,
  CodePolicyOverride,
  EffectPorts,
  Interpretation,
  InterpretContext,
  RequestDraft,
  RequestState,
  RequestTransforms,
  SessionPort,
} from './types'
import { AuthRoutes, WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { BusinessRequestError, isBusinessRequestError } from './errors'
import { createRequestState, withSentSession } from './request-state'
import { createBusinessRuntime } from './runtime'

function createFakeSession(init: { token?: string; version?: number } = {}) {
  let token = init.token ?? 'AT1'
  let refreshToken = ''
  let version = init.version ?? 1
  const counters = {
    clears: 0,
    invalidations: 0,
    ensures: [] as Array<boolean | undefined>,
  }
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
    getCredentials: () => ({ accessToken: token, refreshToken, deviceId: null, version }),
    refresh: vi.fn(async () => {
      token = 'AT_NEW'
      version += 1
      return 'AT_NEW'
    }),
    ensureSignMaterial: vi.fn(async (force?: boolean) => {
      counters.ensures.push(force)
      return null
    }),
    invalidateSignMaterial: vi.fn(async () => {
      counters.invalidations += 1
    }),
    clearSession: vi.fn(async () => {
      counters.clears += 1
      token = ''
      version += 1
    }),
  }
  return {
    session,
    counters,
    setToken(t: string, v: number) {
      token = t
      version = v
    },
    setRefreshToken(t: string) {
      refreshToken = t
    },
  }
}

function createEffects() {
  const effects = {
    notify: vi.fn(),
    onSessionExpired: vi.fn(),
    onMfaRequired: vi.fn(),
    onMfaVerifyFailed: vi.fn(),
    onAccountLocked: vi.fn(),
    onForbidden: vi.fn(async () => false),
    onCapabilityDenied: vi.fn(),
    onTransportError: vi.fn(),
    telemetry: vi.fn(),
  }
  // vi.fn() 的宽泛 Mock 类型与 typed effect 签名交集不直接兼容；运行时形状完全满足 EffectPorts。
  return effects as unknown as EffectPorts & typeof effects
}

/**
 * 与 admin 现行覆盖同型的测试替身（真实 admin 集合在 apps/admin 的测试里验证）。
 * 40122 已裁决删除 legacy 终态 override：这里也不含 40122，走 canonical capability。
 */
const ADMIN_LIKE: readonly CodePolicyOverride[] = [
  { code: Code.UNAUTHORIZED, class: 'business', action: 'business', notify: 'auto' },
  {
    code: Code.UNAUTHORIZED_BOT_VERIFY_FAILED,
    class: 'forbidden',
    action: 'forbidden',
    reason: 'capjsTokenInvalid',
    notify: 'never',
    message: 'Not Allowed',
  },
  { code: Code.UNAUTHORIZED_EXPIRED_SIGNATURE, invalidateSignMaterial: true },
  { code: Code.UNAUTHORIZED_MFA_REQUIRED, message: 'MFA Required' },
  { code: Code.UNAUTHORIZED_MFA_VERIFY_FAILED, message: 'MFA Verified' },
  { code: Code.UNAUTHORIZED_ACCOUNT_LOCKED, message: 'User Locked' },
]

interface HarnessOptions {
  token?: string
  admin?: boolean
  runtime?: Partial<BusinessRuntimeOptions>
}

/** 与 admin 首版端点覆盖同型：signKey 保留旧 admin 的 sign auto / 非静默语义。 */
const ADMIN_LIKE_ENDPOINTS = [
  {
    path: '/security/sign/aes-key',
    policy: {
      sign: 'auto' as const,
      refresh: 'auto' as const,
      signRetry: 'none' as const,
      duplicateAuthHeal: 'none' as const,
      sessionLifecycle: false,
      silent: false,
    },
  },
]

function createHarness(options: HarnessOptions = {}) {
  const fake = createFakeSession({ token: options.token ?? 'AT1', version: 1 })
  const effects = createEffects()
  const revoke = vi.fn(async () => undefined)
  const runtime = createBusinessRuntime({
    profile: 'test',
    session: fake.session,
    effects,
    revokeServerSession: revoke,
    ...(options.admin
      ? {
          codeOverrides: ADMIN_LIKE,
          signRetryExhausted: 'business' as const,
          endpoints: ADMIN_LIKE_ENDPOINTS,
        }
      : {}),
    ...options.runtime,
  })
  return {
    runtime,
    session: fake.session,
    counters: fake.counters,
    setToken: fake.setToken,
    effects,
    revoke,
  }
}

function sentState(accessToken: string | null = 'AT1', version: number | null = 1): RequestState {
  return withSentSession(createRequestState(), { accessToken, sessionVersion: version })
}

function context(overrides: Partial<InterpretContext> = {}): InterpretContext {
  return {
    method: 'POST',
    path: '/system/user/me/profile',
    state: sentState(),
    ...overrides,
  }
}

function envelope(code: number, extra: Record<string, unknown> = {}) {
  return { status: 200, body: { code, msg: `msg-${code}`, data: null, ...extra } }
}

async function expectThrow(promise: Promise<Interpretation>): Promise<BusinessRequestError> {
  const out = await promise
  expect(out.type).toBe('throw')
  if (out.type !== 'throw') throw new Error('expected throw interpretation')
  return out.error
}

function expectReplay(out: Interpretation) {
  expect(out.type).toBe('replay')
  if (out.type !== 'replay') throw new Error('expected replay interpretation')
  return out
}

function createCryptoTransforms() {
  let keyVersion = 0
  const calls = { recover: 0 }
  const transforms: RequestTransforms = {
    beforeSign(draft, state) {
      if (state.encrypted === true) return
      state.encrypted = true
      state.plainBody = { ...(draft.data as Record<string, unknown>) }
      const plain = (draft.data as { secret: string }).secret
      draft.data = { secret: `enc:k${keyVersion}:${plain}` }
    },
    recoverCrypto({ state, error }) {
      calls.recover += 1
      if (error.code !== 40011) return false
      if (state.plainBody === undefined) return false
      keyVersion += 1
      state.encrypted = false
      return true
    },
  }
  return { transforms, calls }
}

describe('runtime：成功与普通业务错误', () => {
  it('20000 → 解包 data；afterSuccess 可做字段解密', async () => {
    const h = createHarness({
      runtime: {
        transforms: {
          afterSuccess: (data) => ({ ...(data as Record<string, unknown>), decrypted: true }),
        },
      },
    })
    const out = await h.runtime.interpret(
      { status: 200, body: { code: 20000, data: { id: 1 } } },
      context(),
    )
    expect(out).toEqual({ type: 'success', data: { id: 1, decrypted: true } })
    expect(h.effects.notify).not.toHaveBeenCalled()
  })

  it('业务码 → BusinessRequestError(code/msg/meta/requestId/status/kind) + 最终失败 notify 一次', async () => {
    const h = createHarness()
    const error = await expectThrow(
      h.runtime.interpret(
        {
          status: 200,
          body: { code: 40099, msg: 'bad input', meta: { k: 'v' }, requestId: 'req-1' },
        },
        context(),
      ),
    )
    expect(isBusinessRequestError(error)).toBe(true)
    expect(error).toMatchObject({
      code: 40099,
      msg: 'bad input',
      meta: { k: 'v' },
      requestId: 'req-1',
      status: 200,
      kind: 'request-invalid',
      message: '[40099] bad input',
      method: 'POST',
      path: '/system/user/me/profile',
    })
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
    expect(h.effects.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'error',
        message: 'bad input',
        code: 40099,
        kind: 'request-invalid',
        requestId: 'req-1',
      }),
    )
    expect(h.effects.onSessionExpired).not.toHaveBeenCalled()
    expect(h.revoke).not.toHaveBeenCalled()
  })

  it('policy.notify=none → 静默（后台请求不 toast）', async () => {
    const h = createHarness()
    await expectThrow(h.runtime.interpret(envelope(40000), context({ policy: { notify: 'none' } })))
    expect(h.effects.notify).not.toHaveBeenCalled()
  })

  it('notify 端口抛错不影响业务结论（仍以原 BusinessRequestError 抛）', async () => {
    const h = createHarness()
    h.effects.notify.mockRejectedValueOnce(new Error('toast failed'))
    const error = await expectThrow(h.runtime.interpret(envelope(40000), context()))
    expect(error.code).toBe(40000)
  })
})

describe('runtime：陈旧会话守卫', () => {
  it('发出后 AT 变化 → 迟到 40101 不 refresh / 不重放 / 不 notify，抛 stale-session', async () => {
    const h = createHarness()
    h.setToken('AT2', 2) // 其它请求已刷新 / 换号
    const error = await expectThrow(
      h.runtime.interpret(envelope(40101), context({ state: sentState('AT1', 1) })),
    )
    expect(error.kind).toBe('stale-session')
    expect(error.code).toBe(40101)
    expect(h.session.refresh).not.toHaveBeenCalled()
    expect(h.effects.notify).not.toHaveBeenCalled()
    expect(h.counters.clears).toBe(0)
  })

  it('迟到业务错误也不 toast（无任何副作用）', async () => {
    const h = createHarness()
    h.setToken('AT2', 2)
    const error = await expectThrow(
      h.runtime.interpret(envelope(40099), context({ state: sentState('AT1', 1) })),
    )
    expect(error.kind).toBe('stale-session')
    expect(h.effects.notify).not.toHaveBeenCalled()
  })

  it('发出时匿名、当前已登录 → stale（旧匿名请求的错误不影响新会话）', async () => {
    const h = createHarness({ token: 'AT1' })
    const error = await expectThrow(
      h.runtime.interpret(envelope(40101), context({ state: sentState(null, 1) })),
    )
    expect(error.kind).toBe('stale-session')
    expect(h.session.refresh).not.toHaveBeenCalled()
  })

  it('发出时匿名、当前仍匿名 → 不 stale：40102 照常清态（恢复期 RT 过期）', async () => {
    const h = createHarness({ token: '' })
    const error = await expectThrow(
      h.runtime.interpret(envelope(40102), context({ state: sentState(null, 1) })),
    )
    expect(error.kind).toBe('session-terminal')
    expect(h.counters.clears).toBe(1)
    expect(h.effects.onSessionExpired).toHaveBeenCalledTimes(1)
    expect(h.effects.notify).not.toHaveBeenCalled()
  })
})

describe('runtime：40101 / 40120 刷新重放与每类一次预算', () => {
  it('40101 → session.refresh() 一次 → replay（refresh=1），中间不 notify', async () => {
    const h = createHarness()
    const out = expectReplay(await h.runtime.interpret(envelope(40101), context()))
    expect(out.kind).toBe('refresh')
    expect(out.state.attempts.refresh).toBe(1)
    expect(h.session.refresh).toHaveBeenCalledTimes(1)
    expect(h.effects.notify).not.toHaveBeenCalled()
    expect(h.effects.onSessionExpired).not.toHaveBeenCalled()
  })

  it('40120 同 40101；重放后仍 40101 → 预算耗尽，只 notify 一次并抛错（不无限刷新）', async () => {
    const h = createHarness()
    const first = expectReplay(await h.runtime.interpret(envelope(40120), context()))
    // 重放前 prepare 会以刷新后的会话重记 sent；这里手动模拟。
    const replayState = withSentSession(first.state, { accessToken: 'AT_NEW', sessionVersion: 2 })
    const error = await expectThrow(
      h.runtime.interpret(envelope(40120), context({ state: replayState })),
    )
    expect(error.code).toBe(40120)
    expect(h.session.refresh).toHaveBeenCalledTimes(1)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
    expect(h.counters.clears).toBe(0)
  })

  it('请求级 retry.refresh=0 禁止自动刷新（收窄）', async () => {
    const h = createHarness()
    const error = await expectThrow(
      h.runtime.interpret(envelope(40101), context({ policy: { retry: { refresh: 0 } } })),
    )
    expect(error.code).toBe(40101)
    expect(h.session.refresh).not.toHaveBeenCalled()
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('refresh 端点自身 40101：不递归刷新（端点 refresh:none），静默抛错', async () => {
    const h = createHarness()
    const error = await expectThrow(
      h.runtime.interpret(envelope(40101), context({ path: AuthRoutes.REFRESH })),
    )
    expect(error.code).toBe(40101)
    expect(h.session.refresh).not.toHaveBeenCalled()
    expect(h.effects.notify).not.toHaveBeenCalled()
  })

  it('刷新失败 40102（非 rotate）→ 单飞 endSession：clear + onSessionExpired，无 revoke、无 notify', async () => {
    const h = createHarness()
    vi.mocked(h.session.refresh).mockRejectedValueOnce(
      new BusinessRequestError({ code: 40102, msg: 'rt expired', kind: 'session-terminal' }),
    )
    const error = await expectThrow(h.runtime.interpret(envelope(40101), context()))
    expect(error.code).toBe(40102)
    expect(error.sessionEnded).toBe(true)
    expect(h.counters.clears).toBe(1)
    expect(h.revoke).not.toHaveBeenCalled()
    expect(h.effects.onSessionExpired).toHaveBeenCalledTimes(1)
    expect(h.effects.onSessionExpired).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'refresh-expired', code: 40102 }),
    )
    expect(h.effects.notify).not.toHaveBeenCalled()
  })

  it('刷新失败 40102 + revokeReason=rotate → 不清态、不 revoke、不 notify（多标签不互踢）', async () => {
    const h = createHarness()
    vi.mocked(h.session.refresh).mockRejectedValueOnce(
      new BusinessRequestError({
        code: 40102,
        msg: 'rotate grace',
        meta: { revokeReason: 'rotate' },
        kind: 'refresh-race',
      }),
    )
    const error = await expectThrow(h.runtime.interpret(envelope(40101), context()))
    expect(error.code).toBe(40102)
    expect(h.counters.clears).toBe(0)
    expect(h.revoke).not.toHaveBeenCalled()
    expect(h.effects.onSessionExpired).not.toHaveBeenCalled()
    expect(h.effects.notify).not.toHaveBeenCalled()
  })

  it('刷新失败 40102 + meta.revokeReason → onSessionExpired 原样透传 meta', async () => {
    const h = createHarness()
    vi.mocked(h.session.refresh).mockRejectedValueOnce(
      new BusinessRequestError({
        code: 40102,
        msg: 'rt expired',
        meta: { revokeReason: 'forceQuitOnline' },
        kind: 'session-terminal',
      }),
    )
    const error = await expectThrow(h.runtime.interpret(envelope(40101), context()))
    expect(error.code).toBe(40102)
    expect(error.sessionEnded).toBe(true)
    expect(h.effects.onSessionExpired).toHaveBeenCalledTimes(1)
    expect(h.effects.onSessionExpired).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'refresh-expired',
        code: 40102,
        meta: { revokeReason: 'forceQuitOnline' },
      }),
    )
  })

  it('刷新失败 40121 → 终态 + revoke（单飞，revoke once）', async () => {
    const h = createHarness()
    vi.mocked(h.session.refresh).mockRejectedValueOnce(
      new BusinessRequestError({ code: 40121, msg: 'client mismatch', kind: 'session-terminal' }),
    )
    const error = await expectThrow(h.runtime.interpret(envelope(40101), context()))
    expect(error.code).toBe(40121)
    expect(h.revoke).toHaveBeenCalledTimes(1)
    expect(h.revoke).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'client-mismatch', revoke: true }),
    )
    expect(h.counters.clears).toBe(1)
    expect(h.effects.onSessionExpired).toHaveBeenCalledTimes(1)
  })

  it('刷新失败：嵌套层已 endSession（sessionEnded=true）→ 不再二次清态 / 二次回调', async () => {
    const h = createHarness()
    vi.mocked(h.session.refresh).mockRejectedValueOnce(
      new BusinessRequestError({
        code: 40102,
        msg: 'rt expired',
        kind: 'session-terminal',
        sessionEnded: true,
      }),
    )
    await expectThrow(h.runtime.interpret(envelope(40101), context()))
    expect(h.counters.clears).toBe(0) // 嵌套层已清（本测试未真的清，只验证不再调用）
    expect(h.effects.onSessionExpired).not.toHaveBeenCalled()
  })

  it('刷新失败：网络 / 5xx 保留会话（不清态、不 notify、抛 transport 错误）', async () => {
    const h = createHarness()
    vi.mocked(h.session.refresh).mockRejectedValueOnce(
      new BusinessRequestError({ code: 0, msg: 'Network Error', kind: 'transport' }),
    )
    const error = await expectThrow(h.runtime.interpret(envelope(40101), context()))
    expect(error.kind).toBe('transport')
    expect(h.counters.clears).toBe(0)
    expect(h.effects.onSessionExpired).not.toHaveBeenCalled()
    expect(h.effects.notify).not.toHaveBeenCalled()
  })

  it('40122 canonical（能力拒绝）：刷新失败保留会话；admin 同型 override 也不再改回终态 + revoke', async () => {
    const canonical = createHarness()
    vi.mocked(canonical.session.refresh).mockRejectedValueOnce(
      new BusinessRequestError({ code: 40122, msg: 'not allowed', kind: 'capability' }),
    )
    await expectThrow(canonical.runtime.interpret(envelope(40101), context()))
    expect(canonical.counters.clears).toBe(0)
    expect(canonical.revoke).not.toHaveBeenCalled()

    const admin = createHarness({ admin: true })
    vi.mocked(admin.session.refresh).mockRejectedValueOnce(
      new BusinessRequestError({ code: 40122, msg: 'not allowed', kind: 'capability' }),
    )
    const error = await expectThrow(admin.runtime.interpret(envelope(40101), context()))
    expect(error).toMatchObject({ code: 40122, kind: 'capability' })
    expect(admin.revoke).not.toHaveBeenCalled()
    expect(admin.counters.clears).toBe(0)
    expect(admin.effects.onSessionExpired).not.toHaveBeenCalled()
  })

  it('并发刷新失败 40121 → 单飞 endSession：revoke / clear / 回调各一次', async () => {
    const h = createHarness()
    let releaseRevoke!: () => void
    h.revoke.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        releaseRevoke = resolve
      })
    })
    vi.mocked(h.session.refresh).mockRejectedValue(
      new BusinessRequestError({ code: 40121, msg: 'client mismatch', kind: 'session-terminal' }),
    )
    const pending = [
      h.runtime.interpret(envelope(40101), context()),
      h.runtime.interpret(envelope(40101), context()),
    ]
    await vi.waitFor(() => expect(h.revoke).toHaveBeenCalledTimes(1))
    releaseRevoke()
    const errors = await Promise.all(pending.map(expectThrow))
    expect(errors.every((e) => e.code === 40121)).toBe(true)
    expect(h.revoke).toHaveBeenCalledTimes(1)
    expect(h.counters.clears).toBe(1)
    expect(h.effects.onSessionExpired).toHaveBeenCalledTimes(1)
  })
})

describe('runtime：40112 / 40113 签名重放与耗尽', () => {
  it('40112 → invalidateSignMaterial + ensureSignMaterial(force=true) + replay（sign=1）', async () => {
    const h = createHarness()
    const out = expectReplay(await h.runtime.interpret(envelope(40112), context()))
    expect(out.kind).toBe('sign')
    expect(out.state.attempts.sign).toBe(1)
    expect(h.counters.invalidations).toBe(1)
    expect(h.counters.ensures).toEqual([true])
    expect(h.effects.notify).not.toHaveBeenCalled()
  })

  it('40113 canonical 只重放（不失效材料）；admin override 保留 re-key', async () => {
    const h = createHarness()
    expectReplay(await h.runtime.interpret(envelope(40113), context()))
    expect(h.counters.invalidations).toBe(0)
    expect(h.counters.ensures).toEqual([false])

    const admin = createHarness({ admin: true })
    expectReplay(await admin.runtime.interpret(envelope(40113), context()))
    expect(admin.counters.invalidations).toBe(1)
    expect(admin.counters.ensures).toEqual([true])
  })

  it('持久 40112：只重放一次；canonical 耗尽 → 终态清态（signature-invalid），不 notify', async () => {
    const h = createHarness()
    const first = expectReplay(await h.runtime.interpret(envelope(40112), context()))
    const error = await expectThrow(
      h.runtime.interpret(envelope(40112), context({ state: first.state })),
    )
    expect(error.code).toBe(40112)
    expect(error.retryExhausted).toBe('sign')
    expect(h.counters.ensures.length).toBe(1)
    expect(h.counters.clears).toBe(1)
    expect(h.effects.onSessionExpired).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'signature-invalid' }),
    )
    expect(h.effects.notify).not.toHaveBeenCalled()
  })

  it('持久 40112（admin）：signRetryExhausted=business → 不清态，只 notify 一次 + 抛错', async () => {
    const h = createHarness({ admin: true })
    const first = expectReplay(await h.runtime.interpret(envelope(40112), context()))
    const error = await expectThrow(
      h.runtime.interpret(envelope(40112), context({ state: first.state })),
    )
    expect(error.code).toBe(40112)
    expect(h.counters.clears).toBe(0)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('signKey 端点（/security/sign/aes-key）不自动 sign 重放（防死结）', async () => {
    const h = createHarness({ admin: true })
    const error = await expectThrow(
      h.runtime.interpret(envelope(40112), context({ path: '/security/sign/aes-key' })),
    )
    expect(error.code).toBe(40112)
    expect(h.counters.ensures.length).toBe(0)
    expect(h.counters.clears).toBe(0)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('签名材料 ensure 失败（非 BusinessRequestError）→ prepare kind 错误，不重放、不 notify', async () => {
    const h = createHarness()
    vi.mocked(h.session.ensureSignMaterial).mockRejectedValueOnce(new Error('signKey service down'))
    vi.mocked(h.session.invalidateSignMaterial).mockResolvedValueOnce(undefined)
    const error = await expectThrow(h.runtime.interpret(envelope(40112), context()))
    expect(error.kind).toBe('prepare')
    expect(error.message).toBe('signKey service down')
    expect(h.effects.notify).not.toHaveBeenCalled()
  })
})

describe('runtime：Sign v3 40125–40129（sessionKey / resign / terminal / business / signVersionFallback）', () => {
  const V3 = {
    required: Code.UNAUTHORIZED_SESSION_KEY_REQUIRED,
    invalid: Code.UNAUTHORIZED_SESSION_KEY_INVALID,
    revoked: Code.UNAUTHORIZED_SESSION_KEY_REVOKED,
    challengeInvalid: Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID,
    unsupported: Code.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED,
  } as const

  it('40125 → sessionKeyHeal.ensure() 一次 → replay(sessionKey)；不失效 v2 材料、不 notify', async () => {
    const ensure = vi.fn(async () => undefined)
    const h = createHarness({ runtime: { sessionKeyHeal: { ensure } } })
    const out = expectReplay(await h.runtime.interpret(envelope(V3.required), context()))
    expect(out.kind).toBe('sessionKey')
    expect(out.state.attempts.sessionKey).toBe(1)
    expect(ensure).toHaveBeenCalledTimes(1)
    expect(h.counters.invalidations).toBe(0)
    expect(h.counters.ensures).toEqual([])
    expect(h.effects.notify).not.toHaveBeenCalled()
  })

  it('持久 40125：ensure 只 1 次；耗尽不清态，notify 一次 + 抛错（kind=session-key）', async () => {
    const ensure = vi.fn(async () => undefined)
    const h = createHarness({ runtime: { sessionKeyHeal: { ensure } } })
    const first = expectReplay(await h.runtime.interpret(envelope(V3.required), context()))
    const error = await expectThrow(
      h.runtime.interpret(envelope(V3.required), context({ state: first.state })),
    )
    expect(error.code).toBe(V3.required)
    expect(error.kind).toBe('session-key')
    expect(ensure).toHaveBeenCalledTimes(1)
    expect(h.counters.clears).toBe(0)
    expect(h.effects.onSessionExpired).not.toHaveBeenCalled()
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('40125 无 sessionKeyHeal 端口 → 不 ensure v2 材料、不重放、notify 一次', async () => {
    const h = createHarness()
    const error = await expectThrow(h.runtime.interpret(envelope(V3.required), context()))
    expect(error.code).toBe(V3.required)
    expect(h.counters.ensures).toEqual([])
    expect(h.counters.invalidations).toBe(0)
    expect(h.counters.clears).toBe(0)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('40126 → 只重签一次（resign）；不 invalidate / 不 ensure 材料 / 不 notify；耗尽只 notify、不清态', async () => {
    const h = createHarness()
    const first = expectReplay(await h.runtime.interpret(envelope(V3.invalid), context()))
    expect(first.kind).toBe('resign')
    expect(first.state.attempts.resign).toBe(1)
    expect(h.counters.invalidations).toBe(0)
    expect(h.counters.ensures).toEqual([])
    expect(h.effects.notify).not.toHaveBeenCalled()

    const error = await expectThrow(
      h.runtime.interpret(envelope(V3.invalid), context({ state: first.state })),
    )
    expect(error.code).toBe(V3.invalid)
    expect(error.kind).toBe('signature')
    expect(h.counters.invalidations).toBe(0)
    expect(h.counters.ensures).toEqual([])
    expect(h.counters.clears).toBe(0)
    expect(h.effects.onSessionExpired).not.toHaveBeenCalled()
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('请求级 retry 可收窄 v3 自愈：retry.resign=0 时 40126 不重放', async () => {
    const h = createHarness()
    const error = await expectThrow(
      h.runtime.interpret(envelope(V3.invalid), context({ policy: { retry: { resign: 0 } } })),
    )
    expect(error.code).toBe(V3.invalid)
    expect(h.counters.clears).toBe(0)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('40127 → 终态 endReason=session-key-revoked（revoke=false）清态一次；不 notify', async () => {
    const h = createHarness()
    const error = await expectThrow(h.runtime.interpret(envelope(V3.revoked), context()))
    expect(error.code).toBe(V3.revoked)
    expect(error.kind).toBe('session-terminal')
    expect(h.counters.clears).toBe(1)
    expect(h.revoke).not.toHaveBeenCalled()
    expect(h.effects.onSessionExpired).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'session-key-revoked' }),
    )
    expect(h.effects.notify).not.toHaveBeenCalled()
  })

  it('40127 rotation_in_progress → business（V3R-02）：不清会话 / 不 revoke / 不触发终态；notify 一次 + 抛错', async () => {
    const h = createHarness()
    const error = await expectThrow(
      h.runtime.interpret(
        envelope(V3.revoked, { meta: { reason: 'rotation_in_progress' } }),
        context({ state: { ...sentState(), sentSignVersion: '3' as const } }),
      ),
    )
    expect(error.code).toBe(V3.revoked)
    expect(error.meta).toEqual({ reason: 'rotation_in_progress' })
    expect(error.kind).toBe('business')
    expect(h.counters.clears).toBe(0)
    expect(h.revoke).not.toHaveBeenCalled()
    expect(h.effects.onSessionExpired).not.toHaveBeenCalled()
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('40127 key_state_revoked（显式 reason）/ 缺 reason → 仍 terminal 清态', async () => {
    for (const meta of [{ reason: 'key_state_revoked' }, undefined]) {
      const h = createHarness()
      const error = await expectThrow(
        h.runtime.interpret(envelope(V3.revoked, meta === undefined ? {} : { meta }), context()),
      )
      expect(error.kind).toBe('session-terminal')
      expect(h.counters.clears).toBe(1)
      expect(h.effects.onSessionExpired).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'session-key-revoked' }),
      )
    }
  })

  it('40128 → business：不重放 / 不清态，notify 一次 + 抛错', async () => {
    const h = createHarness()
    const error = await expectThrow(h.runtime.interpret(envelope(V3.challengeInvalid), context()))
    expect(error.code).toBe(V3.challengeInvalid)
    expect(error.kind).toBe('business')
    expect(h.counters.clears).toBe(0)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('40129 → fallbackToV2()=true → replay(signVersionFallback) 一次；耗尽 / false → notify + 抛错、不清态', async () => {
    const fallbackToV2 = vi.fn(async () => true)
    const h = createHarness({ runtime: { signVersionFallback: { fallbackToV2 } } })
    const first = expectReplay(await h.runtime.interpret(envelope(V3.unsupported), context()))
    expect(first.kind).toBe('signVersionFallback')
    expect(first.state.attempts.signVersionFallback).toBe(1)
    expect(fallbackToV2).toHaveBeenCalledTimes(1)
    expect(h.counters.ensures).toEqual([])
    expect(h.effects.notify).not.toHaveBeenCalled()

    const error = await expectThrow(
      h.runtime.interpret(envelope(V3.unsupported), context({ state: first.state })),
    )
    expect(error.code).toBe(V3.unsupported)
    expect(error.kind).toBe('sign-version')
    expect(fallbackToV2).toHaveBeenCalledTimes(1)
    expect(h.counters.clears).toBe(0)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)

    const noSwitch = createHarness({
      runtime: { signVersionFallback: { fallbackToV2: () => false } },
    })
    const refused = await expectThrow(
      noSwitch.runtime.interpret(envelope(V3.unsupported), context()),
    )
    expect(refused.code).toBe(V3.unsupported)
    expect(noSwitch.counters.clears).toBe(0)
    expect(noSwitch.effects.notify).toHaveBeenCalledTimes(1)
  })
})

describe('runtime：V3R-06 — v3 / v3-pre 请求收到 40112 → signVersionFallback 回 v2（不失效材料）', () => {
  const v3State = (): RequestState => ({ ...sentState(), sentSignVersion: '3' })

  it('sent v3 + 40112 → fallbackToV2({code:40112}) → replay(signVersionFallback) 一次；不 invalidate / 不 ensure / 不清态', async () => {
    const fallbackToV2 = vi.fn(async () => true)
    const h = createHarness({
      admin: true,
      runtime: { signVersionFallback: { fallbackToV2 } },
    })
    const first = expectReplay(
      await h.runtime.interpret(
        envelope(Code.UNAUTHORIZED_INVALID_SIGNATURE),
        context({ state: v3State() }),
      ),
    )
    expect(first.kind).toBe('signVersionFallback')
    expect(first.state.attempts.signVersionFallback).toBe(1)
    expect(fallbackToV2).toHaveBeenCalledExactlyOnceWith({
      code: Code.UNAUTHORIZED_INVALID_SIGNATURE,
    })
    expect(h.counters.invalidations).toBe(0)
    expect(h.counters.ensures).toEqual([])
    expect(h.counters.clears).toBe(0)
    expect(h.effects.notify).not.toHaveBeenCalled()

    // 重放仍 40112（预算已耗尽）→ 不再调用端口；notify + 抛 sign-version，仍不失效材料 / 不清态。
    const error = await expectThrow(
      h.runtime.interpret(
        envelope(Code.UNAUTHORIZED_INVALID_SIGNATURE),
        context({ state: first.state }),
      ),
    )
    expect(error.code).toBe(Code.UNAUTHORIZED_INVALID_SIGNATURE)
    expect(error.kind).toBe('sign-version')
    expect(fallbackToV2).toHaveBeenCalledTimes(1)
    expect(h.counters.invalidations).toBe(0)
    expect(h.counters.ensures).toEqual([])
    expect(h.counters.clears).toBe(0)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('sent v2 + 40112 → 原 v2 自愈不变（sign：invalidateSignMaterial + ensureSignMaterial(force) + 重放）', async () => {
    const fallbackToV2 = vi.fn(async () => true)
    const h = createHarness({
      admin: true,
      runtime: { signVersionFallback: { fallbackToV2 } },
    })
    const out = expectReplay(
      await h.runtime.interpret(
        envelope(Code.UNAUTHORIZED_INVALID_SIGNATURE),
        context({ state: { ...sentState(), sentSignVersion: '2' } }),
      ),
    )
    expect(out.kind).toBe('sign')
    expect(fallbackToV2).not.toHaveBeenCalled()
    expect(h.counters.invalidations).toBe(1)
    expect(h.counters.ensures).toEqual([true])
  })

  it('sent v3 + 40112 + 端口拒绝（auto 关闭 / required）→ 不降级、不失效材料、不清态；notify + sign-version 错误', async () => {
    const fallbackToV2 = vi.fn(async () => false)
    const h = createHarness({
      admin: true,
      runtime: { signVersionFallback: { fallbackToV2 } },
    })
    const error = await expectThrow(
      h.runtime.interpret(
        envelope(Code.UNAUTHORIZED_INVALID_SIGNATURE),
        context({ state: v3State() }),
      ),
    )
    expect(error.code).toBe(Code.UNAUTHORIZED_INVALID_SIGNATURE)
    expect(error.kind).toBe('sign-version')
    expect(fallbackToV2).toHaveBeenCalledTimes(1)
    expect(h.counters.invalidations).toBe(0)
    expect(h.counters.ensures).toEqual([])
    expect(h.counters.clears).toBe(0)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('端点 signRetry=none（生命周期端点）→ v3 40112 不进入 fallback、不失效材料；notify + 抛错', async () => {
    const fallbackToV2 = vi.fn(async () => true)
    const h = createHarness({
      admin: true,
      runtime: {
        signVersionFallback: { fallbackToV2 },
        endpoints: [{ path: '/x', policy: { signRetry: 'none' } }],
      },
    })
    const error = await expectThrow(
      h.runtime.interpret(
        envelope(Code.UNAUTHORIZED_INVALID_SIGNATURE),
        context({ path: '/x', state: v3State() }),
      ),
    )
    expect(error.code).toBe(Code.UNAUTHORIZED_INVALID_SIGNATURE)
    expect(fallbackToV2).not.toHaveBeenCalled()
    expect(h.counters.invalidations).toBe(0)
    expect(h.counters.clears).toBe(0)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('sent v3 + 40112 on /auth/session-key/status → 不走 fallback（防各端 fallback 的 status 探针递归）', async () => {
    const fallbackToV2 = vi.fn(async () => true)
    const h = createHarness({
      admin: true,
      runtime: {
        signVersionFallback: { fallbackToV2 },
        endpoints: [
          { path: AuthRoutes.SESSION_KEY_STATUS, policy: { signRetry: 'none', silent: true } },
        ],
      },
    })
    const error = await expectThrow(
      h.runtime.interpret(
        envelope(Code.UNAUTHORIZED_INVALID_SIGNATURE),
        context({ path: AuthRoutes.SESSION_KEY_STATUS, state: v3State() }),
      ),
    )
    expect(error.code).toBe(Code.UNAUTHORIZED_INVALID_SIGNATURE)
    expect(fallbackToV2).not.toHaveBeenCalled()
    expect(h.counters.invalidations).toBe(0)
    expect(h.counters.ensures).toEqual([])
    expect(h.counters.clears).toBe(0)
    expect(h.effects.notify).not.toHaveBeenCalled()
  })
})

describe('runtime：sentSignVersion 记录（V3R-06 的 sent-scope 依据）', () => {
  it('prepare 按本次 signer 返回记录 3 / 2 / undefined；重放降级为 v2 时清除上一轮 3', async () => {
    const fake = createFakeSession({ token: 'AT1', version: 1 })
    let mode: '3' | '2' | 'empty' | 'envelope-only' = '3'
    const runtime = createBusinessRuntime({
      profile: 'test',
      session: fake.session,
      effects: createEffects(),
      revokeServerSession: vi.fn(async () => undefined),
      signer: {
        sign: (): Record<string, string> => {
          if (mode === '3') {
            return {
              'X-Sign-Version': '3',
              'X-Sign': `v3.sk1-${'A'.repeat(16)}.${'a'.repeat(86)}`,
              'X-Timestamp': '1',
              'X-Nonce': 'n',
            }
          }
          if (mode === 'envelope-only') {
            return {
              'X-Sign': `v3.pk1-${'B'.repeat(16)}.${'b'.repeat(86)}`,
              'X-Timestamp': '1',
              'X-Nonce': 'n',
            }
          }
          if (mode === '2') {
            return {
              'X-Sign-Version': '2',
              'X-Sign': `v2.e1.${'a'.repeat(64)}`,
              'X-Timestamp': '1',
              'X-Nonce': 'n',
            }
          }
          return { 'X-Sign': '', 'X-Timestamp': '1', 'X-Nonce': 'n' }
        },
      },
    })
    const draft: RequestDraft = { method: 'GET', url: '/x', path: '/x', headers: {}, policy: {} }

    const p3 = await runtime.prepare(draft, createRequestState())
    expect(p3.state.sentSignVersion).toBe('3')

    // v3-pre（无版本头但 v3.pk1- 信封）同样记录 3。
    mode = 'envelope-only'
    const pPre = await runtime.prepare(draft, { ...p3.state })
    expect(pPre.state.sentSignVersion).toBe('3')

    // 40112 fallback 后重放：本次 signer 返回 v2 → 覆盖为 2（不能残留上一轮 3）。
    mode = '2'
    const p2 = await runtime.prepare(draft, { ...pPre.state })
    expect(p2.state.sentSignVersion).toBe('2')

    // 无密钥空签（无版本头 / 空 X-Sign）→ 清除字段（不是 v3）。
    mode = 'empty'
    const pEmpty = await runtime.prepare(draft, { ...p2.state })
    expect(pEmpty.state.sentSignVersion).toBeUndefined()
    expect('sentSignVersion' in pEmpty.state).toBe(false)
  })
})

describe('runtime：40109 重复认证自愈（单飞 endSession + 预算）', () => {
  it('40109 → endSession(reason=duplicate-auth, revoke=true) → 清态 + 回调一次，不 notify', async () => {
    const h = createHarness()
    const error = await expectThrow(h.runtime.interpret(envelope(40109), context()))
    expect(error.code).toBe(40109)
    expect(error.kind).toBe('duplicate-auth')
    expect(h.revoke).toHaveBeenCalledTimes(1)
    expect(h.revoke).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'duplicate-auth', revoke: true, code: 40109 }),
    )
    expect(h.counters.clears).toBe(1)
    expect(h.effects.onSessionExpired).toHaveBeenCalledTimes(1)
    expect(h.effects.onSessionExpired).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'duplicate-auth', code: 40109 }),
    )
    expect(h.effects.notify).not.toHaveBeenCalled()
  })

  it('匿名登录撞 40109（旧会话残留）→ 不 stale，仍自愈（revoke + clear + 回调）', async () => {
    const h = createHarness({ token: '' })
    const error = await expectThrow(
      h.runtime.interpret(envelope(40109), context({ state: sentState(null, 1) })),
    )
    expect(error.code).toBe(40109)
    expect(h.revoke).toHaveBeenCalledTimes(1)
    expect(h.counters.clears).toBe(1)
    expect(h.effects.onSessionExpired).toHaveBeenCalledTimes(1)
  })

  it('请求级 heal.duplicateAuth=false（QR / 桌面登录 / signout）→ 不自愈，只 notify + 抛错', async () => {
    const h = createHarness()
    const error = await expectThrow(
      h.runtime.interpret(envelope(40109), context({ policy: { heal: { duplicateAuth: false } } })),
    )
    expect(error.code).toBe(40109)
    expect(h.revoke).not.toHaveBeenCalled()
    expect(h.counters.clears).toBe(0)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('signout 端点自身 40109 → 不递归自愈、静默抛错', async () => {
    const h = createHarness()
    const error = await expectThrow(
      h.runtime.interpret(envelope(40109), context({ path: AuthRoutes.SIGNOUT })),
    )
    expect(error.code).toBe(40109)
    expect(h.revoke).not.toHaveBeenCalled()
    expect(h.counters.clears).toBe(0)
    expect(h.effects.notify).not.toHaveBeenCalled()
  })
})

describe('runtime：终态 / 能力拒绝 / 流程信号', () => {
  it('40121 → revoke(true) → clear → onSessionExpired(client-mismatch)，不 notify', async () => {
    const h = createHarness()
    const error = await expectThrow(h.runtime.interpret(envelope(40121), context()))
    expect(error.code).toBe(40121)
    expect(error.kind).toBe('session-terminal')
    expect(h.revoke).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'client-mismatch', revoke: true }),
    )
    expect(h.counters.clears).toBe(1)
    expect(h.effects.onSessionExpired).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'client-mismatch' }),
    )
    expect(h.effects.notify).not.toHaveBeenCalled()
  })

  it('40123 / 40124 不 revoke（服务端已撤会话），清态 + 回调', async () => {
    for (const [code, reason] of [
      [40123, 'session-absolute-expired'],
      [40124, 'rt-reuse'],
    ] as const) {
      const h = createHarness()
      await expectThrow(h.runtime.interpret(envelope(code), context()))
      expect(h.revoke, String(code)).not.toHaveBeenCalled()
      expect(h.counters.clears, String(code)).toBe(1)
      expect(h.effects.onSessionExpired, String(code)).toHaveBeenCalledWith(
        expect.objectContaining({ reason }),
      )
    }
  })

  it('40122 canonical → onCapabilityDenied（保留会话、不 revoke、不 notify）；admin 同型 override 同 canonical', async () => {
    const canonical = createHarness()
    const capError = await expectThrow(canonical.runtime.interpret(envelope(40122), context()))
    expect(capError.kind).toBe('capability')
    expect(canonical.effects.onCapabilityDenied).toHaveBeenCalledTimes(1)
    expect(canonical.counters.clears).toBe(0)
    expect(canonical.revoke).not.toHaveBeenCalled()
    expect(canonical.effects.notify).not.toHaveBeenCalled()

    const admin = createHarness({ admin: true })
    const adminError = await expectThrow(admin.runtime.interpret(envelope(40122), context()))
    expect(adminError).toMatchObject({ code: 40122, kind: 'capability' })
    expect(admin.effects.onCapabilityDenied).toHaveBeenCalledTimes(1)
    expect(admin.revoke).not.toHaveBeenCalled()
    expect(admin.counters.clears).toBe(0)
    expect(admin.effects.onSessionExpired).not.toHaveBeenCalled()
    expect(admin.effects.notify).not.toHaveBeenCalled()
  })

  it('40100 canonical 清态；admin override 保留 legacy（只 toast + 抛错，不清态）', async () => {
    const canonical = createHarness()
    await expectThrow(canonical.runtime.interpret(envelope(40100), context()))
    expect(canonical.counters.clears).toBe(1)
    expect(canonical.revoke).not.toHaveBeenCalled()

    const admin = createHarness({ admin: true })
    const error = await expectThrow(admin.runtime.interpret(envelope(40100), context()))
    expect(error.code).toBe(40100)
    expect(error.kind).toBe('business')
    expect(admin.counters.clears).toBe(0)
    expect(admin.effects.onSessionExpired).not.toHaveBeenCalled()
    expect(admin.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('40114 / 40115 / 40118 → 端口路由 + 固定文案 + 不 notify、不清态', async () => {
    const cases = [
      [40114, 'onMfaRequired', 'MFA Required'],
      [40115, 'onMfaVerifyFailed', 'MFA Verified'],
      [40118, 'onAccountLocked', 'User Locked'],
    ] as const
    for (const [code, effect, message] of cases) {
      const h = createHarness({ admin: true })
      const error = await expectThrow(
        h.runtime.interpret(envelope(code, { meta: { a: 1 } }), context()),
      )
      expect(error.message, String(code)).toBe(message)
      expect(h.effects[effect], String(code)).toHaveBeenCalledTimes(1)
      expect(h.effects.notify, String(code)).not.toHaveBeenCalled()
      expect(h.counters.clears, String(code)).toBe(0)
    }
  })

  it('流程 effect 抛错不改变业务结论（仍抛原 BusinessRequestError）', async () => {
    const h = createHarness({ admin: true })
    h.effects.onMfaRequired.mockRejectedValueOnce(new Error('router failed'))
    const error = await expectThrow(h.runtime.interpret(envelope(40114), context()))
    expect(error.code).toBe(40114)
    expect(error.message).toBe('MFA Required')
  })
})

describe('runtime：CAP / step-up / deviceReset / forbidden', () => {
  it('40116 → cap.solve(code, meta, usedToken) 一次 → replay（cap=1）；二次 40116 预算耗尽 → notify + 抛错', async () => {
    const solve = vi.fn(async () => true)
    const h = createHarness({ runtime: { cap: { getToken: () => 'cap-token', solve } } })
    const first = expectReplay(
      await h.runtime.interpret(envelope(40116, { meta: { challenge: 'x' } }), context()),
    )
    expect(first.kind).toBe('cap')
    expect(first.state.attempts.cap).toBe(1)
    expect(solve).toHaveBeenCalledWith({
      code: 40116,
      meta: { challenge: 'x' },
      usedToken: 'cap-token',
    })
    expect(h.effects.notify).not.toHaveBeenCalled()

    const error = await expectThrow(
      h.runtime.interpret(envelope(40116), context({ state: first.state })),
    )
    expect(error.code).toBe(40116)
    expect(solve).toHaveBeenCalledTimes(1)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('40117 无感刷新失败（solve=false / 抛错）→ 保留会话、不重放、notify 一次', async () => {
    const solve = vi.fn(async () => false)
    const h = createHarness({ runtime: { cap: { getToken: () => null, solve } } })
    const error = await expectThrow(h.runtime.interpret(envelope(40117), context()))
    expect(error.code).toBe(40117)
    expect(solve).toHaveBeenCalledTimes(1)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
    expect(h.counters.clears).toBe(0)

    const throwing = createHarness({
      runtime: {
        cap: {
          getToken: () => null,
          solve: vi.fn(async () => {
            throw new Error('wasm blocked')
          }),
        },
      },
    })
    const error2 = await expectThrow(throwing.runtime.interpret(envelope(40116), context()))
    expect(error2.code).toBe(40116)
    expect(throwing.effects.notify).toHaveBeenCalledTimes(1)
    expect(throwing.counters.clears).toBe(0)
  })

  it('40111 canonical 走 cap solver；admin override → forbidden(capjsTokenInvalid) + Not Allowed 文案', async () => {
    const canonical = createHarness({
      runtime: { cap: { getToken: () => null, solve: vi.fn(async () => true) } },
    })
    const canonicalOut = expectReplay(await canonical.runtime.interpret(envelope(40111), context()))
    expect(canonicalOut.kind).toBe('cap')

    const admin = createHarness({ admin: true })
    admin.effects.onForbidden.mockResolvedValueOnce(true)
    const error = await expectThrow(admin.runtime.interpret(envelope(40111), context()))
    expect(admin.effects.onForbidden).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'capjsTokenInvalid', code: 40111 }),
    )
    expect(error.message).toBe('Not Allowed')
    expect(admin.effects.notify).not.toHaveBeenCalled()
  })

  it('40119 → stepUp.verify(meta) 成功 → replay（stepUp=1）；失败 / 无端口 → notify + 抛错', async () => {
    const verify = vi.fn(async () => true)
    const h = createHarness({ runtime: { stepUp: { verify } } })
    const out = expectReplay(
      await h.runtime.interpret(envelope(40119, { meta: { level: 'high' } }), context()),
    )
    expect(out.kind).toBe('stepUp')
    expect(out.state.attempts.stepUp).toBe(1)
    expect(verify).toHaveBeenCalledWith({ meta: { level: 'high' }, code: 40119 })
    expect(h.effects.notify).not.toHaveBeenCalled()

    const cancelled = createHarness({ runtime: { stepUp: { verify: vi.fn(async () => false) } } })
    const error = await expectThrow(cancelled.runtime.interpret(envelope(40119), context()))
    expect(error.code).toBe(40119)
    expect(cancelled.effects.notify).toHaveBeenCalledTimes(1)
    expect(cancelled.counters.clears).toBe(0)

    const noPort = createHarness()
    await expectThrow(noPort.runtime.interpret(envelope(40119), context()))
    expect(noPort.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('40119 → stepUp 返回一次性 ticket → replay state 带 sensitiveTicket；再次 40119 不循环', async () => {
    const verify = vi.fn(async () => ({ ticket: 'st_test-ticket-value', expiresAt: 123 }))
    const h = createHarness({ runtime: { stepUp: { verify } } })
    const out = expectReplay(
      await h.runtime.interpret(envelope(40119, { meta: { challengeId: 'sc_x' } }), context()),
    )
    expect(out.kind).toBe('stepUp')
    expect(out.state.attempts.stepUp).toBe(1)
    expect(out.state.sensitiveTicket).toBe('st_test-ticket-value')
    expect(verify).toHaveBeenCalledWith({ meta: { challengeId: 'sc_x' }, code: 40119 })

    // 重放后仍 40119：stepUp 预算已耗尽 → 不再 verify / 不再重放（不会无限循环）。
    const error = await expectThrow(
      h.runtime.interpret(
        envelope(40119, { meta: { challengeId: 'sc_y' } }),
        context({ state: out.state }),
      ),
    )
    expect(error.code).toBe(40119)
    expect(verify).toHaveBeenCalledTimes(1)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('state.sensitiveTicket → prepare 在 signer 之前写 X-Sign-Ticket；无 ticket 不出现', async () => {
    const seenHeaders: Array<Record<string, string>> = []
    const fake = createFakeSession({ token: 'AT1' })
    const runtime = createBusinessRuntime({
      profile: 'test',
      session: fake.session,
      env: {
        profile: 'test',
        requestHeaders: () => ({ 'x-client-type': 'admin-web' }),
      },
      signer: {
        sign: (input) => {
          seenHeaders.push({ ...input.headers })
          return { 'X-Sign': 'sig-1' }
        },
      },
    })
    const draft: RequestDraft = {
      method: 'POST',
      url: '/x',
      path: '/x',
      data: { a: 1 },
      headers: {},
      policy: {},
    }

    const withTicket = await runtime.prepare(draft, createRequestState({ sensitiveTicket: 'st_1' }))
    expect(withTicket.draft.headers['X-Sign-Ticket']).toBe('st_1')
    expect(seenHeaders[0]?.['X-Sign-Ticket']).toBe('st_1')

    const without = await runtime.prepare(draft, createRequestState())
    expect(without.draft.headers['X-Sign-Ticket']).toBeUndefined()
    expect(seenHeaders[1]?.['X-Sign-Ticket']).toBeUndefined()
  })

  it('40605 → deviceReset.reset() 成功 → replay；失败 → onForbidden(device)，handled 则不 notify', async () => {
    const reset = vi.fn(async () => undefined)
    const ok = createHarness({ runtime: { deviceReset: { reset } } })
    const out = expectReplay(await ok.runtime.interpret(envelope(40605), context()))
    expect(out.kind).toBe('deviceReset')
    expect(out.state.attempts.deviceReset).toBe(1)
    expect(ok.effects.onForbidden).not.toHaveBeenCalled()

    const failing = createHarness({
      runtime: {
        deviceReset: {
          reset: vi.fn(async () => {
            throw new Error('initial failed')
          }),
        },
      },
    })
    failing.effects.onForbidden.mockResolvedValueOnce(true)
    const error = await expectThrow(failing.runtime.interpret(envelope(40605), context()))
    expect(error.code).toBe(40605)
    expect(failing.effects.onForbidden).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'device', code: 40605 }),
    )
    expect(failing.effects.notify).not.toHaveBeenCalled()
    expect(failing.counters.clears).toBe(0)

    const unhandled = createHarness({
      runtime: {
        deviceReset: {
          reset: vi.fn(async () => {
            throw new Error('initial failed')
          }),
        },
      },
    })
    await expectThrow(unhandled.runtime.interpret(envelope(40605), context()))
    expect(unhandled.effects.onForbidden).toHaveBeenCalledTimes(1)
    expect(unhandled.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('forbidden：onForbidden 返回 true → 不 notify；返回 false / 抛错 → notify 一次；40105 带 reason=noPermission', async () => {
    const handled = createHarness()
    handled.effects.onForbidden.mockResolvedValueOnce(true)
    const error = await expectThrow(handled.runtime.interpret(envelope(40105), context()))
    expect(handled.effects.onForbidden).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'noPermission', code: 40105 }),
    )
    expect(handled.effects.notify).not.toHaveBeenCalled()
    expect(error.message).toBe('[40105] msg-40105')

    const unhandled = createHarness()
    await expectThrow(unhandled.runtime.interpret(envelope(40300), context()))
    expect(unhandled.effects.onForbidden).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'forbidden', code: 40300 }),
    )
    expect(unhandled.effects.notify).toHaveBeenCalledTimes(1)
    expect(unhandled.counters.clears).toBe(0)

    const broken = createHarness()
    broken.effects.onForbidden.mockRejectedValueOnce(new Error('route failed'))
    const brokenError = await expectThrow(broken.runtime.interpret(envelope(40106), context()))
    expect(brokenError.code).toBe(40106)
    expect(broken.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('42900 canonical → rate-limited notify；42901 → 不重试、保留会话', async () => {
    const h = createHarness()
    const error = await expectThrow(h.runtime.interpret(envelope(42900), context()))
    expect(error.code).toBe(42900)
    expect(error.kind).toBe('rate-limited')
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
    expect(h.counters.clears).toBe(0)
  })
})

describe('runtime：40011 / 40012 加解密自愈（预算 1 + 重放用 state 恢复明文）', () => {
  it('40011：recoverCrypto 在重放 state 恢复 plainBody 并置 encrypted=false；下一轮用新密钥重新加密（单层新信封）；二次 40011 抛错', async () => {
    const crypto = createCryptoTransforms()
    const h = createHarness({ runtime: { transforms: crypto.transforms } })
    const baseDraft: RequestDraft = {
      method: 'POST',
      url: '/system/user/lock/preference',
      path: '/system/user/lock/preference',
      data: { secret: 'p@ss' },
      headers: {},
      policy: {},
    }
    const prepared = await h.runtime.prepare(baseDraft)
    expect(prepared.draft.data).toEqual({ secret: 'enc:k0:p@ss' })
    expect(prepared.state.encrypted).toBe(true)
    expect(prepared.state.plainBody).toEqual({ secret: 'p@ss' })

    const out = expectReplay(
      await h.runtime.interpret(envelope(40011, { msg: 'RSA decrypt failed' }), {
        method: 'POST',
        path: '/system/user/lock/preference',
        state: prepared.state,
      }),
    )
    expect(out.kind).toBe('crypto')
    expect(out.state.attempts.crypto).toBe(1)
    expect(out.state.encrypted).toBe(false)
    expect(out.state.plainBody).toEqual({ secret: 'p@ss' })
    expect(crypto.calls.recover).toBe(1)
    expect(h.effects.notify).not.toHaveBeenCalled()
    expect(h.counters.clears).toBe(0)

    // 模拟 axios 适配器：重放 config.data 用 state.plainBody（encrypted=false），prepare 重新加密。
    const replayDraft: RequestDraft = { ...baseDraft, data: out.state.plainBody }
    const prepared2 = await h.runtime.prepare(replayDraft, out.state)
    expect(prepared2.draft.data).toEqual({ secret: 'enc:k1:p@ss' }) // 新密钥 k1、只包一层（不是 enc:k1:enc:k0:...）
    expect(prepared2.state.encrypted).toBe(true)
    expect(prepared2.state.plainBody).toEqual({ secret: 'p@ss' })

    // 重放仍 40011 → crypto 预算耗尽：不再重放、只 notify 一次并抛错。
    const error = await expectThrow(
      h.runtime.interpret(envelope(40011, { msg: 'RSA decrypt failed' }), {
        method: 'POST',
        path: '/system/user/lock/preference',
        state: prepared2.state,
      }),
    )
    expect(error.code).toBe(40011)
    expect(error.message).toBe('[40011] RSA decrypt failed')
    expect(crypto.calls.recover).toBe(1)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('40011 但 state 无 plainBody → recoverCrypto 返回 false，不重放（避免无限 40011）', async () => {
    let recovered = 0
    const h = createHarness({
      runtime: {
        transforms: {
          recoverCrypto: ({ state }) => {
            recovered += 1
            return state.plainBody !== undefined
          },
        },
      },
    })
    const error = await expectThrow(h.runtime.interpret(envelope(40011), context()))
    expect(error.code).toBe(40011)
    expect(recovered).toBe(1)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('40012 → recoverCrypto 返回 true → replay（crypto=1）；40012 无 transforms → 普通业务错误 notify', async () => {
    const recoverCrypto = vi.fn(async () => true)
    const h = createHarness({ runtime: { transforms: { recoverCrypto } } })
    const out = expectReplay(await h.runtime.interpret(envelope(40012), context()))
    expect(out.kind).toBe('crypto')
    expect(recoverCrypto).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.objectContaining({ code: 40012 }) }),
    )
    expect(h.effects.notify).not.toHaveBeenCalled()

    const plain = createHarness()
    const error = await expectThrow(plain.runtime.interpret(envelope(40012), context()))
    expect(error.code).toBe(40012)
    expect(plain.effects.notify).toHaveBeenCalledTimes(1)
  })
})

describe('runtime：raw / 无信封 HTTP status / 传输错误 / 取消', () => {
  it('raw 模式：2xx 直接返回 body（不解信封、不解密）', async () => {
    const h = createHarness()
    const out = await h.runtime.interpret(
      { status: 200, body: { raw: true } },
      context({ policy: { response: 'raw' } }),
    )
    expect(out).toEqual({ type: 'success', data: { raw: true } })
  })

  it('无信封 502 → http/business：不重试、不清态、notify 一次 + 抛 [502] HTTP 502', async () => {
    const h = createHarness()
    const error = await expectThrow(
      h.runtime.interpret({ status: 502, body: '<html>bad gateway</html>' }, context()),
    )
    expect(error.code).toBe(502)
    expect(error.kind).toBe('http')
    expect(error.message).toBe('[502] HTTP 502')
    expect(h.effects.notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'HTTP 502', code: 502 }),
    )
    expect(h.counters.clears).toBe(0)
  })

  it('无信封 401 → 终态（revoke + clear + 回调），不 notify', async () => {
    const h = createHarness()
    const error = await expectThrow(
      h.runtime.interpret({ status: 401, body: 'Unauthorized' }, context()),
    )
    expect(error.code).toBe(401)
    expect(h.revoke).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'unauthenticated', revoke: true }),
    )
    expect(h.counters.clears).toBe(1)
    expect(h.effects.notify).not.toHaveBeenCalled()
  })

  it('network Error → onTransportError(network) + transport 错误；不清态、不 notify、不重试', async () => {
    const h = createHarness()
    const out = await h.runtime.handleTransportError(new Error('Network Error'))
    expect(out.type).toBe('throw')
    if (out.type !== 'throw') throw new Error('expected throw')
    expect(out.error.kind).toBe('transport')
    expect(h.effects.onTransportError).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'network' }),
    )
    expect(h.effects.notify).not.toHaveBeenCalled()
    expect(h.counters.clears).toBe(0)
    expect(h.session.refresh).not.toHaveBeenCalled()
  })

  it('超时（ECONNABORTED）→ onTransportError(timeout)；保留会话', async () => {
    const h = createHarness()
    const out = await h.runtime.handleTransportError({
      code: 'ECONNABORTED',
      message: 'timeout of 10000ms exceeded',
    })
    expect(out.type).toBe('throw')
    if (out.type !== 'throw') throw new Error('expected throw')
    expect(out.error.kind).toBe('transport')
    expect(h.effects.onTransportError).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'timeout' }),
    )
    expect(h.counters.clears).toBe(0)
  })

  it('cancel（CanceledError / ERR_CANCELED）→ 原样归类 canceled，无任何副作用', async () => {
    const h = createHarness()
    const out = await h.runtime.handleTransportError({
      name: 'CanceledError',
      code: 'ERR_CANCELED',
      message: 'canceled',
    })
    expect(out.type).toBe('throw')
    if (out.type !== 'throw') throw new Error('expected throw')
    expect(out.error.kind).toBe('canceled')
    expect(h.effects.onTransportError).not.toHaveBeenCalled()
    expect(h.effects.notify).not.toHaveBeenCalled()
    expect(h.counters.clears).toBe(0)
  })

  it('请求准备错误（kind=prepare）→ handleTransportError 提示一次，不清态', async () => {
    const h = createHarness({ admin: true })
    const prepareError = new BusinessRequestError({
      code: 0,
      msg: 'sign failed',
      message: 'sign failed',
      kind: 'prepare',
    })
    const out = await h.runtime.handleTransportError(prepareError)
    expect(out.type).toBe('throw')
    if (out.type !== 'throw') throw new Error('expected throw')
    expect(out.error).toBe(prepareError)
    expect(h.effects.notify).toHaveBeenCalledTimes(1)
    expect(h.effects.notify).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'prepare', message: 'sign failed' }),
    )
    expect(h.counters.clears).toBe(0)
  })

  it('带 response 的非 axios 错误 → 走 interpret 的 raw status 映射（不重复 notify）', async () => {
    const h = createHarness()
    const error = await expectThrow(
      h.runtime.interpret({ status: 502, body: 'bad gateway' }, context()),
    )
    expect(error.code).toBe(502)
  })
})

describe('runtime：prepare 组装顺序（env → auth → 加密 → 签名 → afterSign）', () => {
  it('签名看到的是加密后的 body 与未补 t 的 params；t 在签名之后补；Bearer 在签名前写入', async () => {
    const order: string[] = []
    const fake = createFakeSession({ token: 'AT1' })
    const runtime = createBusinessRuntime({
      profile: 'test',
      session: fake.session,
      env: {
        profile: 'test',
        clientType: 'admin-web',
        authTransport: 'bearer',
        requestHeaders: () => {
          order.push('env')
          return { 'x-client-type': 'admin-web' }
        },
      },
      transforms: {
        beforeSign: (draft, state) => {
          order.push('beforeSign')
          state.encrypted = true
          state.plainBody = { ...(draft.data as Record<string, unknown>) }
          draft.data = { secret: 'enc' }
        },
        afterSign: (draft) => {
          order.push('afterSign')
          draft.params = { ...(draft.params ?? {}), t: 111 }
        },
      },
      signer: {
        sign: (input) => {
          order.push('sign')
          expect(input.body).toEqual({ secret: 'enc' })
          expect(input.params).toEqual({ a: 1 }) // 未含 t（t 在签名之后补）
          expect(input.headers.Authorization).toBe('Bearer AT1')
          expect(input.headers['x-client-type']).toBe('admin-web')
          return { 'x-sign': 'sig-1' }
        },
      },
    })

    const prepared = await runtime.prepare({
      method: 'post',
      url: '/x?y=1',
      path: '/x',
      query: 'y=1',
      params: { a: 1 },
      data: { password: 'p' },
      headers: {},
      policy: {},
    })

    expect(order).toEqual(['env', 'beforeSign', 'sign', 'afterSign'])
    expect(prepared.draft.headers).toMatchObject({
      'x-client-type': 'admin-web',
      Authorization: 'Bearer AT1',
      'x-sign': 'sig-1',
    })
    expect(prepared.draft.params).toEqual({ a: 1, t: 111 })
    expect(prepared.draft.data).toEqual({ secret: 'enc' })
    expect(prepared.state).toMatchObject({
      sentAccessToken: 'AT1',
      sentSessionVersion: 1,
      encrypted: true,
      plainBody: { password: 'p' },
    })
  })

  it('auth:none 不写 Authorization；无会话 / 匿名请求 sent 记为 null', async () => {
    const fake = createFakeSession({ token: '' })
    const runtime = createBusinessRuntime({ profile: 'test', session: fake.session })
    const prepared = await runtime.prepare({
      method: 'GET',
      url: '/public',
      path: '/public',
      headers: {},
      policy: {},
    })
    expect(prepared.draft.headers.Authorization).toBeUndefined()
    expect(prepared.state.sentAccessToken).toBeNull()
  })

  it('prepare 失败归一为 kind=prepare 的 BusinessRequestError（不泄露底层异常形状）', async () => {
    const runtime = createBusinessRuntime({
      profile: 'test',
      env: {
        profile: 'test',
        requestHeaders: () => {
          throw new Error('fingerprint failed')
        },
      },
    })
    await expect(
      runtime.prepare({ method: 'GET', url: '/x', path: '/x', headers: {}, policy: {} }),
    ).rejects.toMatchObject({ kind: 'prepare', message: 'fingerprint failed', code: 0, path: '/x' })
  })

  it('ensureSignMaterial 触发 refresh 后：Authorization / RT 头 / sent 版本使用新会话，不产生 stale 出站', async () => {
    const fake = createFakeSession({ token: 'AT1', version: 1 })
    fake.setRefreshToken('rt-old')
    const envTokenCalls: string[] = []
    let signerAuthorization: string | undefined
    let signerRefreshHeader: string | undefined
    let signerMaterial: unknown
    vi.mocked(fake.session.ensureSignMaterial).mockImplementation(async () => {
      // miniapp：signKey 端点自身 40101 → 单飞 refresh 成功。
      fake.setToken('AT2', 2)
      fake.setRefreshToken('rt-new')
      return 'k2'
    })
    const runtime = createBusinessRuntime({
      profile: 'miniapp',
      session: fake.session,
      env: {
        profile: 'miniapp',
        clientType: 'miniapp',
        authTransport: 'bearer',
        requestHeaders: () => {
          const current = fake.session.getCredentials().refreshToken
          envTokenCalls.push(current)
          return { 'x-refresh-token': current }
        },
      },
      signer: {
        sign: (input) => {
          signerAuthorization = input.headers.Authorization
          signerRefreshHeader = input.headers['x-refresh-token']
          signerMaterial = input.material
          return { 'x-sign': 'sig' }
        },
      },
    })
    const prepared = await runtime.prepare({
      method: 'POST',
      url: '/system/me',
      path: '/system/me',
      headers: {},
      data: { a: 1 },
      policy: {},
    })

    expect(envTokenCalls).toEqual(['rt-old', 'rt-new'])
    expect(signerMaterial).toBe('k2')
    expect(signerAuthorization).toBe('Bearer AT2')
    expect(signerRefreshHeader).toBe('rt-new')
    expect(prepared.draft.headers.Authorization).toBe('Bearer AT2')
    expect(prepared.draft.headers['x-refresh-token']).toBe('rt-new')
    expect(prepared.state).toMatchObject({ sentAccessToken: 'AT2', sentSessionVersion: 2 })
    expect(runtime.isStale(prepared.state)).toBe(false)
  })

  it('beforeSign 嵌套请求触发 refresh 后：同样重取凭据 / 重放 env 头，sent 与 Authorization 一致', async () => {
    const fake = createFakeSession({ token: 'AT1', version: 1 })
    fake.setRefreshToken('rt-old')
    const envTokenCalls: string[] = []
    const runtime = createBusinessRuntime({
      profile: 'admin-web',
      session: fake.session,
      env: {
        profile: 'admin-web',
        clientType: 'admin-web',
        authTransport: 'bearer',
        requestHeaders: () => {
          const current = fake.session.getCredentials().refreshToken
          envTokenCalls.push(current)
          return { 'x-refresh-token': current }
        },
      },
      transforms: {
        beforeSign: async () => {
          // admin：加密前取 RSA 公钥的嵌套请求若 40101 → refresh 成功。
          fake.setToken('AT2', 2)
          fake.setRefreshToken('rt-new')
        },
      },
      signer: {
        sign: (input) => {
          expect(input.headers.Authorization).toBe('Bearer AT2')
          expect(input.headers['x-refresh-token']).toBe('rt-new')
          return { 'x-sign': 'sig' }
        },
      },
    })
    const prepared = await runtime.prepare({
      method: 'POST',
      url: '/x',
      path: '/x',
      headers: {},
      data: { password: 'p' },
      policy: {},
    })

    expect(envTokenCalls).toEqual(['rt-old', 'rt-new'])
    expect(prepared.draft.headers.Authorization).toBe('Bearer AT2')
    expect(prepared.draft.headers['x-refresh-token']).toBe('rt-new')
    expect(prepared.state).toMatchObject({ sentAccessToken: 'AT2', sentSessionVersion: 2 })
    expect(runtime.isStale(prepared.state)).toBe(false)
  })
})

describe('runtime：notify 短窗口去重', () => {
  const notifyOf = (h: ReturnType<typeof createHarness>) =>
    h.effects.notify as ReturnType<typeof vi.fn>

  it('同码同端点同文案连续两次 → 只 notify 一次；不同码 / 不同端点仍提示', async () => {
    const h = createHarness({ runtime: { notifyDedupeMs: 60_000 } })

    const first = await expectThrow(h.runtime.interpret(envelope(40000), context({ path: '/a' })))
    const second = await expectThrow(h.runtime.interpret(envelope(40000), context({ path: '/a' })))
    expect(first.code).toBe(40000)
    expect(second.code).toBe(40000)
    expect(notifyOf(h)).toHaveBeenCalledTimes(1)
    expect(notifyOf(h)).toHaveBeenCalledWith(expect.objectContaining({ code: 40000, path: '/a' }))

    // 不同码 → 另一个桶
    await expectThrow(h.runtime.interpret(envelope(40001), context({ path: '/a' })))
    expect(notifyOf(h)).toHaveBeenCalledTimes(2)
    expect(notifyOf(h)).toHaveBeenLastCalledWith(expect.objectContaining({ code: 40001 }))

    // 同码不同端点 → 另一个桶（两个页面各自提示一次）
    await expectThrow(h.runtime.interpret(envelope(40000), context({ path: '/b' })))
    expect(notifyOf(h)).toHaveBeenCalledTimes(3)
    expect(notifyOf(h)).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: 40000, path: '/b' }),
    )
  })

  it('同码同端点但文案变化 → 允许再次提示（重试提示 / retryAfterSec 不被吞）', async () => {
    const h = createHarness({ runtime: { notifyDedupeMs: 60_000 } })

    await expectThrow(
      h.runtime.interpret(
        envelope(42901, { msg: '请 30 秒后重试' }),
        context({ path: '/otp/send' }),
      ),
    )
    await expectThrow(
      h.runtime.interpret(
        envelope(42901, { msg: '请 29 秒后重试' }),
        context({ path: '/otp/send' }),
      ),
    )
    await expectThrow(
      h.runtime.interpret(
        envelope(42901, { msg: '请 29 秒后重试' }),
        context({ path: '/otp/send' }),
      ),
    )

    expect(notifyOf(h)).toHaveBeenCalledTimes(2)
    expect(notifyOf(h)).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ code: 42901, message: '请 30 秒后重试' }),
    )
    expect(notifyOf(h)).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ code: 42901, message: '请 29 秒后重试' }),
    )
  })

  it('窗口过期后再次提示；notifyDedupeMs<=0 关闭去重', async () => {
    const h = createHarness({ runtime: { notifyDedupeMs: 10 } })
    await expectThrow(h.runtime.interpret(envelope(40000), context()))
    await expectThrow(h.runtime.interpret(envelope(40000), context()))
    expect(notifyOf(h)).toHaveBeenCalledTimes(1)

    await new Promise((resolve) => setTimeout(resolve, 20))
    await expectThrow(h.runtime.interpret(envelope(40000), context()))
    expect(notifyOf(h)).toHaveBeenCalledTimes(2)

    const disabled = createHarness({ runtime: { notifyDedupeMs: 0 } })
    await expectThrow(disabled.runtime.interpret(envelope(40000), context()))
    await expectThrow(disabled.runtime.interpret(envelope(40000), context()))
    expect(notifyOf(disabled)).toHaveBeenCalledTimes(2)
  })

  it('强制操作 / 关键能力拒绝例外：40122 与 40118 即使 override 打开 notify 也不被去重', async () => {
    // 以 override 打开 40122 / 40118 的 notify（canonical 分别是 capability / accountLocked，
    // 不走 notify；这里验证「例外集合」在 runtime 里真实生效，而不是仅存在于 helper 中）。
    const override = (code: number): CodePolicyOverride[] => [
      { code, class: 'business', action: 'business', notify: 'auto' },
    ]
    const capability = createHarness({
      runtime: {
        notifyDedupeMs: 60_000,
        codeOverrides: override(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED),
      },
    })
    await expectThrow(capability.runtime.interpret(envelope(40122), context()))
    await expectThrow(capability.runtime.interpret(envelope(40122), context()))
    expect(notifyOf(capability)).toHaveBeenCalledTimes(2)

    const locked = createHarness({
      runtime: {
        notifyDedupeMs: 60_000,
        codeOverrides: override(Code.UNAUTHORIZED_ACCOUNT_LOCKED),
      },
    })
    await expectThrow(locked.runtime.interpret(envelope(40118), context()))
    await expectThrow(locked.runtime.interpret(envelope(40118), context()))
    expect(notifyOf(locked)).toHaveBeenCalledTimes(2)

    // 显式清空例外集合后，40122 也会被普通窗口抑制 —— 证明「不抑制」来自例外集合本身。
    const noExempt = createHarness({
      runtime: {
        notifyDedupeMs: 60_000,
        notifyDedupeExemptCodes: [],
        codeOverrides: override(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED),
      },
    })
    await expectThrow(noExempt.runtime.interpret(envelope(40122), context()))
    await expectThrow(noExempt.runtime.interpret(envelope(40122), context()))
    expect(notifyOf(noExempt)).toHaveBeenCalledTimes(1)
  })

  it('去重只作用于「最终失败 notify」：中间重试仍不提示，预算耗尽后的最终失败只提示一次', async () => {
    const h = createHarness({ runtime: { notifyDedupeMs: 60_000 } })

    // 首次 40101 → refresh 重放（不 notify）；重放返回 40000 → 最终失败 notify 一次。
    const replay = expectReplay(await h.runtime.interpret(envelope(40101), context()))
    expect(replay.kind).toBe('refresh')
    expect(notifyOf(h)).not.toHaveBeenCalled()

    // refresh 成功（AT1 → AT_NEW / version 2）：重放以新会话发出，避免命中陈旧守卫。
    const replayState = withSentSession(replay.state, {
      accessToken: 'AT_NEW',
      sessionVersion: 2,
    })
    await expectThrow(
      h.runtime.interpret(envelope(40000), {
        ...context(),
        state: replayState,
      }),
    )
    expect(notifyOf(h)).toHaveBeenCalledTimes(1)
  })
})
