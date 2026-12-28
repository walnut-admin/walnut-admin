import type { ExecutionContext } from '@nestjs/common'
import type { Reflector } from '@nestjs/core'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'
import { WalnutAdminConstDecoratorRoleMetadataKey } from '@walnut-server/const/decorator/role'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import {
  WalnutAdminExceptionNoAccessPermission,
  WalnutAdminExceptionNoAccessRolePermission,
} from '@walnut-server/exceptions/business/auth'
import { Role } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardAuthorization } from '../authorization.guard'
import { WALNUT_ADMIN_CONST_DECORATOR_VISITOR_DENY_KEY } from '../visitor.guard'

/**
 * K5 · 全局 Authorization 的组合判定：
 * - `@Public` 跳过资源授权；
 * - 无资源元数据 → 不进入判定（缺准入元数据由 AdmissionGuard 40122 负责）；
 * - 角色门先于权限门（旧方法级 UseGuards 的装配顺序）；
 * - `@DynamicAuthorization` 跳过静态 PERMISSION，但不豁免角色；
 * - 端口 / memo 缺失时 fail-closed（40105 / 40106）。
 */

interface IProviderMock {
  getRoles: ReturnType<typeof vi.fn>
  getPermissions: ReturnType<typeof vi.fn>
  getDataScope: ReturnType<typeof vi.fn>
}

function createProvider(
  options: {
    roleNames?: string[]
    roleMode?: string
    currentRoleName?: string
    permissions?: string[]
    hasSuper?: boolean
    readOnlyOnly?: boolean
  } = {},
): IProviderMock {
  const roleMode = options.roleMode ?? WalnutAdminConstRoleMode.COMBINE
  const roleNames = options.roleNames ?? [Role.ADMIN]
  const currentRoleName = options.currentRoleName ?? Role.ADMIN

  return {
    getRoles: vi.fn(async () => ({
      roleIds: roleNames.map((_, index) => `r-${index}`),
      roleNames,
      roleMode,
      effectiveRoleMode: roleMode,
      currentRole: null,
      currentRoleName,
      hasSuper: options.hasSuper ?? false,
      readOnlyOnly: options.readOnlyOnly ?? false,
      requiresMfa: false,
      readOnlyRoleIds:
        options.readOnlyOnly === true ? roleNames.map((_, index) => `r-${index}`) : [],
    })),
    getPermissions: vi.fn(async () => options.permissions ?? []),
    getDataScope: vi.fn(async () => ({ mode: 'ALL', deptIds: [] })),
  }
}

function createContext(
  user: Record<string, unknown> | null = { userId: 'u-authz' },
): ExecutionContext {
  const request = { user, auth: undefined, signedCookies: {} }
  return {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => function authorizationGuardSpecHandler() {},
    getClass: () => class AuthorizationGuardSpecController {},
  } as unknown as ExecutionContext
}

function createGuard(
  metadata: Record<PropertyKey, unknown>,
  provider?: IProviderMock,
): { guard: WalnutAdminGuardAuthorization; provider: IProviderMock } {
  const reflector = {
    getAllAndOverride: (key: PropertyKey) => metadata[key],
  } as unknown as Reflector

  const effectiveProvider = provider ?? createProvider()
  return {
    guard: new WalnutAdminGuardAuthorization(reflector, effectiveProvider as never),
    provider: effectiveProvider,
  }
}

const PUBLIC = WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC
const PERMISSION = WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION
const ROLE = WalnutAdminConstDecoratorRoleMetadataKey.ROLE
const DYNAMIC = WalnutAdminConstDecoratorAuthMetadataKey.DYNAMIC_AUTHORIZATION
const VISITOR_DENY = WALNUT_ADMIN_CONST_DECORATOR_VISITOR_DENY_KEY

describe('authorization guard：无资源元数据 / Public 不进入判定', () => {
  it('没有任何权限/角色元数据 → 放行且不读 provider（default-deny 归 AdmissionGuard）', async () => {
    const { guard, provider } = createGuard({})

    await expect(guard.canActivate(createContext())).resolves.toBe(true)
    expect(provider.getRoles).not.toHaveBeenCalled()
    expect(provider.getPermissions).not.toHaveBeenCalled()
  })

  it('@Public + 权限元数据 → 跳过资源授权（公开声明优先）', async () => {
    const { guard, provider } = createGuard({
      [PUBLIC]: { reason: 'public spec' },
      [PERMISSION]: 'system:user:list',
    })

    await expect(guard.canActivate(createContext(null))).resolves.toBe(true)
    expect(provider.getRoles).not.toHaveBeenCalled()
  })
})

describe('authorization guard：Permission / Role 组合', () => {
  it('只有权限元数据：有权限 → true；无权限 → 40105', async () => {
    const granted = createGuard(
      { [PERMISSION]: 'system:user:list' },
      createProvider({ permissions: ['system:user:list'] }),
    )
    await expect(granted.guard.canActivate(createContext())).resolves.toBe(true)

    const denied = createGuard(
      { [PERMISSION]: 'system:user:list' },
      createProvider({ permissions: ['system:role:list'] }),
    )
    await expect(denied.guard.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })

  it('只有角色元数据：命中 → true；未命中 → 40106', async () => {
    const granted = createGuard({ [ROLE]: Role.ADMIN }, createProvider({ roleNames: [Role.ADMIN] }))
    await expect(granted.guard.canActivate(createContext())).resolves.toBe(true)

    const denied = createGuard({ [ROLE]: Role.ROOT }, createProvider({ roleNames: [Role.ADMIN] }))
    await expect(denied.guard.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessRolePermission,
    )
  })

  it('同时挂权限 + 角色：角色门先执行（角色失败即 40106，与旧方法级顺序一致）', async () => {
    const { guard } = createGuard(
      { [ROLE]: Role.ROOT, [PERMISSION]: 'system:user:list' },
      createProvider({ roleNames: [Role.ADMIN], permissions: [] }),
    )

    await expect(guard.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessRolePermission,
    )
  })

  it('同时挂权限 + 角色：角色通过后权限门仍生效（无权限 → 40105）', async () => {
    const { guard } = createGuard(
      { [ROLE]: Role.ADMIN, [PERMISSION]: 'system:user:list' },
      createProvider({ roleNames: [Role.ADMIN], permissions: [] }),
    )

    await expect(guard.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })

  it('@VisitorDeny + readOnlyOnly：资源门前返回 40105（不回退成 40106）', async () => {
    const { guard } = createGuard(
      {
        [VISITOR_DENY]: true,
        [ROLE]: Role.ROOT,
        [PERMISSION]: 'system:device:list',
      },
      createProvider({
        roleMode: WalnutAdminConstRoleMode.COMBINE,
        roleNames: [Role.VISITOR],
        currentRoleName: Role.VISITOR,
        permissions: ['system:device:list'],
        readOnlyOnly: true,
      }),
    )

    await expect(guard.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })

  it('@VisitorDeny + 非只读角色：继续走角色 / 权限判定', async () => {
    const { guard } = createGuard(
      { [VISITOR_DENY]: true, [ROLE]: Role.ROOT },
      createProvider({ roleNames: [Role.ADMIN] }),
    )

    await expect(guard.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessRolePermission,
    )
  })

  it('provider 缺失 → 权限判定 fail-closed 40105', async () => {
    const guard = new WalnutAdminGuardAuthorization(
      {
        getAllAndOverride: (key: PropertyKey) =>
          key === PERMISSION ? 'system:user:list' : undefined,
      } as unknown as Reflector,
      undefined,
    )

    await expect(guard.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })
})

describe('authorization guard：@DynamicAuthorization 动态豁免', () => {
  it('动态授权 + 静态 PERMISSION：无权限也放行（由动态 guard 判定）', async () => {
    const { guard } = createGuard(
      {
        [PERMISSION]: 'app:key:read',
        [DYNAMIC]: { owner: 'app-domain/key', reason: 'per :type', expiresAt: '2027-06-30' },
      },
      createProvider({ permissions: [] }),
    )

    await expect(guard.canActivate(createContext())).resolves.toBe(true)
  })

  it('动态授权不豁免角色元数据：角色未命中仍 40106', async () => {
    const { guard } = createGuard(
      {
        [ROLE]: Role.ROOT,
        [PERMISSION]: 'app:key:read',
        [DYNAMIC]: { owner: 'app-domain/key', reason: 'per :type', expiresAt: '2027-06-30' },
      },
      createProvider({ roleNames: [Role.ADMIN], permissions: [] }),
    )

    await expect(guard.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessRolePermission,
    )
  })
})
