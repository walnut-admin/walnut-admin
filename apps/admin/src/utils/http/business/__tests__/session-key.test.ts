import type { SessionKeyManager, SessionKeyStatus } from '@walnut/session-key-sdk'
import { Buffer } from 'node:buffer'
import { SessionKeyError } from '@walnut/session-key-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAccessTokenRef } from '@/store/modules/user/access-token'
import {
  clearAdminSessionKeyAfterSessionEnd,
  createAdminSessionKeyHealPort,
  fallbackAdminSignVersionToV2,
  getAdminSignVersions,
  isAdminPreAuthV3Suppressed,
  isAdminV3Suppressed,
  isMfaGateRejection,
  isTerminalSessionKeyError,
  prepareAdminSessionKeyAfterAuth,
  readCurrentSessionKeySid,
  resetAdminSessionKeyRuntimeForTests,
  revokeAndClearAdminSessionKey,
  setAdminSessionKeyManagerForTests,
} from '../session-key'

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
 * - sid 从 AT 解出；MFA 是否完成由服务端 MFA guard 裁决（不再用 AT `mfaVerified` 设备信任预判，V3R-01）；
 * - 登录后 status 能力判断 + ensureRegistered；off → 跳过并粘性 v2；
 * - fresh-login / 丢钥等终态 → relogin；非终态 → 跳过不阻断登录；
 * - 40125 heal 端口、40129 fallback（off→v2；required→拒绝）、登出 revoke+clear、clearAll。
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
  mode: SessionKeyStatus['signVersions']['mode'],
  overrides: Partial<SessionKeyStatus['signVersions']> = {},
): SessionKeyStatus {
  const accepted: SessionKeyStatus['signVersions']['accepted'] =
    mode === 'off' ? [2] : mode === 'required' ? [3] : [2, 3]
  return {
    key: {
      state: 'none',
      activeKid: null,
      alg: null,
      registeredAt: null,
      previousKid: null,
      previousRetireAt: null,
    },
    registration: {
      allowed: mode !== 'off',
      reason: mode === 'off' ? 'v3_disabled' : 'fresh_login_ok',
    },
    signVersions: {
      mode,
      accepted,
      recommended: mode === 'off' ? 2 : 3,
      required: mode === 'required',
      ...overrides,
    },
  }
}

/** MFA-pending（或其它不可登记）会话的 status：只读可读，但 registration.allowed=false。 */
function pendingStatusOf(
  mode: Exclude<SessionKeyStatus['signVersions']['mode'], 'observe'>,
): SessionKeyStatus {
  return {
    ...statusOf(mode),
    registration: {
      allowed: false,
      reason: mode === 'off' ? 'v3_disabled' : 'register_not_fresh',
    },
  }
}

function createFakeManager(status: SessionKeyStatus | Error = statusOf('prefer')) {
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
  const clear = vi.fn(async () => undefined)
  const clearAll = vi.fn(async () => undefined)
  const manager = {
    status: statusFn,
    ensureRegistered,
    revoke,
    clear,
    clearAll,
  } as unknown as SessionKeyManager
  return { manager, ensureRegistered, statusFn, revoke, clear, clearAll }
}

beforeEach(() => {
  getAccessTokenRef().value = ''
  resetAdminSessionKeyRuntimeForTests()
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

describe('prepareAdminSessionKeyAfterAuth：登录 / MFA 完成后登记', () => {
  it('prefer：status → ensureRegistered → active（后续请求可走 v3）', async () => {
    const fake = createFakeManager(statusOf('prefer'))
    setAdminSessionKeyManagerForTests(fake.manager)

    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('active')
    expect(fake.statusFn).toHaveBeenCalledExactlyOnceWith(SID)
    expect(fake.ensureRegistered).toHaveBeenCalledExactlyOnceWith(SID)
    expect(isAdminV3Suppressed(SID)).toBe(false)
    expect(getAdminSignVersions(SID)?.mode).toBe('prefer')
  })

  it('服务端 MFA guard 拒绝 status（MFA 未完成 40115）→ skipped、不 ensure；MFA 完成后再次进入才登记', async () => {
    const fake = createFakeManager(statusOf('prefer'))
    setAdminSessionKeyManagerForTests(fake.manager)
    const pending = jwt({ sid: SID, mfaSetup: true, mfaVerified: false })
    fake.statusFn.mockRejectedValueOnce(Object.assign(new Error('MFA Verified'), { code: 40115 }))

    await expect(prepareAdminSessionKeyAfterAuth(pending)).resolves.toBe('skipped')
    // 不再按 AT claims 预判：仍先问服务端 status，由 MFA guard 拒绝后放弃本次登记。
    expect(fake.statusFn).toHaveBeenCalledExactlyOnceWith(SID)
    expect(fake.ensureRegistered).not.toHaveBeenCalled()

    // MFA 完成（verified cache 命中）后再次进入：即使设备仍不受信（mfaVerified=false）也可登记。
    await expect(prepareAdminSessionKeyAfterAuth(pending)).resolves.toBe('active')
    expect(fake.ensureRegistered).toHaveBeenCalledExactlyOnceWith(SID)
  })

  it('post-MFA 不可信设备（mfaSetup=true, mfaVerified=false）→ 不跳过：status → ensure → active（V3R-01）', async () => {
    const fake = createFakeManager(statusOf('required'))
    setAdminSessionKeyManagerForTests(fake.manager)
    // mfaVerified=false 在 AT 里实为 isTrusted=false（设备不受信）；MFA 已完成（服务端 cache 命中）。
    const untrustedAfterMfa = jwt({ sid: SID, mfaSetup: true, mfaVerified: false })
    await expect(prepareAdminSessionKeyAfterAuth(untrustedAfterMfa)).resolves.toBe('active')
    expect(fake.statusFn).toHaveBeenCalledExactlyOnceWith(SID)
    expect(fake.ensureRegistered).toHaveBeenCalledExactlyOnceWith(SID)
  })

  it('mfa-pending：status=20000 且 registration.allowed=false → skipped、不 ensure（不发 challenge 40115 触发路由）；MFA 后 allowed=true → active', async () => {
    for (const mode of ['prefer', 'required'] as const) {
      resetAdminSessionKeyRuntimeForTests()
      const fake = createFakeManager(pendingStatusOf(mode))
      setAdminSessionKeyManagerForTests(fake.manager)
      const pending = jwt({ sid: SID, mfaSetup: true, mfaVerified: false })

      await expect(prepareAdminSessionKeyAfterAuth(pending)).resolves.toBe('skipped')
      expect(fake.statusFn).toHaveBeenCalledExactlyOnceWith(SID)
      expect(fake.ensureRegistered).not.toHaveBeenCalled()

      // MFA 完成（verified cache 命中）：status registration.allowed=true → ensure → active。
      fake.statusFn.mockResolvedValueOnce(statusOf(mode))
      await expect(prepareAdminSessionKeyAfterAuth(pending)).resolves.toBe('active')
      expect(fake.ensureRegistered).toHaveBeenCalledExactlyOnceWith(SID)
    }
  })

  it('off + MFA-pending：status 可读（MFAFree）但 supportsV3=false → skipped、不 ensure', async () => {
    const fake = createFakeManager(pendingStatusOf('off'))
    setAdminSessionKeyManagerForTests(fake.manager)
    const pending = jwt({ sid: SID, mfaSetup: true, mfaVerified: false })
    await expect(prepareAdminSessionKeyAfterAuth(pending)).resolves.toBe('skipped')
    expect(fake.statusFn).toHaveBeenCalledExactlyOnceWith(SID)
    expect(fake.ensureRegistered).not.toHaveBeenCalled()
    expect(isAdminV3Suppressed(SID)).toBe(true)
  })

  it('已登记 active（allowed=false already_registered）仍 ensure（不误跳过已有 key 的会话）', async () => {
    const base = statusOf('prefer')
    const activeStatus: SessionKeyStatus = {
      ...base,
      key: { ...base.key, state: 'active', activeKid: KID, alg: 'ES256' },
      registration: { allowed: false, reason: 'already_registered' },
    }
    const fake = createFakeManager(activeStatus)
    setAdminSessionKeyManagerForTests(fake.manager)
    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('active')
    expect(fake.ensureRegistered).toHaveBeenCalledExactlyOnceWith(SID)
  })

  it('ensure 被 MFA guard 拒绝（40114）→ skipped、不 warn 终态清会话；不清本地状态', async () => {
    const fake = createFakeManager(statusOf('prefer'))
    fake.ensureRegistered.mockRejectedValueOnce(
      Object.assign(new Error('MFA Required'), { code: 40114 }),
    )
    setAdminSessionKeyManagerForTests(fake.manager)
    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('skipped')
    expect(isAdminV3Suppressed(SID)).toBe(false)
  })

  it('status=off → 跳过并粘性 v2（不 ensure）；off 时 status.accepted 只有 2', async () => {
    const fake = createFakeManager(statusOf('off'))
    setAdminSessionKeyManagerForTests(fake.manager)

    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('skipped')
    expect(fake.ensureRegistered).not.toHaveBeenCalled()
    expect(isAdminV3Suppressed(SID)).toBe(true)
  })

  it('ensure key-lost（终态）→ relogin（会话已不在时不再重复清理，也不抛）', async () => {
    const fake = createFakeManager(statusOf('prefer'))
    fake.ensureRegistered.mockRejectedValueOnce(
      new SessionKeyError('key-lost', 'local record invalid', { operation: 'ensure' }),
    )
    setAdminSessionKeyManagerForTests(fake.manager)

    // 不设置全局 AT：模拟会话已被清理；prepare 用显式 token 读 sid，不会触发 forceRelogin。
    await expect(prepareAdminSessionKeyAfterAuth(TOKEN)).resolves.toBe('relogin')
  })

  it('non-fresh / register 40127（register-rejected）→ relogin', async () => {
    const fake = createFakeManager(statusOf('prefer'))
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
    const fake = createFakeManager(statusOf('prefer'))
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

describe('40125 heal / 40129 fallback 端口', () => {
  it('heal.ensure：ensureRegistered 当前 sid；成功后解除 v2 抑制', async () => {
    const fake = createFakeManager(statusOf('prefer'))
    getAccessTokenRef().value = TOKEN
    setAdminSessionKeyManagerForTests(fake.manager)
    // 先通过 off 状态置为抑制，再 heal 成功应解除。
    await fallbackAdminSignVersionToV2()
    expect(isAdminV3Suppressed(SID)).toBe(true)

    const heal = createAdminSessionKeyHealPort()
    await heal.ensure()
    expect(fake.ensureRegistered).toHaveBeenLastCalledWith(SID)
    expect(isAdminV3Suppressed(SID)).toBe(false)
  })

  it('heal.ensure：无会话（pre-auth 40125）→ ensurePreAuthKeyRegistered；成功后解除 v2 抑制', async () => {
    preAuthSecurity.ensurePreAuthKeyRegistered.mockClear()
    setAdminSessionKeyManagerForTests(createFakeManager().manager)
    getAccessTokenRef().value = ''
    // 未登录：fallback（40129）不要求 sid，直接粘性回退 v2。
    await expect(fallbackAdminSignVersionToV2()).resolves.toBe(true)
    expect(isAdminPreAuthV3Suppressed()).toBe(true)
    await expect(createAdminSessionKeyHealPort().ensure()).resolves.toBeUndefined()
    expect(preAuthSecurity.ensurePreAuthKeyRegistered).toHaveBeenCalledTimes(1)
    expect(isAdminPreAuthV3Suppressed()).toBe(false)
  })

  it('heal.ensure：pre-auth 登记失败 → 原样抛出（请求层预算 1，不无限重试）', async () => {
    preAuthSecurity.ensurePreAuthKeyRegistered.mockRejectedValueOnce(new Error('enroll failed'))
    getAccessTokenRef().value = ''
    await expect(createAdminSessionKeyHealPort().ensure()).rejects.toThrow('enroll failed')
  })

  it('fallback：auto + status off（accepted 含 2、非 required）→ 切 v2；随后粘性抑制', async () => {
    getAccessTokenRef().value = TOKEN
    const fake = createFakeManager(statusOf('off'))
    setAdminSessionKeyManagerForTests(fake.manager)

    await expect(fallbackAdminSignVersionToV2()).resolves.toBe(true)
    expect(isAdminV3Suppressed(SID)).toBe(true)
    expect(fake.statusFn).toHaveBeenCalledWith(SID)
  })

  it('fallback：required / accepted 不含 2 / status 失败 → false（不得自动降级）', async () => {
    getAccessTokenRef().value = TOKEN

    setAdminSessionKeyManagerForTests(createFakeManager(statusOf('required')).manager)
    await expect(fallbackAdminSignVersionToV2()).resolves.toBe(false)
    expect(isAdminV3Suppressed(SID)).toBe(false)

    setAdminSessionKeyManagerForTests(
      createFakeManager(statusOf('prefer', { accepted: [3], recommended: 3 })).manager,
    )
    await expect(fallbackAdminSignVersionToV2()).resolves.toBe(false)

    setAdminSessionKeyManagerForTests(createFakeManager(new Error('network')).manager)
    await expect(fallbackAdminSignVersionToV2()).resolves.toBe(false)

    setAdminSessionKeyManagerForTests(null)
    await expect(fallbackAdminSignVersionToV2()).resolves.toBe(false)
  })

  it('fallback：v3 40112（旧服务端）→ status 查不到也允许 auto 回退 v2；required 仍拒绝（V3R-06）', async () => {
    getAccessTokenRef().value = TOKEN

    // 旧服务端没有 /auth/session-key/status → status 请求失败；40112 明确是 v3 不被识别 → auto 回退。
    // 关键：status 探针期间临时抑制 v3（用 v2 发 status），否则旧服务端对 status 的 v3 也回 40112 → 递归。
    const oldServer = createFakeManager(new Error('status 404'))
    oldServer.statusFn.mockImplementationOnce(async () => {
      expect(isAdminV3Suppressed(SID)).toBe(true)
      throw new Error('status 404')
    })
    setAdminSessionKeyManagerForTests(oldServer.manager)
    await expect(fallbackAdminSignVersionToV2({ code: 40112 })).resolves.toBe(true)
    expect(isAdminV3Suppressed(SID)).toBe(true)

    resetAdminSessionKeyRuntimeForTests()
    getAccessTokenRef().value = TOKEN
    // 新服务端 required：明确拒绝自动降级（即使 40112 也不切 v2）。
    // 探针期间临时抑制 v3，探测结束恢复（不把 required 误记成已回退）。
    const required = createFakeManager(statusOf('required'))
    required.statusFn.mockImplementationOnce(async () => {
      expect(isAdminV3Suppressed(SID)).toBe(true)
      return statusOf('required')
    })
    setAdminSessionKeyManagerForTests(required.manager)
    await expect(fallbackAdminSignVersionToV2({ code: 40112 })).resolves.toBe(false)
    expect(isAdminV3Suppressed(SID)).toBe(false)

    // 新服务端 prefer：status 可读且 accepts 2 → 回退。
    setAdminSessionKeyManagerForTests(createFakeManager(statusOf('prefer')).manager)
    await expect(fallbackAdminSignVersionToV2({ code: 40112 })).resolves.toBe(true)
    expect(isAdminV3Suppressed(SID)).toBe(true)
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
