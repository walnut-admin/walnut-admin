import type { ExecutionContext } from '@nestjs/common'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { Role } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { WalnutAdminGuardPermission } from '../permission.guard'

/**
 * P0-5：permission guard 的 root 短路从「roleNames[0] === root」改成「includes(root)」。
 *
 * 旧判据依赖 `findByIds`/junction 的返回顺序（AUTHZ-05）—— root 不在首位时会漏短路，
 * 而顺序本身没有产品语义。本用例把两种位置都钉住；visitor 白名单分支保持不变。
 */

function createContext(user: Record<string, unknown>): ExecutionContext {
  const request = { user, signedCookies: {} }
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => function permissionGuardSpecHandler() {},
    getClass: () => class PermissionGuardSpecController {},
  } as unknown as ExecutionContext
}

function createGuard(permission: string | string[]) {
  const reflector = {
    getAllAndOverride: (key: string) => {
      if (key === WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION) return permission
      if (key === WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION_MODE) return 'and'
      return undefined
    },
  }
  const cache = {
    getPermissionsFromCache: async () => [],
  }
  return new WalnutAdminGuardPermission(reflector as never, cache as never)
}

describe('permission guard：P0-5 root live 判定', () => {
  it('cOMBINE + root 不在首位 → 仍短路放行（includes，而不是 roleNames[0]）', async () => {
    const guard = createGuard('system:user:create')

    await expect(
      guard.canActivate(
        createContext({
          userId: 'u1',
          roleMode: WalnutAdminConstRoleMode.COMBINE,
          currentRoleName: Role.ADMIN,
          roleNames: [Role.ADMIN, Role.ROOT],
        }),
      ),
    ).resolves.toBe(true)
  })

  it('cOMBINE 无 root 且缓存为空 → 40105（不放宽普通用户判据）', async () => {
    const guard = createGuard('system:user:create')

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

  it('sWITCH + 当前角色非 root、junction 有 root → 不短路，走缓存判定', async () => {
    const guard = createGuard('system:user:create')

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
