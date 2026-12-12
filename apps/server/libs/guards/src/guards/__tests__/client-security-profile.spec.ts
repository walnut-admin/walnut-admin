import type { ExecutionContext } from '@nestjs/common'
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutAdminExceptionDeviceNotAcceptable } from '@walnut-server/exceptions/base/406'
import { WalnutAdminExceptionMfaRequired } from '@walnut-server/exceptions/business/auth'
import { ClientType, Role } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardCap } from '../cap.guard'
import { resolveGuardRequestClientType } from '../client-profile'
import { WalnutAdminGuardDevice } from '../device.guard'
import { WalnutAdminGuardMFA } from '../mfa.guard'
import { WalnutAdminGuardSign } from '../sign.guard'

/**
 * 端级安全档位接线：guard 只读 `AuthPolicyService` 的 decision，本 spec 用真实 policy
 * + 假端策略解析器，验证 legacy 模式下 `require_*` 档位仍然生效（零行为变化）。
 * 判据（不新增全局 APP_GUARD、不改黄金顺序）：
 * - `require_device=false`：不因**缺失**设备身份拒绝（已提供的合法 id 仍校验）；
 * - `require_sign=false` / `require_cap=false`：对应 guard 直接跳过；
 * - `require_mfa=true`：MFA guard 取消 visitor 豁免；
 * - 已登录请求的 clientType 以 AT `ct` 为权威（自报 header 不能覆盖）。
 * LINK: apps/docs/src/zh-CN/content/backend/permissions/request-security.md
 */

function createPolicyService(options: {
  requireDevice?: boolean
  requireSign?: boolean
  requireCap?: boolean
  requireMfa?: boolean
  clientType?: string
}) {
  const clientType = options.clientType ?? ClientType.ADMIN_WEB
  const policy = {
    realm: 'admin',
    clientType,
    allowConcurrent: true,
    shareToken: false,
    maxSessions: 5,
    onNewLogin: 'reject',
    replaceScope: 'same_client',
    absoluteTtlSeconds: null,
    requireDevice: options.requireDevice ?? true,
    requireSign: options.requireSign ?? true,
    requireCap: options.requireCap ?? true,
    requireMfa: options.requireMfa ?? false,
    status: true,
  }

  const clientPolicyService = {
    resolveByClientType: vi.fn(async () => policy),
    resolveWithMeta: vi.fn(async () => ({
      policy,
      readFailed: false,
      source: 'default',
      version: 0,
    })),
  }

  const configService = {
    get: (key: string) =>
      key === 'auth.admission.obligations'
        ? 'legacy'
        : key === 'auth.admission.mode'
          ? 'observe'
          : undefined,
  }

  return Object.assign(
    new AuthPolicyService(configService as never, clientPolicyService as never),
    {
      resolveByClientType: clientPolicyService.resolveWithMeta,
    },
  )
}

function createContext(options: {
  headers?: Record<string, unknown>
  user?: Record<string, unknown> | null
}): ExecutionContext {
  const request = {
    headers: options.headers ?? {},
    body: {},
    query: {},
    user: options.user ?? undefined,
    isPostman: false,
    signedCookies: {},
    risk: undefined,
  }

  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => function clientProfileSpecHandler() {},
    getClass: () => class ClientProfileSpecController {},
  } as unknown as ExecutionContext
}

describe('client-profile：AT ct 权威优先', () => {
  it('已登录请求忽略自报 header，使用 AT 的 ct', () => {
    expect(
      resolveGuardRequestClientType({
        headers: { 'x-client-type': ClientType.MINIAPP },
        body: {},
        query: {},
        user: { ct: ClientType.ADMIN_WEB },
      }),
    ).toBe(ClientType.ADMIN_WEB)
  })

  it('已登录但 AT 无 ct → 默认 admin-web（不回落到自报 header）', () => {
    expect(
      resolveGuardRequestClientType({
        headers: { 'x-client-type': ClientType.ADMIN_DESKTOP },
        user: {},
      }),
    ).toBe(ClientType.ADMIN_WEB)
  })

  it('未登录一律默认 admin-web：header/body/query 的自报值都不能降档', () => {
    expect(
      resolveGuardRequestClientType({ headers: { 'x-client-type': ClientType.ADMIN_DESKTOP } }),
    ).toBe(ClientType.ADMIN_WEB)
    expect(
      resolveGuardRequestClientType({ headers: {}, body: { clientType: ClientType.MINIAPP } }),
    ).toBe(ClientType.ADMIN_WEB)
    expect(
      resolveGuardRequestClientType({ headers: {}, query: { clientType: ClientType.MINIAPP } }),
    ).toBe(ClientType.ADMIN_WEB)
    expect(resolveGuardRequestClientType({ headers: { 'x-client-type': 'bogus' } })).toBe(
      ClientType.ADMIN_WEB,
    )
  })
})

describe('p1-7：DeviceGuard 档位', () => {
  function createGuard(policy: ReturnType<typeof createPolicyService>) {
    return new WalnutAdminGuardDevice(
      { getAllAndOverride: () => false } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      policy,
    )
  }

  it('require_device=false 且未提供设备 → 放行（不查设备缓存/库）', async () => {
    const policy = createPolicyService({ requireDevice: false })
    const guard = createGuard(policy)

    await expect(guard.canActivate(createContext({}))).resolves.toBe(true)
    expect(policy.resolveByClientType).toHaveBeenCalledTimes(1)
  })

  it('require_device=true（默认）且未提供设备 → 仍 40605', async () => {
    const guard = createGuard(createPolicyService({ requireDevice: true }))

    await expect(guard.canActivate(createContext({}))).rejects.toBeInstanceOf(
      WalnutAdminExceptionDeviceNotAcceptable,
    )
  })
})

describe('p1-7：SignGuard 档位', () => {
  function createGuard(policy: ReturnType<typeof createPolicyService>) {
    return new WalnutAdminGuardSign(
      { getAllAndOverride: () => false } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      policy,
    )
  }

  it('require_sign=false → 跳过签名校验', async () => {
    const guard = createGuard(createPolicyService({ requireSign: false }))

    await expect(guard.canActivate(createContext({}))).resolves.toBe(true)
  })
})

describe('p1-7：CapGuard 档位', () => {
  function createGuard(policy: ReturnType<typeof createPolicyService>) {
    return new WalnutAdminGuardCap(
      { getAllAndOverride: () => false } as never,
      {} as never,
      {} as never,
      {} as never,
      policy,
    )
  }

  it('require_cap=false → 跳过 CAP（无 risk 决策也不 fail-close）', async () => {
    const guard = createGuard(createPolicyService({ requireCap: false }))

    await expect(guard.canActivate(createContext({}))).resolves.toBe(true)
  })
})

describe('p1-7：MFA 档位', () => {
  /** visitor 的 effective 集合由 memo 的授权端口计算（不再看 AT 快照） */
  function visitorProvider() {
    return {
      getRoles: async () => ({
        roleIds: ['r-visitor'],
        roleNames: [Role.VISITOR],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
        currentRole: 'r-visitor',
        currentRoleName: Role.VISITOR,
        mfaSetup: false,
        realm: 'admin',
      }),
      getPermissions: async () => [],
      getDataScope: async () => ({ mode: 'ALL', deptIds: [] }),
    }
  }

  it('require_mfa=true 时 visitor 不再豁免 → 40114（未配置 MFA）', async () => {
    const policy = createPolicyService({ requireMfa: true })
    const guard = new WalnutAdminGuardMFA(
      { getAllAndOverride: () => false } as never,
      { getVerifiedCache: async () => null } as never,
      policy,
      visitorProvider() as never,
    )

    await expect(
      guard.canActivate(
        createContext({
          user: {
            userId: 'u1',
            roleMode: WalnutAdminConstRoleMode.SWITCH,
            currentRoleName: Role.VISITOR,
            mfaSetup: false,
          },
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaRequired)
  })

  it('require_mfa=false（默认）时 visitor 仍豁免', async () => {
    const guard = new WalnutAdminGuardMFA(
      { getAllAndOverride: () => false } as never,
      { getVerifiedCache: async () => null } as never,
      createPolicyService({ requireMfa: false }),
      visitorProvider() as never,
    )

    await expect(
      guard.canActivate(
        createContext({
          user: {
            userId: 'u1',
            roleMode: WalnutAdminConstRoleMode.SWITCH,
            currentRoleName: Role.VISITOR,
            mfaSetup: false,
          },
        }),
      ),
    ).resolves.toBe(true)
  })
})
