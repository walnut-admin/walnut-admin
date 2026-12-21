import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { SIGN_V3_REGISTER_FRESH_MS } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { resolvePendingV3Pre, resolvePendingV3PreAllowance } from '../mfa-pending'

/**
 * MFA-pending 的受限 v3-pre 通道（v3-only 请求签的服务端状态口径）：
 * 只看 AuthSession（state=none + fresh 5min）与本会话 MFA verified cache；
 * 不看 AT `mfaVerified`（语义是设备信任 isTrusted）。任何读取失败 / 缺依赖 → fail-closed。
 */
const NOW = 1_800_000_000_000

function input(overrides: Partial<Parameters<typeof resolvePendingV3Pre>[0]> = {}) {
  return {
    session: { createdAt: NOW - 60_000, sessionKeys: { state: 'none' } },
    now: NOW,
    native: false,
    mfaSetup: true,
    mfaVerifiedCache: false as boolean | null | 'unavailable',
    ...overrides,
  }
}

describe('resolvePendingV3Pre（MFA-pending 已认证请求唯一允许 v3-pre 的判定）', () => {
  it('fresh pending：state none + createdAt 5min 内 + 本会话 MFA 未完成 → 放行', () => {
    expect(resolvePendingV3Pre(input())).toEqual({
      allow: true,
      reason: 'pending_allowed',
    })
    // 边界：恰好 5min 仍允许；超过 1ms 拒绝
    expect(
      resolvePendingV3Pre(input({ session: { createdAt: NOW - SIGN_V3_REGISTER_FRESH_MS } })).allow,
    ).toBe(true)
    expect(
      resolvePendingV3Pre(input({ session: { createdAt: NOW - SIGN_V3_REGISTER_FRESH_MS - 1 } })),
    ).toEqual({ allow: false, reason: 'not_fresh' })
  })

  it('核心：MFA 已完成（verified cache 命中）→ 拒绝（必须登记 sk1 走 v3，不再放行 v3-pre）', () => {
    expect(resolvePendingV3Pre(input({ mfaVerifiedCache: true }))).toEqual({
      allow: false,
      reason: 'mfa_not_pending',
    })
  })

  it('已登记 / 已撤销 key 的会话一律拒绝（不看缓存）', () => {
    expect(
      resolvePendingV3Pre(input({ session: { createdAt: NOW, sessionKeys: { state: 'active' } } })),
    ).toEqual({ allow: false, reason: 'session_key_active' })
    expect(
      resolvePendingV3Pre(
        input({ session: { createdAt: NOW, sessionKeys: { state: 'revoked' } } }),
      ),
    ).toEqual({ allow: false, reason: 'session_key_revoked' })
    expect(
      resolvePendingV3Pre(input({ session: { createdAt: NOW, sessionKeys: { state: 'weird' } } })),
    ).toEqual({ allow: false, reason: 'session_key_unknown' })
  })

  it('缺 session / 非 fresh（超 5min、未来 createdAt、缺 createdAt）→ 拒绝', () => {
    expect(resolvePendingV3Pre(input({ session: null }))).toEqual({
      allow: false,
      reason: 'session_missing',
    })
    expect(resolvePendingV3Pre(input({ session: { createdAt: NOW - 6 * 60_000 } }))).toEqual({
      allow: false,
      reason: 'not_fresh',
    })
    expect(resolvePendingV3Pre(input({ session: { createdAt: NOW + 1_000 } }))).toEqual({
      allow: false,
      reason: 'not_fresh',
    })
    expect(resolvePendingV3Pre(input({ session: {} }))).toEqual({
      allow: false,
      reason: 'not_fresh',
    })
  })

  it('未启用 MFA（mfaSetup=false）：没有 pending 阶段 → 不放行 v3-pre（应直接登记 sk1）', () => {
    expect(
      resolvePendingV3Pre(input({ mfaSetup: false, mfaVerifiedCache: 'unavailable' })),
    ).toEqual({ allow: false, reason: 'mfa_not_pending' })
    expect(resolvePendingV3Pre(input({ mfaSetup: false }))).toEqual({
      allow: false,
      reason: 'mfa_not_pending',
    })
  })

  it('原生载体（miniapp / mobile 无 pk1）→ 拒绝', () => {
    expect(resolvePendingV3Pre(input({ native: true }))).toEqual({
      allow: false,
      reason: 'native_carrier',
    })
  })

  it('mFA verified cache 读失败 / 缺失 → fail-closed', () => {
    expect(resolvePendingV3Pre(input({ mfaVerifiedCache: 'unavailable' }))).toEqual({
      allow: false,
      reason: 'mfa_state_unknown',
    })
  })
})

describe('resolvePendingV3PreAllowance（读 AuthSession + MFA cache）', () => {
  const DEVICE_ID = 'g3-unit-device'
  const SID = 'a'.repeat(32)

  function request(overrides: { sid?: string; userId?: string; cookie?: string | null } = {}) {
    return {
      headers: {},
      signedCookies:
        overrides.cookie === null
          ? {}
          : { [WalnutAdminConstCookieKeys.DEVICE_ID]: overrides.cookie ?? DEVICE_ID },
      user: {
        userId: overrides.userId ?? 'u1',
        sid: overrides.sid ?? SID,
        mfaSetup: true,
        mfaVerified: false,
      },
    } as unknown as IWalnutAdminExpressRequest
  }

  function setup(options: {
    session?: { createdAt?: number; sessionKeys?: { state?: string } } | null
    verified?: boolean | 'throw'
    noCache?: boolean
    sessionThrows?: boolean
  }) {
    const getAuthSessionRecord = vi.fn(async () => {
      if (options.sessionThrows === true) throw new Error('session read failed')
      return options.session === undefined
        ? { createdAt: Date.now() - 60_000, sessionKeys: { state: 'none' } }
        : options.session
    })
    const getVerifiedCache = vi.fn(async () => {
      if (options.verified === 'throw') throw new Error('cache down')
      return options.verified === true
    })
    return {
      getAuthSessionRecord,
      getVerifiedCache,
      ...(options.noCache === true ? {} : { cacheMfaService: { getVerifiedCache } as never }),
    }
  }

  it('fresh pending（state none + cache 未命中）→ allow；用 cookie 设备查同一会话', async () => {
    const mocks = setup({ verified: false })
    const decision = await resolvePendingV3PreAllowance({
      req: request(),
      authSessionService: { getAuthSessionRecord: mocks.getAuthSessionRecord } as never,
      cacheMfaService: mocks.cacheMfaService,
    })
    expect(decision).toEqual({ allow: true, reason: 'pending_allowed' })
    expect(mocks.getAuthSessionRecord).toHaveBeenCalledWith('u1', DEVICE_ID, SID)
    expect(mocks.getVerifiedCache).toHaveBeenCalledWith('u1', DEVICE_ID, SID)
  })

  it('cache 读失败 / 未注入 cache → fail-closed（mfa_state_unknown）', async () => {
    const throwing = setup({ verified: 'throw' })
    expect(
      await resolvePendingV3PreAllowance({
        req: request(),
        authSessionService: { getAuthSessionRecord: throwing.getAuthSessionRecord } as never,
        cacheMfaService: throwing.cacheMfaService,
      }),
    ).toEqual({ allow: false, reason: 'mfa_state_unknown' })

    const missing = setup({ verified: false, noCache: true })
    expect(
      await resolvePendingV3PreAllowance({
        req: request(),
        authSessionService: { getAuthSessionRecord: missing.getAuthSessionRecord } as never,
      }),
    ).toEqual({ allow: false, reason: 'mfa_state_unknown' })
  })

  it('mFA 已完成 / 会话读失败 / 无 cookie / 原生 → 拒绝', async () => {
    const verified = setup({ verified: true })
    expect(
      await resolvePendingV3PreAllowance({
        req: request(),
        authSessionService: { getAuthSessionRecord: verified.getAuthSessionRecord } as never,
        cacheMfaService: verified.cacheMfaService,
      }),
    ).toEqual({ allow: false, reason: 'mfa_not_pending' })

    const sessionThrows = setup({ sessionThrows: true })
    expect(
      await resolvePendingV3PreAllowance({
        req: request(),
        authSessionService: {
          getAuthSessionRecord: sessionThrows.getAuthSessionRecord,
        } as never,
        cacheMfaService: sessionThrows.cacheMfaService,
      }),
    ).toEqual({ allow: false, reason: 'session_missing' })

    const base = setup({ verified: false })
    expect(
      await resolvePendingV3PreAllowance({
        req: request({ cookie: null }),
        authSessionService: { getAuthSessionRecord: base.getAuthSessionRecord } as never,
        cacheMfaService: base.cacheMfaService,
      }),
    ).toEqual({ allow: false, reason: 'session_missing' })

    expect(
      await resolvePendingV3PreAllowance({
        req: request(),
        authSessionService: { getAuthSessionRecord: base.getAuthSessionRecord } as never,
        cacheMfaService: base.cacheMfaService,
        native: true,
      }),
    ).toEqual({ allow: false, reason: 'native_carrier' })
  })
})
