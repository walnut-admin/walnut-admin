import type { ExecutionContext } from '@nestjs/common'
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import {
  WalnutAdminExceptionMfaRequired,
  WalnutAdminExceptionMfaVerifyFailed,
} from '@walnut-server/exceptions/business/auth'
import { ClientType, Role } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardMFA } from '../mfa.guard'

/**
 * MFA guard 的短路顺序即安全语义；每条用例同时断言前序腿没跑。
 * - `@WalnutAdminGuardMFAFree` / 无 `request.user` / `switchable`+visitor ⇒ 放行；
 * - `mfa_setup=false` ⇒ 40114（先于 payload 的 mfaVerified，信任位绕不过 setup 闸门）；
 * - payload `mfaVerified=true` 或设备级 verified 缓存命中 ⇒ 放行；
 * - 缓存 miss（含无 DEVICE_ID / 坏签名 false）⇒ 40115 fail-closed；
 * - visitor 只在 roleNames 里、currentRoleName=admin ⇒ 不跳过（判据是模式+当前角色）。
 */

interface IMfaGuardMocks {
  getVerifiedCache: ReturnType<typeof vi.fn>
}

function createGuard(options: { mfaFree?: boolean; provider?: unknown; policy?: unknown } = {}): {
  guard: WalnutAdminGuardMFA
  mocks: IMfaGuardMocks
} {
  const mocks: IMfaGuardMocks = {
    getVerifiedCache: vi.fn(async () => null),
  }

  const reflector = {
    // 真实 Reflector 用 Symbol 键在 handler/class 上取元数据；这里只关心「装饰器在不在」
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

/**
 * 生产组合根一定有 AuthPolicyService；visitor 语义用例用它（端策略可读且
 * require_mfa=false），fallback 用例保持 undefined 以验证未装配分支。
 */
function createDefaultPolicyService(): AuthPolicyService {
  return new AuthPolicyService(undefined, {
    resolveWithMeta: async () => ({
      policy: { status: true, requireMfa: false },
      readFailed: false,
      source: 'default' as const,
      version: 0,
    }),
  } as never)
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

async function caught(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  )
}

/** 已登录、开了 MFA、payload 未标记验证过（登录时 isTrusted=false 的真实形态） */
const UNVERIFIED_USER = {
  userId: 'user-1',
  sid: 'sid-1',
  roleMode: WalnutAdminConstRoleMode.COMBINE,
  currentRoleName: Role.ADMIN,
  mfaSetup: true,
  mfaVerified: false,
}

/** 已登录的 switchable visitor —— 跳过的唯一合法形态 */
const VISITOR_USER = {
  userId: 'visitor-1',
  roleMode: WalnutAdminConstRoleMode.SWITCH,
  currentRoleName: Role.VISITOR,
  mfaSetup: true,
  mfaVerified: false,
}

describe('mfa guard：短路腿（MFAFree / 未登录 / visitor）', () => {
  it('策略服务未装配（fail-closed）：app realm miniapp 未绑定 MFA → 40114（不再放行）', async () => {
    const { guard } = createGuard()

    await expect(
      guard.canActivate(
        createContext({
          user: { ...UNVERIFIED_USER, realm: 'app', ct: 'miniapp', mfaSetup: false },
          deviceId: 'device-1',
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
  })

  it('admin realm × miniapp 且未配置 MFA：fallback 用 user.realm → 仍 40114（K7b）', async () => {
    const { guard } = createGuard()

    await expect(
      guard.canActivate(
        createContext({
          user: { ...UNVERIFIED_USER, realm: 'admin', ct: 'miniapp', mfaSetup: false },
          deviceId: 'device-1',
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
  })

  it('浏览器端未配置 MFA 仍 40114（不放宽 admin-web 基线）', async () => {
    const { guard } = createGuard()

    await expect(
      guard.canActivate(
        createContext({
          user: { ...UNVERIFIED_USER, ct: 'admin-web', mfaSetup: false },
          deviceId: 'device-1',
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
  })

  it('装饰器 MFAFree ⇒ 放行，且一次缓存都不查（P1 先于一切）', async () => {
    const { guard, mocks } = createGuard({ mfaFree: true })

    await expect(
      guard.canActivate(createContext({ user: UNVERIFIED_USER, deviceId: 'device-1' })),
    ).resolves.toBe(true)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('无 request.user（JwtOptional 降级为匿名）⇒ 放行，不查缓存（P3）', async () => {
    const { guard, mocks } = createGuard()

    await expect(
      guard.canActivate(createContext({ user: null, deviceId: 'device-1' })),
    ).resolves.toBe(true)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('switchable + currentRoleName=visitor ⇒ 放行，且不查设备缓存（P4）', async () => {
    const { guard, mocks } = createGuard({
      policy: createDefaultPolicyService(),
      provider: {
        getRoles: async () => ({
          roleIds: ['r-visitor'],
          roleNames: [Role.VISITOR],
          roleMode: WalnutAdminConstRoleMode.SWITCH,
          effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
          currentRole: 'r-visitor',
          currentRoleName: Role.VISITOR,
          mfaSetup: true,
          realm: 'admin',
        }),
        getPermissions: async () => [],
        getDataScope: async () => ({ mode: 'ALL', deptIds: [] }),
      },
    })

    await expect(
      guard.canActivate(createContext({ user: VISITOR_USER, deviceId: 'device-1' })),
    ).resolves.toBe(true)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('p1：GLOBAL=COMBINE + 行值 SWITCH + [visitor,admin] + current=visitor ⇒ 不跳过（40115）', async () => {
    // 旧实现看行值（SWITCH + visitor）会跳过 MFA；permission/role guard 已按
    // effective COMBINE 合并全部角色（含 admin），形成 step-up 绕过。
    const provider = {
      getRoles: vi.fn(async () => ({
        roleIds: ['role-visitor', 'role-admin'],
        roleNames: [Role.VISITOR, Role.ADMIN],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
        currentRole: 'role-visitor',
        currentRoleName: Role.VISITOR,
        mfaSetup: true,
        realm: 'admin',
      })),
      getPermissions: vi.fn(async () => []),
      getDataScope: vi.fn(),
    }
    const { guard, mocks } = createGuard({ provider })

    const error = await caught(
      guard.canActivate(
        createContext({
          user: { ...VISITOR_USER, roleNames: [Role.VISITOR, Role.ADMIN] },
          deviceId: 'device-1',
        }),
      ),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(mocks.getVerifiedCache).toHaveBeenCalledTimes(1)
    expect(provider.getRoles).toHaveBeenCalledWith('visitor-1', undefined, undefined)
  })

  it('p1：effective SWITCH + current=visitor ⇒ 仍跳过（合法 visitor 不受影响）', async () => {
    const provider = {
      getRoles: vi.fn(async () => ({
        roleIds: ['role-visitor'],
        roleNames: [Role.VISITOR],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
        currentRole: 'role-visitor',
        currentRoleName: Role.VISITOR,
        mfaSetup: true,
        realm: 'admin',
      })),
      getPermissions: vi.fn(async () => []),
      getDataScope: vi.fn(),
    }
    const { guard, mocks } = createGuard({
      policy: createDefaultPolicyService(),
      provider,
    })

    await expect(
      guard.canActivate(createContext({ user: VISITOR_USER, deviceId: 'device-1' })),
    ).resolves.toBe(true)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('p1：effective COMBINE 但集合只有 visitor ⇒ 仍跳过（访客只读身份）', async () => {
    const provider = {
      getRoles: vi.fn(async () => ({
        roleIds: ['role-visitor'],
        roleNames: [Role.VISITOR],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
        currentRole: 'role-visitor',
        currentRoleName: Role.VISITOR,
        mfaSetup: true,
        realm: 'admin',
      })),
      getPermissions: vi.fn(async () => []),
      getDataScope: vi.fn(),
    }
    const { guard, mocks } = createGuard({
      policy: createDefaultPolicyService(),
      provider,
    })

    await expect(
      guard.canActivate(createContext({ user: VISITOR_USER, deviceId: 'device-1' })),
    ).resolves.toBe(true)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('p1：授权端口异常 ⇒ fail-closed，不跳过 MFA（40115）', async () => {
    const provider = {
      getRoles: vi.fn(async () => {
        throw new Error('authz unavailable')
      }),
      getPermissions: vi.fn(async () => []),
      getDataScope: vi.fn(),
    }
    const { guard, mocks } = createGuard({ provider })

    const error = await caught(
      guard.canActivate(createContext({ user: VISITOR_USER, deviceId: 'device-1' })),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(mocks.getVerifiedCache).toHaveBeenCalledTimes(1)
  })

  it('反例：combinable 用户 roleNames 含 visitor、currentRoleName=admin ⇒ 不跳过，缓存 miss 仍 40115', async () => {
    const { guard, mocks } = createGuard()

    const error = await caught(
      guard.canActivate(
        createContext({
          user: { ...UNVERIFIED_USER, roleNames: [Role.ADMIN, Role.VISITOR] },
          deviceId: 'device-1',
        }),
      ),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(mocks.getVerifiedCache).toHaveBeenCalledTimes(1)
  })

  it('反例：switchable 但 currentRoleName=admin ⇒ 不跳过（P4 要两个条件同时成立）', async () => {
    const { guard, mocks } = createGuard()

    const error = await caught(
      guard.canActivate(
        createContext({
          user: {
            ...UNVERIFIED_USER,
            roleMode: WalnutAdminConstRoleMode.SWITCH,
            currentRoleName: Role.ADMIN,
          },
          deviceId: 'device-1',
        }),
      ),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(mocks.getVerifiedCache).toHaveBeenCalledTimes(1)
  })
})

describe('mfa guard：AuthPolicyService 未装配时按 realm fail-closed', () => {
  function visitorProvider() {
    return {
      getRoles: async () => ({
        roleIds: ['role-visitor'],
        roleNames: [Role.VISITOR],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
        currentRole: 'role-visitor',
        currentRoleName: Role.VISITOR,
        mfaSetup: true,
        realm: 'admin',
      }),
      getPermissions: async () => [],
      getDataScope: async () => ({ mode: 'ALL', deptIds: [] }),
    }
  }

  /** 非 visitor 集合：app realm 用例必须走 `!requireMfa && !isBrowserClientType`，不能被 visitor 豁免短路 */
  function nonVisitorProvider() {
    return {
      getRoles: async () => ({
        roleIds: ['role-admin'],
        roleNames: [Role.ADMIN],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
        currentRole: 'role-admin',
        currentRoleName: Role.ADMIN,
        mfaSetup: true,
        realm: 'app',
      }),
      getPermissions: async () => [],
      getDataScope: async () => ({ mode: 'ALL', deptIds: [] }),
    }
  }

  it.each([
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  ])('admin realm %s：visitor-only 也不豁免，未配置 MFA → 40114', async (clientType) => {
    const { guard } = createGuard({ provider: visitorProvider() })

    const error = await caught(
      guard.canActivate(
        createContext({
          user: { ...VISITOR_USER, ct: clientType, mfaSetup: false },
          deviceId: 'device-1',
        }),
      ),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaRequired)
  })

  it('mobile-app 已配置 MFA 但本次未验证：visitor-only 不豁免 → 40115', async () => {
    const { guard } = createGuard({ provider: visitorProvider() })

    const error = await caught(
      guard.canActivate(
        createContext({
          user: { ...VISITOR_USER, ct: ClientType.MOBILE_APP },
          deviceId: 'device-1',
        }),
      ),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
  })

  it('缺失 AuthPolicyService 时 app realm 也 fail-closed（visitor 不豁免 / 未绑 MFA 40114）', async () => {
    const visitor = createGuard({ provider: visitorProvider() })

    await expect(
      visitor.guard.canActivate(
        createContext({
          user: { ...VISITOR_USER, realm: 'app', ct: ClientType.MINIAPP, mfaSetup: false },
          deviceId: 'device-1',
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
    expect(visitor.mocks.getVerifiedCache).not.toHaveBeenCalled()

    const native = createGuard({ provider: nonVisitorProvider() })

    await expect(
      native.guard.canActivate(
        createContext({
          user: {
            ...UNVERIFIED_USER,
            realm: 'app',
            ct: ClientType.MOBILE_APP,
            mfaSetup: false,
          },
          deviceId: 'device-1',
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
    expect(native.mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('缺失 AuthPolicyService 时 app realm 已绑 MFA 但未验证 → 40115（不豁免）', async () => {
    const visitor = createGuard({ provider: visitorProvider() })

    await expect(
      visitor.guard.canActivate(
        createContext({
          user: { ...VISITOR_USER, realm: 'app', ct: ClientType.MINIAPP, mfaSetup: true },
          deviceId: 'device-1',
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
  })
})

describe('mfa guard：app realm 的 MFA 策略边界（正常显式配置 / 读失败 / 未绑 MFA）', () => {
  function createPolicyService(options: {
    readFailed?: boolean
    requireMfa?: boolean
    requireMfaSetup?: boolean
  }): AuthPolicyService {
    return new AuthPolicyService(undefined, {
      resolveWithMeta: async () => ({
        policy: {
          status: true,
          requireMfa: options.requireMfa ?? false,
          requireMfaSetup: options.requireMfaSetup ?? false,
        },
        readFailed: options.readFailed ?? false,
        source: 'default' as const,
        version: 0,
      }),
    } as never)
  }

  function appUser(overrides: Record<string, unknown> = {}) {
    return {
      ...UNVERIFIED_USER,
      realm: 'app',
      ct: ClientType.MINIAPP,
      mfaSetup: false,
      ...overrides,
    }
  }

  it('正常策略显式 require_mfa=false / require_mfa_setup=false → 未绑 MFA 的 app 用户放行', async () => {
    const { guard, mocks } = createGuard({
      policy: createPolicyService({ requireMfa: false, requireMfaSetup: false }),
    })

    await expect(
      guard.canActivate(createContext({ user: appUser(), deviceId: 'device-1' })),
    ).resolves.toBe(true)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('正常策略显式 require_mfa=true → 未绑 MFA 的 app 用户 40114（requireMfa 同时要求 setup）', async () => {
    const { guard, mocks } = createGuard({
      policy: createPolicyService({ requireMfa: true, requireMfaSetup: false }),
    })

    await expect(
      guard.canActivate(createContext({ user: appUser(), deviceId: 'device-1' })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('策略读失败 → 未绑 MFA 的 app 用户 40114（不能靠 mfaSetup=false 绕过）', async () => {
    const { guard, mocks } = createGuard({
      policy: createPolicyService({ readFailed: true, requireMfa: false, requireMfaSetup: false }),
    })

    await expect(
      guard.canActivate(createContext({ user: appUser(), deviceId: 'device-1' })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('策略读失败 → 已绑 MFA 但本次未验证的 app 用户 40115（走设备缓存校验）', async () => {
    const { guard, mocks } = createGuard({
      policy: createPolicyService({ readFailed: true, requireMfa: false, requireMfaSetup: false }),
    })

    await expect(
      guard.canActivate(
        createContext({ user: appUser({ mfaSetup: true }), deviceId: 'device-1' }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(mocks.getVerifiedCache).toHaveBeenCalledTimes(1)
  })

  it('策略读失败 → app visitor-only 不豁免（即使是 visitor，也要 MFA）', async () => {
    const provider = {
      getRoles: async () => ({
        roleIds: ['role-visitor'],
        roleNames: [Role.VISITOR],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
        currentRole: 'role-visitor',
        currentRoleName: Role.VISITOR,
        mfaSetup: false,
        realm: 'app',
      }),
      getPermissions: async () => [],
      getDataScope: async () => ({ mode: 'ALL', deptIds: [] }),
    }
    const { guard } = createGuard({
      policy: createPolicyService({ readFailed: true, requireMfa: false, requireMfaSetup: false }),
      provider,
    })

    await expect(
      guard.canActivate(
        createContext({
          user: { ...VISITOR_USER, realm: 'app', ct: ClientType.MINIAPP, mfaSetup: false },
          deviceId: 'device-1',
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
  })
})

describe('mfa guard：mfa_setup 闸门（P5）先于 payload 信任位（P6）', () => {
  it('mfa_setup=false ⇒ 40114 MfaRequired，且不查设备缓存', async () => {
    const { guard, mocks } = createGuard()

    const error = await caught(
      guard.canActivate(
        createContext({
          user: { ...UNVERIFIED_USER, mfaSetup: false },
          deviceId: 'device-1',
        }),
      ),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaRequired)
    expect(error).not.toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('反例：mfa_setup=false + payload mfaVerified=true ⇒ 仍是 40114（信任位绕不过 setup 闸门）', async () => {
    const { guard, mocks } = createGuard()

    const error = await caught(
      guard.canActivate(
        createContext({
          user: { ...UNVERIFIED_USER, mfaSetup: false, mfaVerified: true },
          deviceId: 'device-1',
        }),
      ),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaRequired)
    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })
})

describe('mfa guard：已 setup 后的两腿（payload 信任位 / 设备级 verified 缓存）', () => {
  it('payload mfaVerified=true ⇒ 放行，且与设备缓存解耦（不查缓存）', async () => {
    const { guard, mocks } = createGuard()
    mocks.getVerifiedCache.mockResolvedValue(null)

    await expect(
      guard.canActivate(
        createContext({
          user: { ...UNVERIFIED_USER, mfaVerified: true },
          deviceId: 'device-1',
        }),
      ),
    ).resolves.toBe(true)

    expect(mocks.getVerifiedCache).not.toHaveBeenCalled()
  })

  it('缓存命中 ⇒ 放行，且按 (userId, deviceId) 精确查键', async () => {
    const { guard, mocks } = createGuard()
    mocks.getVerifiedCache.mockResolvedValue(true)

    await expect(
      guard.canActivate(createContext({ user: UNVERIFIED_USER, deviceId: 'device-A' })),
    ).resolves.toBe(true)

    expect(mocks.getVerifiedCache).toHaveBeenCalledWith('user-1', 'device-A', 'sid-1')
    expect(mocks.getVerifiedCache).toHaveBeenCalledTimes(1)
  })

  it('缓存 miss ⇒ 40115 MfaVerifyFailed（不是 40114：setup 已过，缺的是本次验证）', async () => {
    const { guard, mocks } = createGuard()

    const error = await caught(
      guard.canActivate(createContext({ user: UNVERIFIED_USER, deviceId: 'device-A' })),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(error).not.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
    expect(mocks.getVerifiedCache).toHaveBeenCalledWith('user-1', 'device-A', 'sid-1')
  })

  it('反例：另一台设备的可信值不算命中（键空间按 deviceId 隔离）', async () => {
    const { guard, mocks } = createGuard()
    // 真实缓存键是 AUTH:MFA:VERIFIED:<userId>:<deviceId>：A 有值、B 无值
    mocks.getVerifiedCache.mockResolvedValueOnce(true)
    mocks.getVerifiedCache.mockResolvedValueOnce(null)

    await expect(
      guard.canActivate(createContext({ user: UNVERIFIED_USER, deviceId: 'device-A' })),
    ).resolves.toBe(true)

    const error = await caught(
      guard.canActivate(createContext({ user: UNVERIFIED_USER, deviceId: 'device-B' })),
    )
    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)

    // 守卫逐请求按当前设备查键，不会复用上一次的结果
    expect(mocks.getVerifiedCache).toHaveBeenNthCalledWith(1, 'user-1', 'device-A', 'sid-1')
    expect(mocks.getVerifiedCache).toHaveBeenNthCalledWith(2, 'user-1', 'device-B', 'sid-1')
  })

  it('反例：同设备另一会话（不同 sid）的验证不算命中（键空间按 sid 隔离）', async () => {
    const { guard, mocks } = createGuard()
    // 同设备两个 clientType 会话：会话 A 完成 MFA 写了 sid-A 的键；会话 B（sid-B）必须 miss
    mocks.getVerifiedCache.mockResolvedValueOnce(true)
    mocks.getVerifiedCache.mockResolvedValueOnce(null)

    await expect(
      guard.canActivate(
        createContext({ user: { ...UNVERIFIED_USER, sid: 'sid-a' }, deviceId: 'device-A' }),
      ),
    ).resolves.toBe(true)

    const error = await caught(
      guard.canActivate(
        createContext({ user: { ...UNVERIFIED_USER, sid: 'sid-b' }, deviceId: 'device-A' }),
      ),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(mocks.getVerifiedCache).toHaveBeenNthCalledWith(1, 'user-1', 'device-A', 'sid-a')
    expect(mocks.getVerifiedCache).toHaveBeenNthCalledWith(2, 'user-1', 'device-A', 'sid-b')
  })

  it('非浏览器端：无 DEVICE_ID cookie 时用 x-device-id header 取设备（统一 helper）', async () => {
    const { guard, mocks } = createGuard()
    mocks.getVerifiedCache.mockResolvedValue(true)

    await expect(
      guard.canActivate(
        createContext({ user: UNVERIFIED_USER, headers: { 'x-device-id': 'device-header' } }),
      ),
    ).resolves.toBe(true)

    expect(mocks.getVerifiedCache).toHaveBeenCalledWith('user-1', 'device-header', 'sid-1')
  })
})

describe('mfa guard：设备凭据异常的边界（fail-closed）', () => {
  it('无 DEVICE_ID cookie ⇒ 缓存键退化但必然 miss ⇒ 40115（缺设备不放行）', async () => {
    const { guard, mocks } = createGuard()

    const error = await caught(guard.canActivate(createContext({ user: UNVERIFIED_USER })))

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(mocks.getVerifiedCache).toHaveBeenCalledWith('user-1', '', 'sid-1')
  })

  it('坏签名 cookie（cookie-parser 返回 false）⇒ 同样 miss ⇒ 40115，不会把 false 当成命中', async () => {
    const { guard, mocks } = createGuard()

    const error = await caught(
      guard.canActivate(createContext({ user: UNVERIFIED_USER, deviceId: false })),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(mocks.getVerifiedCache).toHaveBeenCalledWith('user-1', '', 'sid-1')
  })
})
