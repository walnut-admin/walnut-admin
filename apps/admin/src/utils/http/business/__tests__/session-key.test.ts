import type {
  SessionKeyManager,
  SessionKeyReconcileResult,
  SessionKeyStatus,
} from '@walnut/session-key-sdk'
import { Buffer } from 'node:buffer'
import { SessionKeyError } from '@walnut/session-key-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAccessTokenRef } from '@/store/modules/user/access-token'
import {
  clearAdminSessionKeyAfterSessionEnd,
  createAdminSessionKeyHealPort,
  isAdminMfaPending,
  isMfaGateRejection,
  isTerminalSessionKeyError,
  prepareAdminSessionKeyAfterAuth,
  readCurrentSessionKeySid,
  resetAdminSessionKeyRuntimeForTests,
  revokeAndClearAdminSessionKey,
  setAdminSessionKeyManagerForTests,
} from '../session-key'

const authStoreMock = vi.hoisted(() => ({
  signout: vi.fn(async () => undefined),
}))

vi.mock('@/store/modules/user/user-auth', () => ({
  useAppStoreUserAuth: () => ({ Signout: authStoreMock.signout }),
}))

const preAuthSecurity = vi.hoisted(() => ({
  ensurePreAuthKeyRegistered: vi.fn(async () => undefined),
}))

vi.mock('@/store/modules/app/app-security', () => ({
  useAppStoreSecurity: () => ({
    ensurePreAuthKeyRegistered: preAuthSecurity.ensurePreAuthKeyRegistered,
  }),
}))

/**
 * admin 会话 P-256 生命周期组合根（manager 注入替身；不触网 / 无需真实 IDB）：
 * - sid 从 AT 解出；MFA 是否完成由服务端 MFA guard / status 裁决（不用 AT `mfaVerified` 预判）；
 * - **请求签 v3-only**：登录后 status → ensureRegistered；MFA-pending（reason=mfa_pending）→ skipped
 *   并标记 pending（期间用 pk1 / v3-pre）；非 fresh → relogin；无 40129 / v2 / fallback 端口；
 * - 40125 heal 端口、登出 revoke+clear、clearAll、终态判定。
 */

const SID = '0123456789abcdef0123456789abcdef'
const KID = `sk1-${'A'.repeat(16)}`

function jwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(payload)}.sig`
}

const TOKEN = jwt({ sid: SID, userId: 'user-1', mfaSetup: false, mfaVerified: true })

function statusOf(
  overrides: {
    state?: SessionKeyStatus['key']['state']
    allowed?: boolean
    reason?: string
  } = {},
): SessionKeyStatus {
  const state = overrides.state ?? 'none'
  const allowed = overrides.allowed ?? state === 'none'
  const reason =
    overrides.reason ??
    (state === 'active'
      ? 'already_registered'
      : state === 'revoked'
        ? 'key_state_revoked'
        : allowed
          ? 'fresh_login_ok'
          : 'register_not_fresh')
  return {
    key: {
      state,
      activeKid: state === 'active' ? KID : null,
      alg: state === 'active' ? 'ES256' : null,
      registeredAt: state === 'active' ? Date.now() : null,
      previousKid: null,
      previousRetireAt: null,
    },
    registration: { allowed, reason },
    signVersions: { accepted: [3], recommended: 3, required: true },
  }
}

/** MFA-pending 会话的 status：只读可读，但 registration.allowed=false 且 reason=mfa_pending。 */
function pendingStatus(): SessionKeyStatus {
  return statusOf({ state: 'none', allowed: false, reason: 'mfa_pending' })
}

function reconcileResult(
  overrides: Partial<SessionKeyReconcileResult> = {},
): SessionKeyReconcileResult {
  return {
    sid: SID,
    local: 'none',
    server: {
      state: 'none',
      activeKid: null,
      alg: null,
      registeredAt: null,
      previousKid: null,
      previousRetireAt: null,
    },
    localKid: null,
    activeKid: null,
    changed: false,
    keyLost: false,
    needsRelogin: false,
    ...overrides,
  }
}

function createFakeManager(status: SessionKeyStatus | Error = statusOf()) {
  const ensureRegistered = vi.fn(async (sid: string) => ({
    sid,
    kid: KID,
    reused: false,
    registered: true,
  }))
  const statusFn = vi.fn(async () => {
    if (status instanceof Error) throw status
    return status
  })
  const revoke = vi.fn(async (sid: string) => ({
    sid,
    revoked: true as const,
    alreadyRevoked: false,
    localCleared: true,
  }))
  const reconcile = vi.fn(async (sid: string) => reconcileResult({ sid }))
  const clear = vi.fn(async () => undefined)
  const clearAll = vi.fn(async () => undefined)
  const manager = {
    status: statusFn,
    ensureRegistered,
    reconcile,
    revoke,
    clear,
    clearAll,
  } as unknown as SessionKeyManager
  return { manager, ensureRegistered, statusFn, reconcile, revoke, clear, clearAll }
}

beforeEach(() => {
  getAccessTokenRef().value = ''
  resetAdminSessionKeyRuntimeForTests()
  authStoreMock.signout.mockReset()
  authStoreMock.signout.mockImplementation(async () => {
    getAccessTokenRef().value = ''
  })
})

afterEach(() => {
  getAccessTokenRef().value = ''
  resetAdminSessionKeyRuntimeForTests()
})

describe('sid / MFA gate 判定', () => {
  it('readCurrentSessionKeySid：只接受 32 位小写 hex 的 AT sid；旧 AT / 非法 token → null', () => {
    expect(readCurrentSessionKeySid(TOKEN)).toBe(SID)
    expect(readCurrentSessionKeySid(jwt({ sid: 'not-a-sid' }))).toBeNull()
    expect(readCurrentSessionKeySid(jwt({ sid: SID.toUpperCase() }))).toBeNull()
    expect(readCurrentSessionKeySid(jwt({}))).toBeNull()
    expect(readCurrentSessionKeySid('not-a-jwt')).toBeNull()
    expect(readCurrentSessionKeySid('')).toBeNull()

    getAccessTokenRef().value = TOKEN
    expect(readCurrentSessionKeySid()).toBe(SID)
    getAccessTokenRef().value = ''
    expect(readCurrentSessionKeySid()).toBeNull()
  })

  it('isMfaGateRejection：只认服务端 MFA guard 拒绝（40114 MFA Required / 40115 MFA Verify Failed）', () => {
    expect(isMfaGateRejection({ code: 40114 })).toBe(true)
    expect(isMfaGateRejection({ code: 40115 })).toBe(true)
    expect(isMfaGateRejection({ code: 40127 })).toBe(false)
    expect(isMfaGateRejection(new Error('plain'))).toBe(false)
    expect(isMfaGateRejection(null)).toBe(false)
  })
})

describe('prepareAdminSessionKeyAfterAuth：登录 / MFA 完成后登记（v3-only）', () => {
  it('fresh：status → ensureRegistered → active；不置 pending', async () => {
    const fake = createFakeManager(statusOf())
    setAdminSessionKeyManagerForTests(fake.manager)

    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('active')
    expect(fake.statusFn).toHaveBeenCalledExactlyOnceWith(SID)
    expect(fake.ensureRegistered).toHaveBeenCalledExactlyOnceWith(SID)
    expect(isAdminMfaPending(SID)).toBe(false)
  })

  it('服务端 MFA guard 拒绝 status（MFA 未完成 40115）→ skipped、不 ensure；MFA 完成后再次进入才登记', async () => {
    const fake = createFakeManager(statusOf())
    setAdminSessionKeyManagerForTests(fake.manager)
    const pending = jwt({ sid: SID, mfaSetup: true, mfaVerified: false })
    fake.statusFn.mockRejectedValueOnce(Object.assign(new Error('MFA Verified'), { code: 40115 }))

    await expect(prepareAdminSessionKeyAfterAuth(pending)).resolves.toBe('skipped')
    expect(fake.statusFn).toHaveBeenCalledExactlyOnceWith(SID)
    expect(fake.ensureRegistered).not.toHaveBeenCalled()

    // MFA 完成（verified cache 命中）后再次进入：即使设备仍不受信（mfaVerified=false）也可登记。
    await expect(prepareAdminSessionKeyAfterAuth(pending)).resolves.toBe('active')
    expect(fake.ensureRegistered).toHaveBeenCalledExactlyOnceWith(SID)
  })

  it('post-MFA 不可信设备（mfaSetup=true, mfaVerified=false）→ 不跳过：status → ensure → active（V3R-01）', async () => {
    const fake = createFakeManager(statusOf())
    setAdminSessionKeyManagerForTests(fake.manager)
    const untrustedAfterMfa = jwt({ sid: SID, mfaSetup: true, mfaVerified: false })
    await expect(prepareAdminSessionKeyAfterAuth(untrustedAfterMfa)).resolves.toBe('active')
    expect(fake.statusFn).toHaveBeenCalledExactlyOnceWith(SID)
    expect(fake.ensureRegistered).toHaveBeenCalledExactlyOnceWith(SID)
  })

  it('mfa-pending：status 报 mfa_pending → skipped、不 ensure、标记 pending；MFA 后 allowed=true → active 并清除 pending', async () => {
    const fake = createFakeManager(pendingStatus())
    setAdminSessionKeyManagerForTests(fake.manager)
    const pending = jwt({ sid: SID, mfaSetup: true, mfaVerified: false })

    await expect(prepareAdminSessionKeyAfterAuth(pending)).resolves.toBe('skipped')
    expect(fake.statusFn).toHaveBeenCalledExactlyOnceWith(SID)
    expect(fake.ensureRegistered).not.toHaveBeenCalled()
    // pending 期间 signer 用 pk1 / v3-pre（不尝试登记 sk1）。
    expect(isAdminMfaPending(SID)).toBe(true)

    // MFA 完成（verified cache 命中）：status registration.allowed=true → ensure → active。
    fake.statusFn.mockResolvedValueOnce(statusOf())
    await expect(prepareAdminSessionKeyAfterAuth(pending)).resolves.toBe('active')
    expect(fake.ensureRegistered).toHaveBeenCalledExactlyOnceWith(SID)
    expect(isAdminMfaPending(SID)).toBe(false)
  })

  it('state none 且非 pending / 不可登记（register_not_fresh）→ relogin（v3-only 无 v2 回退）', async () => {
    const fake = createFakeManager(statusOf({ state: 'none', allowed: false }))
    setAdminSessionKeyManagerForTests(fake.manager)

    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('relogin')
    expect(fake.ensureRegistered).not.toHaveBeenCalled()
    expect(isAdminMfaPending(SID)).toBe(false)
  })

  it('已登记 active（allowed=false already_registered）仍 ensure（不误跳过已有 key 的会话）', async () => {
    const activeStatus = statusOf({ state: 'active', allowed: false })
    const fake = createFakeManager(activeStatus)
    setAdminSessionKeyManagerForTests(fake.manager)
    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('active')
    expect(fake.ensureRegistered).toHaveBeenCalledExactlyOnceWith(SID)
  })

  it('ensure 被 MFA guard 拒绝（40114）→ skipped、标记 pending；不清本地状态', async () => {
    const fake = createFakeManager(statusOf())
    fake.ensureRegistered.mockRejectedValueOnce(
      Object.assign(new Error('MFA Required'), { code: 40114 }),
    )
    setAdminSessionKeyManagerForTests(fake.manager)
    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('skipped')
    expect(isAdminMfaPending(SID)).toBe(true)
  })

  it('ensure key-lost（终态）→ relogin（会话已不在时不再重复清理，也不抛）', async () => {
    const fake = createFakeManager(statusOf())
    fake.ensureRegistered.mockRejectedValueOnce(
      new SessionKeyError('key-lost', 'local record invalid', { operation: 'ensure' }),
    )
    setAdminSessionKeyManagerForTests(fake.manager)

    // 不设置全局 AT：模拟会话已被清理；prepare 用显式 token 读 sid，不会触发 forceRelogin。
    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('relogin')
  })

  it('non-fresh / register 40127（register-rejected）→ relogin', async () => {
    const fake = createFakeManager(statusOf())
    fake.ensureRegistered.mockRejectedValueOnce(
      new SessionKeyError('register-rejected', 'register rejected', {
        operation: 'ensure',
        serverCode: 40127,
        reason: 'register_not_fresh',
      }),
    )
    setAdminSessionKeyManagerForTests(fake.manager)

    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('relogin')
  })

  it('非终态失败（server-error / challenge-rejected）→ skipped，不阻断登录', async () => {
    const fake = createFakeManager(statusOf())
    fake.ensureRegistered.mockRejectedValueOnce(
      new SessionKeyError('server-error', 'server error', { operation: 'ensure', retryable: true }),
    )
    setAdminSessionKeyManagerForTests(fake.manager)
    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('skipped')

    fake.statusFn.mockRejectedValueOnce(new Error('network'))
    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('skipped')
  })

  it('manager / WebCrypto 不可用 → skipped', async () => {
    setAdminSessionKeyManagerForTests(null)
    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('skipped')
  })
})

describe('40125 heal 端口（无 40129 / v2 fallback）', () => {
  it('heal.ensure：ensureRegistered 当前 sid；成功后清除 pending 标记', async () => {
    const fake = createFakeManager(pendingStatus())
    getAccessTokenRef().value = TOKEN
    setAdminSessionKeyManagerForTests(fake.manager)
    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('skipped')
    expect(isAdminMfaPending(SID)).toBe(true)

    fake.statusFn.mockResolvedValueOnce(statusOf())
    const heal = createAdminSessionKeyHealPort()
    await heal.ensure()
    expect(fake.reconcile).toHaveBeenCalledExactlyOnceWith(SID)
    expect(fake.ensureRegistered).toHaveBeenLastCalledWith(SID)
    expect(isAdminMfaPending(SID)).toBe(false)
  })

  it('heal.ensure：先 reconcile；server none + allowed（本地 active 已被清）→ ensureRegistered 重新登记', async () => {
    const fake = createFakeManager(statusOf())
    getAccessTokenRef().value = TOKEN
    setAdminSessionKeyManagerForTests(fake.manager)
    fake.reconcile.mockResolvedValueOnce(
      reconcileResult({
        local: 'none',
        localKid: KID,
        changed: true,
        keyLost: true,
        needsRelogin: false,
      }),
    )

    await expect(createAdminSessionKeyHealPort().ensure()).resolves.toBeUndefined()
    expect(fake.reconcile).toHaveBeenCalledExactlyOnceWith(SID)
    expect(fake.ensureRegistered).toHaveBeenCalledExactlyOnceWith(SID)
    expect(fake.reconcile.mock.invocationCallOrder[0]!).toBeLessThan(
      fake.ensureRegistered.mock.invocationCallOrder[0]!,
    )
    expect(authStoreMock.signout).not.toHaveBeenCalled()
  })

  it('heal.ensure：reconcile.needsRelogin（server none 且 registration 不允许）→ 清会话 + 抛 key-lost，不 ensureRegistered', async () => {
    const fake = createFakeManager(statusOf({ state: 'none', allowed: false }))
    getAccessTokenRef().value = TOKEN
    setAdminSessionKeyManagerForTests(fake.manager)
    fake.reconcile.mockResolvedValueOnce(
      reconcileResult({
        local: 'none',
        localKid: KID,
        changed: true,
        keyLost: true,
        needsRelogin: true,
      }),
    )

    await expect(createAdminSessionKeyHealPort().ensure()).rejects.toMatchObject({
      code: 'key-lost',
      reason: 'server-key-diverged',
      retryable: false,
    })
    expect(fake.ensureRegistered).not.toHaveBeenCalled()
    expect(authStoreMock.signout).toHaveBeenCalledExactlyOnceWith(false)
    expect(getAccessTokenRef().value).toBe('')
  })

  it('heal.ensure：reconcile.needsRelogin + server revoked → session-revoked 终态（清会话）', async () => {
    const fake = createFakeManager(statusOf({ state: 'revoked', allowed: false }))
    getAccessTokenRef().value = TOKEN
    setAdminSessionKeyManagerForTests(fake.manager)
    fake.reconcile.mockResolvedValueOnce(
      reconcileResult({
        local: 'none',
        localKid: KID,
        changed: true,
        keyLost: true,
        needsRelogin: true,
        server: {
          state: 'revoked',
          activeKid: null,
          alg: null,
          registeredAt: null,
          previousKid: null,
          previousRetireAt: null,
        },
      }),
    )

    await expect(createAdminSessionKeyHealPort().ensure()).rejects.toMatchObject({
      code: 'session-revoked',
      reason: 'key_state_revoked',
      retryable: false,
    })
    expect(fake.ensureRegistered).not.toHaveBeenCalled()
    expect(authStoreMock.signout).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('heal.ensure：reconcile（status）暂时失败（非终态）→ 退回 ensureRegistered，不误清会话', async () => {
    const fake = createFakeManager(statusOf())
    getAccessTokenRef().value = TOKEN
    setAdminSessionKeyManagerForTests(fake.manager)
    fake.reconcile.mockRejectedValueOnce(
      new SessionKeyError('server-error', 'status unavailable', {
        operation: 'reconcile',
        retryable: true,
      }),
    )

    await expect(createAdminSessionKeyHealPort().ensure()).resolves.toBeUndefined()
    expect(fake.ensureRegistered).toHaveBeenCalledExactlyOnceWith(SID)
    expect(authStoreMock.signout).not.toHaveBeenCalled()
  })

  it('heal.ensure：无会话（pre-auth 40125）→ ensurePreAuthKeyRegistered', async () => {
    preAuthSecurity.ensurePreAuthKeyRegistered.mockClear()
    setAdminSessionKeyManagerForTests(createFakeManager().manager)
    getAccessTokenRef().value = ''
    await expect(createAdminSessionKeyHealPort().ensure()).resolves.toBeUndefined()
    expect(preAuthSecurity.ensurePreAuthKeyRegistered).toHaveBeenCalledTimes(1)
  })

  it('heal.ensure：pre-auth 登记失败 → 原样抛出（请求层预算 1，不无限重试）', async () => {
    preAuthSecurity.ensurePreAuthKeyRegistered.mockRejectedValueOnce(new Error('enroll failed'))
    getAccessTokenRef().value = ''
    await expect(createAdminSessionKeyHealPort().ensure()).rejects.toThrow('enroll failed')
  })
})

describe('登出 / 会话结束 / 终态清理', () => {
  it('revokeAndClearAdminSessionKey：先 best-effort revoke，再 clear；revoke 失败也 clear', async () => {
    getAccessTokenRef().value = TOKEN
    const ok = createFakeManager()
    setAdminSessionKeyManagerForTests(ok.manager)
    await revokeAndClearAdminSessionKey()
    expect(ok.revoke).toHaveBeenCalledExactlyOnceWith(SID)
    expect(ok.clear).toHaveBeenCalledExactlyOnceWith(SID)

    const failing = createFakeManager()
    failing.revoke.mockRejectedValueOnce(new Error('network'))
    setAdminSessionKeyManagerForTests(failing.manager)
    await expect(revokeAndClearAdminSessionKey()).resolves.toBeUndefined()
    expect(failing.clear).toHaveBeenCalledExactlyOnceWith(SID)
  })

  it('clearAdminSessionKeyAfterSessionEnd：指定 sid → clear(sid)；无 sid → clearAll()', async () => {
    const fake = createFakeManager()
    setAdminSessionKeyManagerForTests(fake.manager)
    await clearAdminSessionKeyAfterSessionEnd(SID)
    expect(fake.clear).toHaveBeenCalledExactlyOnceWith(SID)

    getAccessTokenRef().value = ''
    await clearAdminSessionKeyAfterSessionEnd()
    expect(fake.clearAll).toHaveBeenCalledTimes(1)
    expect(fake.clear).toHaveBeenCalledTimes(1)
  })

  it('isTerminalSessionKeyError：key-lost / revoked / register-rejected / session-invalid 为终态', () => {
    for (const code of [
      'key-lost',
      'session-revoked',
      'register-rejected',
      'session-invalid',
    ] as const) {
      expect(
        isTerminalSessionKeyError(new SessionKeyError(code, 'x', { operation: 'ensure' })),
      ).toBe(true)
    }
    for (const code of [
      'challenge-rejected',
      'server-error',
      'store-unavailable',
      // V3R-02：rotate 的 40127 拒绝（含 rotation_in_progress）不是会话 key 终态，不得清会话。
      'rotation-in-progress',
      'rotate-rejected',
    ] as const) {
      expect(
        isTerminalSessionKeyError(new SessionKeyError(code, 'x', { operation: 'ensure' })),
      ).toBe(false)
    }
    expect(isTerminalSessionKeyError(new Error('plain'))).toBe(false)
  })
})
