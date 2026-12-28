import type { ExecutionContext } from '@nestjs/common'
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminExceptionMfaRequired,
  WalnutAdminExceptionMfaVerifyFailed,
} from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardMFA } from '../mfa.guard'

/**
 * MFA guard 的短路顺序与显式角色属性口径：
 * - `@WalnutAdminGuardMFAFree` / 无 `request.user` ⇒ 放行；
 * - 角色 MFA 义务取 provider 快照的 `requiresMfa`（全部启用绑定角色任一 require_mfa）；
 * - 端策略 requireMfa=false + 角色 require_mfa=false ⇒ 跳过；
 * - 任一要求（或 memo / 策略读取失败 fail-closed）⇒ 未绑定 MFA 40114、未验证 40115；
 * - payload `mfaVerified=true` 或设备级 verified 缓存命中 ⇒ 放行。
 */

interface IMfaGuardMocks {
  getVerifiedCache: ReturnType<typeof vi.fn>
}

function createProvider(requiresMfa: boolean | null, options: { reject?: boolean } = {}) {
  return {
    getRoles: vi.fn(async () => {
      if (options.reject === true) {
        throw new Error('authz down')
      }
      return {
        roleIds: ['role-1'],
        roleNames: ['admin'],
        roleMode: 'combinable',
        effectiveRoleMode: 'combinable',
        currentRole: null,
        currentRoleName: 'admin',
        mfaSetup: false,
        hasSuper: false,
        readOnlyOnly: false,
        requiresMfa: requiresMfa ?? false,
        readOnlyRoleIds: [],
      }
    }),
    getPermissions: vi.fn(async () => []),
    getDataScope: vi.fn(async () => ({ mode: 'ALL', deptIds: [] })),
  }
}

function createGuard(
  options: {
    mfaFree?: boolean
    provider?: unknown
    policy?: unknown
    verifiedCache?: boolean
  } = {},
): {
  guard: WalnutAdminGuardMFA
  mocks: IMfaGuardMocks
} {
  const mocks: IMfaGuardMocks = {
    getVerifiedCache: vi.fn(async () => (options.verifiedCache === true ? true : null)),
  }

  const reflector = {
    getAllAndOverride: () => options.mfaFree ?? false,
  }

  const guard = new WalnutAdminGuardMFA(
    reflector as never,
    { getVerifiedCache: mocks.getVerifiedCache } as never,
    options.policy as never,
    options.provider as never,
  )

  return { guard, mocks }
}

function createPolicyService(
  options: {
    requireMfa?: boolean
    requireMfaSetup?: boolean
    status?: boolean
    readFailed?: boolean
  } = {},
): { policy: AuthPolicyService; resolveWithMeta: ReturnType<typeof vi.fn> } {
  const resolveWithMeta = vi.fn(async () => ({
    policy: {
      status: options.status ?? true,
      requireMfa: options.requireMfa ?? false,
      requireMfaSetup: options.requireMfaSetup ?? false,
    },
    readFailed: options.readFailed ?? false,
    source: 'row' as const,
    version: 1,
  }))

  return {
    policy: new AuthPolicyService(undefined, { resolveWithMeta } as never),
    resolveWithMeta,
  }
}

function createContext(
  options: { user?: unknown; deviceId?: unknown; headers?: Record<string, string> } = {},
): ExecutionContext {
  const signedCookies: Record<string, unknown> = {}

  if ('deviceId' in options) {
    signedCookies[WalnutAdminConstCookieKeys.DEVICE_ID] = options.deviceId
  }

  const request = {
    signedCookies,
    headers: options.headers ?? {},
    user: 'user' in options ? options.user : undefined,
  }

  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
    getHandler: () => function mfaGuardSpecHandler() {},
    getClass: () => class MfaGuardSpecController {},
  } as unknown as ExecutionContext
}

/** 已登录、开了 MFA、payload 未标记验证过 */
const UNVERIFIED_USER = {
  userId: 'user-1',
  sid: 'sid-1',
  ct: 'admin-web',
  roleMode: 'combinable',
  currentRoleName: 'admin',
  mfaSetup: true,
  mfaVerified: false,
}

/** 未绑定 MFA 的已登录用户 */
const UNSETUP_USER = { ...UNVERIFIED_USER, mfaSetup: false }

describe('mfa guard：短路腿（MFAFree / 未登录）', () => {
  it('@MFAFree → 跳过（即使未绑定 MFA）', async () => {
    const { guard, mocks } = createGuard({ mfaFree: true, provider: createProvider(true) })

    await expect(guard.canActivate(createContext({ user: UNSETUP_USER }))).resolves.toBe(true)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('未登录 → 跳过', async () => {
    const { guard, mocks } = createGuard({ provider: createProvider(true) })

    await expect(guard.canActivate(createContext())).resolves.toBe(true)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })
})

describe('mfa guard：角色 require_mfa + 端策略', () => {
  it('角色 requiresMfa=true → 未绑定 MFA 40114（端策略 false 也不能豁免）', async () => {
    const { policy } = createPolicyService({ requireMfa: false, requireMfaSetup: false })
    const { guard } = createGuard({ policy, provider: createProvider(true) })

    await expect(
      guard.canActivate(createContext({ user: UNSETUP_USER, deviceId: 'device-1' })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
  })

  it('角色 requiresMfa=true + 已绑定未验证 + 缓存 miss → 40115', async () => {
    const { policy } = createPolicyService({ requireMfa: false, requireMfaSetup: false })
    const { guard, mocks } = createGuard({ policy, provider: createProvider(true) })

    await expect(
      guard.canActivate(createContext({ user: UNVERIFIED_USER, deviceId: 'device-1' })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(mocks.getVerifiedCache).toHaveBeenCalledWith('user-1', 'device-1', 'sid-1')
  })

  it('端策略 requireMfa=true + 角色 false → 仍要求 MFA（未绑定 40114）', async () => {
    const { policy, resolveWithMeta } = createPolicyService({
      requireMfa: true,
      requireMfaSetup: true,
    })
    const { guard } = createGuard({ policy, provider: createProvider(false) })

    await expect(
      guard.canActivate(
        createContext({
          user: { ...UNSETUP_USER, ct: 'miniapp' },
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
    expect(resolveWithMeta).toHaveBeenCalledWith('miniapp')
  })

  it('角色与端策略都 false → 跳过（即使已绑定 MFA 且未验证）', async () => {
    const { policy } = createPolicyService({ requireMfa: false, requireMfaSetup: false })
    const { guard, mocks } = createGuard({ policy, provider: createProvider(false) })

    await expect(
      guard.canActivate(createContext({ user: UNVERIFIED_USER, deviceId: 'device-1' })),
    ).resolves.toBe(true)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('仅 requireMfaSetup=true（requireMfa=false、角色 false）→ 未绑定 40114；已绑定未验证放行', async () => {
    const { policy } = createPolicyService({ requireMfa: false, requireMfaSetup: true })
    const { guard, mocks } = createGuard({ policy, provider: createProvider(false) })

    await expect(
      guard.canActivate(createContext({ user: UNSETUP_USER, deviceId: 'device-1' })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)

    await expect(
      guard.canActivate(createContext({ user: UNVERIFIED_USER, deviceId: 'device-1' })),
    ).resolves.toBe(true)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('payload mfaVerified=true → 放行（不读缓存）', async () => {
    const { policy } = createPolicyService({ requireMfa: false, requireMfaSetup: false })
    const { guard, mocks } = createGuard({ policy, provider: createProvider(true) })

    await expect(
      guard.canActivate(
        createContext({ user: { ...UNVERIFIED_USER, mfaVerified: true }, deviceId: 'device-1' }),
      ),
    ).resolves.toBe(true)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('设备级 MFA verified 缓存命中 → 放行', async () => {
    const { policy } = createPolicyService({ requireMfa: false, requireMfaSetup: false })
    const { guard } = createGuard({
      policy,
      provider: createProvider(true),
      verifiedCache: true,
    })

    await expect(
      guard.canActivate(createContext({ user: UNVERIFIED_USER, deviceId: 'device-1' })),
    ).resolves.toBe(true)
  })
})

describe('mfa guard：fail-closed（memo / 策略 / 装配缺失）', () => {
  it('未装配 AuthPolicyService → 要求 MFA + setup（未绑定 40114）', async () => {
    const { guard } = createGuard({ provider: createProvider(false) })

    await expect(
      guard.canActivate(createContext({ user: UNSETUP_USER, deviceId: 'device-1' })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
  })

  it('未装配 AuthPolicyService → 已绑定未验证 + 缓存 miss 40115', async () => {
    const { guard } = createGuard({ provider: createProvider(false) })

    await expect(
      guard.canActivate(createContext({ user: UNVERIFIED_USER, deviceId: 'device-1' })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
  })

  it('授权端口缺失（memo 不可用 → roleRequiresMfa=null）⇒ 策略 fail-closed 要求 MFA', async () => {
    const { policy } = createPolicyService({ requireMfa: false, requireMfaSetup: false })
    const { guard } = createGuard({ policy, provider: undefined })

    await expect(
      guard.canActivate(createContext({ user: UNSETUP_USER, deviceId: 'device-1' })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
  })

  it('授权端口异常（requiresMfa 读取失败 → null）⇒ 策略 fail-closed 要求 MFA', async () => {
    const { policy } = createPolicyService({ requireMfa: false, requireMfaSetup: false })
    const { guard } = createGuard({
      policy,
      provider: createProvider(false, { reject: true }),
    })

    await expect(
      guard.canActivate(createContext({ user: UNVERIFIED_USER, deviceId: 'device-1' })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
  })

  it('端策略读取失败（readFailed=true）⇒ fail-closed 要求 MFA', async () => {
    const { policy } = createPolicyService({
      requireMfa: false,
      requireMfaSetup: false,
      readFailed: true,
    })
    const { guard } = createGuard({ policy, provider: createProvider(false) })

    await expect(
      guard.canActivate(createContext({ user: UNSETUP_USER, deviceId: 'device-1' })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
  })

  it('端策略停用（status=false）⇒ fail-closed 要求 MFA', async () => {
    const { policy } = createPolicyService({
      requireMfa: false,
      requireMfaSetup: false,
      status: false,
    })
    const { guard } = createGuard({ policy, provider: createProvider(false) })

    await expect(
      guard.canActivate(createContext({ user: UNVERIFIED_USER, deviceId: 'device-1' })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
  })
})
