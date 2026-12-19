import type { ExecutionContext } from '@nestjs/common'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { Realm, Role, SystemPermissions } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { SysUserMfaTotpStatusGuard } from '../totp-status.guard'

/**
 * `PUT /system/user/mfa/totp/status` 的域内分权：
 * - app realm 自助放行（不要求管理面权限点；服务层仍校验因子证明）；
 * - admin realm 完全复用 permission guard（缺权限 40105 / visitor 40105 / root 短路）；
 * - 缺 realm 的旧 token 按 admin fail-closed。
 */

const PERMISSION = SystemPermissions.USER.MFA_TOTP.UPDATE_STATUS

interface IProviderMock {
  roles: {
    roleIds: string[]
    roleNames: string[]
    roleMode: string
    effectiveRoleMode: string
    currentRole: string | null
    currentRoleName: string
    mfaSetup: boolean
    realm: string
  }
  permissions: string[]
  getRoles: ReturnType<typeof vi.fn>
  getPermissions: ReturnType<typeof vi.fn>
  getDataScope: ReturnType<typeof vi.fn>
}

function createContext(user: Record<string, unknown> | null): ExecutionContext {
  const request = { user, signedCookies: {} }
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => function totpStatusGuardSpecHandler() {},
    getClass: () => class TotpStatusGuardSpecController {},
  } as unknown as ExecutionContext
}

function createGuard(options: {
  roleNames?: string[]
  roleMode?: string
  currentRoleName?: string
  permissions?: string[]
}) {
  const reflector = {
    getAllAndOverride: (key: PropertyKey) =>
      key === WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION ? PERMISSION : undefined,
  }
  const roleMode = options.roleMode ?? WalnutAdminConstRoleMode.SWITCH
  const roleNames = options.roleNames ?? [Role.ADMIN]
  const currentRoleName = options.currentRoleName ?? roleNames[0] ?? Role.ADMIN
  const provider: IProviderMock = {
    roles: {
      roleIds: ['r1'],
      roleNames,
      roleMode,
      effectiveRoleMode: roleMode,
      currentRole: null,
      currentRoleName,
      mfaSetup: true,
      realm: Realm.ADMIN,
    },
    permissions: options.permissions ?? [],
    getRoles: vi.fn(async () => provider.roles),
    getPermissions: vi.fn(async () => provider.permissions),
    getDataScope: vi.fn(),
  }
  const guard = new SysUserMfaTotpStatusGuard(reflector as never, provider as never)
  return { guard, provider }
}

describe('tOTP status guard：app realm 自助 / admin realm 权限点', () => {
  it('app realm 无需管理面权限点即放行，且不查授权 provider', async () => {
    const { guard, provider } = createGuard({ permissions: [] })

    await expect(
      guard.canActivate(
        createContext({ userId: 'app-user-1', realm: Realm.APP, roleMode: 'switchable' }),
      ),
    ).resolves.toBe(true)
    expect(provider.getRoles).not.toHaveBeenCalled()
    expect(provider.getPermissions).not.toHaveBeenCalled()
  })

  it('admin realm 无 updateStatus 权限 → 40105', async () => {
    const { guard, provider } = createGuard({ permissions: ['system:user:list'] })

    await expect(
      guard.canActivate(createContext({ userId: 'admin-1', realm: Realm.ADMIN })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessPermission)
    expect(provider.getPermissions).toHaveBeenCalledTimes(1)
  })

  it('admin realm 有 updateStatus 权限 → 放行', async () => {
    const { guard } = createGuard({ permissions: [PERMISSION] })

    await expect(
      guard.canActivate(createContext({ userId: 'admin-2', realm: Realm.ADMIN })),
    ).resolves.toBe(true)
  })

  it('admin realm root 无显式权限也短路放行', async () => {
    const { guard } = createGuard({
      roleMode: WalnutAdminConstRoleMode.COMBINE,
      roleNames: [Role.ADMIN, Role.ROOT],
      currentRoleName: Role.ADMIN,
      permissions: [],
    })

    await expect(
      guard.canActivate(createContext({ userId: 'root-1', realm: Realm.ADMIN })),
    ).resolves.toBe(true)
  })

  it('admin realm visitor 即使被授予权限也因写操作只读白名单 → 40105', async () => {
    const { guard } = createGuard({
      roleNames: [Role.VISITOR],
      currentRoleName: Role.VISITOR,
      permissions: [PERMISSION],
    })

    await expect(
      guard.canActivate(createContext({ userId: 'visitor-1', realm: Realm.ADMIN })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessPermission)
  })

  it('缺 realm 的旧 token 按 admin fail-closed（无权限 → 40105）', async () => {
    const { guard } = createGuard({ permissions: [] })

    await expect(guard.canActivate(createContext({ userId: 'legacy-1' }))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })
})
