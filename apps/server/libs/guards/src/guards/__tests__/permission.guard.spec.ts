import type { ExecutionContext } from '@nestjs/common'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { Role } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardPermission } from '../permission.guard'

/**
 * permission guard 的 super / 只读 / 匹配行为。
 * super 短路只认显式 `is_super`（provider 计算的 hasSuper），不再按角色名。
 * 守卫改为只依赖授权端口；角色快照与权限串都从 provider 取，不再读 AT payload
 * 或 `AUTH:PERMISSIONS` 设备缓存。
 * 数组未显式 mode 时 fail-closed（and）；授予侧通配符由 matcher 覆盖。
 */

interface IGuardProviderMock {
  roles: {
    roleIds: string[]
    roleNames: string[]
    roleMode: string
    effectiveRoleMode: string
    currentRole: string | null
    currentRoleName: string
    hasSuper: boolean
    readOnlyOnly: boolean
    requiresMfa: boolean
    readOnlyRoleIds: string[]
  }
  permissions: string[]
  getRoles: ReturnType<typeof vi.fn>
  getPermissions: ReturnType<typeof vi.fn>
  getDataScope: ReturnType<typeof vi.fn>
}

function createContext(user: Record<string, unknown>): ExecutionContext {
  const request = { user, signedCookies: {} }
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => function permissionGuardSpecHandler() {},
    getClass: () => class PermissionGuardSpecController {},
  } as unknown as ExecutionContext
}

function createGuard(
  permission: string | string[],
  mode: string | undefined,
  providerOptions: {
    roleNames?: string[]
    roleMode?: string
    currentRoleName?: string
    permissions?: string[]
    hasSuper?: boolean
    readOnlyOnly?: boolean
  } = {},
): { guard: WalnutAdminGuardPermission; provider: IGuardProviderMock } {
  const reflector = {
    getAllAndOverride: (key: string) => {
      if (key === WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION) return permission
      if (key === WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION_MODE) return mode
      return undefined
    },
  }

  const roleMode = providerOptions.roleMode ?? WalnutAdminConstRoleMode.SWITCH
  const roleNames = providerOptions.roleNames ?? [Role.ADMIN]
  const currentRoleName = providerOptions.currentRoleName ?? Role.ADMIN

  const provider: IGuardProviderMock = {
    roles: {
      roleIds: ['r1'],
      roleNames,
      roleMode,
      effectiveRoleMode: roleMode,
      currentRole: null,
      currentRoleName,
      hasSuper: providerOptions.hasSuper ?? false,
      readOnlyOnly: providerOptions.readOnlyOnly ?? false,
      requiresMfa: false,
      readOnlyRoleIds: providerOptions.readOnlyOnly === true ? ['r1'] : [],
    },
    permissions: providerOptions.permissions ?? [],
    getRoles: vi.fn(async () => provider.roles),
    getPermissions: vi.fn(async () => provider.permissions),
    getDataScope: vi.fn(),
  }

  const guard = new WalnutAdminGuardPermission(reflector as never, provider as never)

  return { guard, provider }
}

describe('permission guard：无元数据 fail-closed（复审 2026-12-11）', () => {
  it('guard 被直接 UseGuards 且没有 @HasPermission 元数据 → 40105，不 warn 放行', async () => {
    const { guard } = createGuard(undefined as never, undefined, {
      permissions: ['system:user:list'],
    })

    await expect(guard.canActivate(createContext({ userId: 'u1' }))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })
})

describe('permission guard：P0-5 super 显式属性短路', () => {
  it('hasSuper=true → 短路放行（不依赖角色名）', async () => {
    const { guard } = createGuard('system:user:create', 'and', {
      roleMode: WalnutAdminConstRoleMode.COMBINE,
      roleNames: [Role.ADMIN, Role.ROOT],
      currentRoleName: Role.ADMIN,
      hasSuper: true,
    })

    await expect(
      guard.canActivate(
        createContext({
          userId: 'u1',
          roleMode: WalnutAdminConstRoleMode.SWITCH,
          currentRoleName: Role.ADMIN,
          roleNames: [Role.ADMIN],
        }),
      ),
    ).resolves.toBe(true)
  })

  it('hasSuper=false 且无权限 → 40105（不放宽普通用户判据）', async () => {
    const { guard } = createGuard('system:user:create', 'and', {
      roleMode: WalnutAdminConstRoleMode.COMBINE,
      roleNames: [Role.ADMIN],
      permissions: [],
    })

    await expect(
      guard.canActivate(
        createContext({
          userId: 'u1',
          roleMode: WalnutAdminConstRoleMode.COMBINE,
          currentRoleName: Role.ADMIN,
          roleNames: [Role.ADMIN],
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessPermission)
  })

  it('sWITCH + 当前角色非 super（即使绑定角色名含 root）→ 不短路，走权限判定', async () => {
    const { guard } = createGuard('system:user:create', 'and', {
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      roleNames: [Role.ADMIN],
      currentRoleName: Role.ADMIN,
      permissions: [],
    })

    await expect(
      guard.canActivate(
        createContext({
          userId: 'u1',
          roleMode: WalnutAdminConstRoleMode.SWITCH,
          currentRoleName: Role.ADMIN,
          roleNames: [Role.ADMIN, Role.ROOT],
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessPermission)
  })
})

describe('permission guard：P2-1 端口与 P2-2 匹配', () => {
  it('provider 命中精确权限 → 放行；GET 走 provider 而不是 request.user 快照', async () => {
    const { guard, provider } = createGuard('art.add', 'and', {
      permissions: ['art.add'],
    })

    await expect(
      guard.canActivate(
        createContext({
          userId: 'u1',
          roleNames: [Role.VISITOR],
          currentRoleName: Role.VISITOR,
        }),
      ),
    ).resolves.toBe(true)

    expect(provider.getRoles).toHaveBeenCalledWith('u1', undefined)
    expect(provider.getPermissions).toHaveBeenCalledTimes(1)
  })

  it('授予侧通配符：art.* 放行 art.add，反向不放行', async () => {
    const wildcard = createGuard('art.add', 'and', { permissions: ['art.*'] })
    await expect(wildcard.guard.canActivate(createContext({ userId: 'u1' }))).resolves.toBe(true)

    const reverse = createGuard('art.*', 'and', { permissions: ['art.add'] })
    await expect(reverse.guard.canActivate(createContext({ userId: 'u1' }))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })

  it('数组未显式 mode 时 fail-closed（and）', async () => {
    const { guard } = createGuard(['art.add', 'art.update'], undefined, {
      permissions: ['art.add'],
    })

    await expect(guard.canActivate(createContext({ userId: 'u1' }))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })

  it('显式 or 只需任一命中', async () => {
    const { guard } = createGuard(['art.add', 'art.update'], 'or', {
      permissions: ['art.update'],
    })

    await expect(guard.canActivate(createContext({ userId: 'u1' }))).resolves.toBe(true)
  })

  it('只读角色（readOnlyOnly）：后缀白名单是上限，必须同时由 effective 权限集实际授予', async () => {
    // 白名单 + 已授予 → 放行
    const read = createGuard('system:user:list', 'and', {
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      roleNames: [Role.VISITOR],
      currentRoleName: Role.VISITOR,
      permissions: ['system:user:list'],
      readOnlyOnly: true,
    })
    await expect(read.guard.canActivate(createContext({ userId: 'u1' }))).resolves.toBe(true)
    expect(read.provider.getPermissions).toHaveBeenCalledTimes(1)

    // 白名单内但权限串未授予 → 拒绝（不能只看后缀）
    const notGranted = createGuard('system:user:list', 'and', {
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      roleNames: [Role.VISITOR],
      currentRoleName: Role.VISITOR,
      permissions: [],
      readOnlyOnly: true,
    })
    await expect(
      notGranted.guard.canActivate(createContext({ userId: 'u1' })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessPermission)

    // 白名单外（写权限）→ 直接拒绝，不读权限串
    const write = createGuard('system:user:create', 'and', {
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      roleNames: [Role.VISITOR],
      currentRoleName: Role.VISITOR,
      readOnlyOnly: true,
    })
    await expect(write.guard.canActivate(createContext({ userId: 'u1' }))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
    expect(write.provider.getPermissions).not.toHaveBeenCalled()
  })
})
