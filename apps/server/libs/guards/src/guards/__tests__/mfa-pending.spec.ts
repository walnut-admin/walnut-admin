import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { SIGN_V3_REGISTER_FRESH_MS } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { resolveRequiredV2Grace, resolveV2RequiredGrace } from '../mfa-pending'

/**
 * V3R-01 修复后的 `required` v2 宽限判定（服务端状态口径）：
 * 只看 AuthSession（state=none + fresh 5min）与本会话 MFA verified cache；
 * 不再看 AT `mfaVerified`（其语义是设备信任 isTrusted）。
 */
const NOW = 1_800_000_000_000

function input(overrides: Partial<Parameters<typeof resolveV2RequiredGrace>[0]> = {}) {
  return {
    session: { createdAt: NOW - 60_000, sessionKeys: { state: 'none' } },
    now: NOW,
    mfaSetup: true,
    mfaVerifiedCache: false as boolean | null | 'unavailable',
    ...overrides,
  }
}

describe('resolveV2RequiredGrace（required 下已认证 v2 唯一宽限）', () => {
  it('fresh pending：state none + createdAt 5min 内 + 本会话 MFA 未完成 → 放行', () => {
    expect(resolveV2RequiredGrace(input())).toEqual({
      allow: true,
      reason: 'grace_allowed',
    })
    // 边界：恰好 5min 仍允许；超过 1ms 拒绝
    expect(
      resolveV2RequiredGrace(input({ session: { createdAt: NOW - SIGN_V3_REGISTER_FRESH_MS } }))
        .allow,
    ).toBe(true)
    expect(
      resolveV2RequiredGrace(
        input({ session: { createdAt: NOW - SIGN_V3_REGISTER_FRESH_MS - 1 } }),
      ),
    ).toEqual({ allow: false, reason: 'not_fresh' })
  })

  it('v3r-01 核心：MFA 已完成（verified cache 命中）但 AT mfaVerified=false（设备不信任）→ 拒绝', () => {
    expect(resolveV2RequiredGrace(input({ mfaVerifiedCache: true }))).toEqual({
      allow: false,
      reason: 'mfa_already_verified',
    })
  })

  it('已登记 / 已撤销 key 的会话一律拒绝（不看 mfaVerified claim / 缓存）', () => {
    expect(
      resolveV2RequiredGrace(
        input({ session: { createdAt: NOW, sessionKeys: { state: 'active' } } }),
      ),
    ).toEqual({ allow: false, reason: 'session_key_active' })
    expect(
      resolveV2RequiredGrace(
        input({ session: { createdAt: NOW, sessionKeys: { state: 'revoked' } } }),
      ),
    ).toEqual({ allow: false, reason: 'session_key_revoked' })
    expect(
      resolveV2RequiredGrace(
        input({ session: { createdAt: NOW, sessionKeys: { state: 'weird' } } }),
      ),
    ).toEqual({ allow: false, reason: 'session_key_unknown' })
  })

  it('缺 session / 非 fresh（超 5min、未来 createdAt、缺 createdAt）→ 拒绝', () => {
    expect(resolveV2RequiredGrace(input({ session: null }))).toEqual({
      allow: false,
      reason: 'session_missing',
    })
    expect(resolveV2RequiredGrace(input({ session: { createdAt: NOW - 6 * 60_000 } }))).toEqual({
      allow: false,
      reason: 'not_fresh',
    })
    expect(resolveV2RequiredGrace(input({ session: { createdAt: NOW + 1_000 } }))).toEqual({
      allow: false,
      reason: 'not_fresh',
    })
    expect(resolveV2RequiredGrace(input({ session: {} }))).toEqual({
      allow: false,
      reason: 'not_fresh',
    })
  })

  it('未启用 MFA（mfaSetup=false）：fresh + state none 的短暂登记窗口放行；仍受 fresh / state 约束', () => {
    expect(
      resolveV2RequiredGrace(input({ mfaSetup: false, mfaVerifiedCache: 'unavailable' })),
    ).toEqual({ allow: true, reason: 'grace_allowed' })
    expect(
      resolveV2RequiredGrace(input({ mfaSetup: false, session: { createdAt: NOW - 6 * 60_000 } })),
    ).toEqual({ allow: false, reason: 'not_fresh' })
    expect(
      resolveV2RequiredGrace(
        input({
          mfaSetup: false,
          session: { createdAt: NOW, sessionKeys: { state: 'active' } },
        }),
      ),
    ).toEqual({ allow: false, reason: 'session_key_active' })
  })

  it('mfa 已启用但 verified cache 不可用 / 读失败 → fail-closed（mfa_state_unknown）', () => {
    expect(resolveV2RequiredGrace(input({ mfaVerifiedCache: 'unavailable' }))).toEqual({
      allow: false,
      reason: 'mfa_state_unknown',
    })
    // 旧 payload 缺 mfaSetup（undefined）也按已启用处理，不因缺字段放行
    expect(
      resolveV2RequiredGrace(
        input({ mfaSetup: undefined as unknown as boolean, mfaVerifiedCache: 'unavailable' }),
      ),
    ).toEqual({ allow: false, reason: 'mfa_state_unknown' })
    // 缺 mfaSetup + 未命中缓存 → fresh none 窗口内仍是 pending（可放行）
    expect(
      resolveV2RequiredGrace(
        input({ mfaSetup: undefined as unknown as boolean, mfaVerifiedCache: null }),
      ),
    ).toEqual({ allow: true, reason: 'grace_allowed' })
  })
})

describe('resolveRequiredV2Grace（读取 AuthSession + 本会话 MFA verified cache）', () => {
  const DEVICE_ID = 'mfa-grace-device'

  function request(
    overrides: {
      user?: { userId?: string; sid?: string; mfaSetup?: boolean } | null
      deviceCookie?: string
    } = {},
  ) {
    const signedCookies: Record<string, string> = {}
    if (overrides.deviceCookie !== undefined) {
      signedCookies[WalnutAdminConstCookieKeys.DEVICE_ID] = overrides.deviceCookie
    }
    return {
      method: 'GET',
      url: '/w/v1/system/user/lock/read',
      headers: {},
      signedCookies,
      user:
        overrides.user === undefined
          ? { userId: 'u-1', sid: 's-1', mfaSetup: true }
          : overrides.user,
    } as unknown as IWalnutAdminExpressRequest
  }

  function deps(
    options: {
      session?: { createdAt?: number; sessionKeys?: { state?: string } } | null
      sessionThrows?: boolean
      cacheMfaMissing?: boolean
      verified?: boolean
      verifiedThrows?: boolean
    } = {},
  ) {
    const getAuthSessionRecord = vi.fn(async () => {
      if (options.sessionThrows === true) throw new Error('pg down')
      return options.session === undefined ? null : options.session
    })
    const getVerifiedCache = vi.fn(async () => {
      if (options.verifiedThrows === true) throw new Error('cache down')
      return options.verified === true
    })
    return {
      authSessionService: { getAuthSessionRecord } as never,
      cacheMfaService:
        options.cacheMfaMissing === true ? undefined : ({ getVerifiedCache } as never),
      getAuthSessionRecord,
      getVerifiedCache,
    }
  }

  it('fresh pending：state none + 5min 内 + 缓存未命中 → 放行，且按 (userId, deviceId, sid) 查询', async () => {
    const now = Date.now()
    const { authSessionService, cacheMfaService, getAuthSessionRecord, getVerifiedCache } = deps({
      session: { createdAt: now - 30_000, sessionKeys: { state: 'none' } },
    })

    await expect(
      resolveRequiredV2Grace({
        req: request({ deviceCookie: DEVICE_ID }),
        authSessionService,
        cacheMfaService,
      }),
    ).resolves.toEqual({ allow: true, reason: 'grace_allowed' })
    expect(getAuthSessionRecord).toHaveBeenCalledWith('u-1', DEVICE_ID, 's-1')
    expect(getVerifiedCache).toHaveBeenCalledWith('u-1', DEVICE_ID, 's-1')
  })

  it('mfa 已完成缓存命中 / 会话 key 已 active → 拒绝（不看 AT mfaVerified claim）', async () => {
    const { authSessionService, cacheMfaService } = deps({
      session: { createdAt: Date.now(), sessionKeys: { state: 'none' } },
      verified: true,
    })
    await expect(
      resolveRequiredV2Grace({
        req: request({ deviceCookie: DEVICE_ID }),
        authSessionService,
        cacheMfaService,
      }),
    ).resolves.toEqual({ allow: false, reason: 'mfa_already_verified' })

    const active = deps({
      session: { createdAt: Date.now(), sessionKeys: { state: 'active' } },
    })
    await expect(
      resolveRequiredV2Grace({
        req: request({ deviceCookie: DEVICE_ID }),
        authSessionService: active.authSessionService,
        cacheMfaService: active.cacheMfaService,
      }),
    ).resolves.toEqual({ allow: false, reason: 'session_key_active' })
  })

  it('缺用户 / sid / 设备来源 / 会话读取失败 → fail-closed session_missing（不查 MFA 缓存）', async () => {
    for (const req of [
      request({ user: null, deviceCookie: DEVICE_ID }),
      request({ user: { userId: 'u-1', sid: '', mfaSetup: true }, deviceCookie: DEVICE_ID }),
      request({ user: { userId: 'u-1', sid: 's-1', mfaSetup: true }, deviceCookie: undefined }),
    ]) {
      const { authSessionService, cacheMfaService, getAuthSessionRecord, getVerifiedCache } = deps({
        session: { createdAt: Date.now(), sessionKeys: { state: 'none' } },
      })
      await expect(
        resolveRequiredV2Grace({ req, authSessionService, cacheMfaService }),
      ).resolves.toEqual({ allow: false, reason: 'session_missing' })
      expect(getAuthSessionRecord).not.toHaveBeenCalled()
      expect(getVerifiedCache).not.toHaveBeenCalled()
    }

    const failed = deps({ sessionThrows: true })
    await expect(
      resolveRequiredV2Grace({
        req: request({ deviceCookie: DEVICE_ID }),
        authSessionService: failed.authSessionService,
        cacheMfaService: failed.cacheMfaService,
      }),
    ).resolves.toEqual({ allow: false, reason: 'session_missing' })
  })

  it('mfa verified cache 读失败 / 未注入（MFA 已启用）→ mfa_state_unknown（fail-closed）', async () => {
    const failed = deps({
      session: { createdAt: Date.now(), sessionKeys: { state: 'none' } },
      verifiedThrows: true,
    })
    await expect(
      resolveRequiredV2Grace({
        req: request({ deviceCookie: DEVICE_ID }),
        authSessionService: failed.authSessionService,
        cacheMfaService: failed.cacheMfaService,
      }),
    ).resolves.toEqual({ allow: false, reason: 'mfa_state_unknown' })

    const missing = deps({
      session: { createdAt: Date.now(), sessionKeys: { state: 'none' } },
      cacheMfaMissing: true,
    })
    await expect(
      resolveRequiredV2Grace({
        req: request({ deviceCookie: DEVICE_ID }),
        authSessionService: missing.authSessionService,
        cacheMfaService: missing.cacheMfaService,
      }),
    ).resolves.toEqual({ allow: false, reason: 'mfa_state_unknown' })
  })

  it('未启用 MFA（mfaSetup=false）不读 verified cache：fresh + state none → 放行', async () => {
    const { authSessionService, cacheMfaService, getVerifiedCache } = deps({
      session: { createdAt: Date.now(), sessionKeys: { state: 'none' } },
    })
    await expect(
      resolveRequiredV2Grace({
        req: request({
          deviceCookie: DEVICE_ID,
          user: { userId: 'u-1', sid: 's-1', mfaSetup: false },
        }),
        authSessionService,
        cacheMfaService,
      }),
    ).resolves.toEqual({ allow: true, reason: 'grace_allowed' })
    expect(getVerifiedCache).not.toHaveBeenCalled()
  })
})
