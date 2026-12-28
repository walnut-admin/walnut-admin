import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'

import uniqBy from 'lodash/uniqBy.js'
import { EffectiveRoleLoaderService } from '../../data-scope/effective-role-loader.service'
import { SysRoleRepoService } from '../repo/role.repo.service'

/**
 * Role Shared Service
 *
 * Contains complex business logic involving other modules.
 * Used for operations that involve caching, cross-module coordination, etc.
 */
@Injectable()
export class SysRoleSharedService {
  constructor(
    private readonly roleRepoService: SysRoleRepoService,
    private readonly effectiveRoleLoader: EffectiveRoleLoaderService,
  ) {}

  /**
   * @description get roles with populated menus
   */
  async getRolesWithPopulatedMenus(roleIds: string[], em?: EntityManager) {
    return this.roleRepoService.findRolesWithPopulatedMenus(roleIds, em)
  }

  /**
   * @description get core menus for user (involves cache and scope resolver)
   * 根修：AT payload 里的 `roleIds` / `currentRole` 是**登录时快照**，管理端移除角色、恢复用户（junction 未恢复）后它仍指向旧角色。权限计算必须先查 `sys_user_role` 的实际绑定，把 payload 过滤到 membership 内：
   * COMBINE：取 payload.roleIds ∩ 实际绑定（保序）；SWITCH：currentRole 仍在绑定集才用它，否则回退绑定集首角色；绑定为空 → 空。
   * 这样旧 AT 重拉 `/auth/permissions` 不会复活被移除的角色，恢复用户的权限为空/受控。root/visitor 的 guard 短路读 payload，不受这里影响。
   */
  async getCoreMenus(user: IWalnutAdminAccessTokenPayload, em?: EntityManager) {
    const effectiveRoleMode = await this.effectiveRoleLoader.resolveEffectiveRoleModeForTarget(
      user as unknown as Record<string, unknown>,
    )

    // 实时 membership（junction 是唯一真源）
    const boundRoleIds = await this.effectiveRoleLoader.loadBoundRoleIds(user.userId, { em })
    const boundRoleIdSet = new Set(boundRoleIds)

    let payload: string[]
    if (effectiveRoleMode === WalnutAdminConstRoleMode.COMBINE) {
      payload = user.roleIds.filter((roleId) => boundRoleIdSet.has(roleId))
    } else if (user.currentRole !== null && boundRoleIdSet.has(user.currentRole)) {
      payload = [user.currentRole]
    } else {
      payload = boundRoleIds.slice(0, 1)
    }

    const roles = await this.getRolesWithPopulatedMenus(payload, em)

    const allMenus = roles.flatMap((i) => i.menusList)
    // B5：主键 _id → id（PG uuid；多角色菜单去重的键随迁移换形）
    const uniMenus = uniqBy(allMenus, 'id')

    return {
      // `sys_role.role_name` 全局唯一但允许自定义角色：内置角色用 `Role` 常量比较，其余是任意 string
      roleNames: roles.map((i) => i.roleName),
      // 授权语义只看显式角色属性，不按角色名短路（super / 只读 / MFA 义务）
      roles: roles.map((i) => ({
        roleId: i.id,
        roleName: i.roleName,
        isSuper: i.isSuper === true,
        isReadOnly: i.isReadOnly === true,
        requireMfa: i.requireMfa === true,
        isProtected: i.isProtected === true,
        menus: i.menusList,
      })),
      menus: uniMenus,
    }
  }
}
