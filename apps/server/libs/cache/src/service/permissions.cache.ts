import type { IWalnutAdminRealm } from '@walnut/contract'
import type { IWalnutAdminTokenTtl } from '../token-ttl.port'
import { Inject, Injectable, Logger } from '@nestjs/common'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { AppTechCacheService } from '../cache.service'
import { WALNUT_ADMIN_TOKEN_TTL } from '../token-ttl.port'
import { AppTechCacheAuthzService } from './authz.cache'

/**
 * 权限派生缓存。
 * **最终只有一份用户级快照**：`AUTH:USER:AUTHZ:<userId>:<av>`（见 `authz.cache.ts`），由 JWT strategy 与 `AuthorizationProvider` 共读。本服务只负责两份**派生**缓存：
 * `AUTH:ROLE:PERMISSIONS:<roleId>`：角色 → 菜单权限串，跨用户共享；`AUTH:REALM:PERMISSIONS:<realm>`：realm 全量菜单权限串（root 短路）。
 * 失效：
 * 角色授权/停用/改名 → 删角色维度（+ 该 realm 全量维度）+ 成员 `bumpVersion`（用户快照键带 av，旧键不可达）；
 * 菜单内容变更 → 全清（角色 / realm / 用户快照），因为所有派生都从菜单内容出发；
 * 用户角色整组替换 / 切角色 → `bumpVersion` 让旧快照不可达，本服务的 `delPermissionsForUser` 只做 pattern 卫生清理。
 * 旧的 `AUTH:PERMISSIONS:<userId>:<deviceId>` 设备维度权限缓存已随 Guard 改读端口**删除写路径**（HEAD 时它是 PermissionGuard 的读缓存；此后无读方，不再保留第四份拷贝）。
 */
@Injectable()
export class AppTechCachePermissionsService {
  private readonly logger = new Logger(AppTechCachePermissionsService.name)

  constructor(
    private readonly cacheService: AppTechCacheService,
    @Inject(WALNUT_ADMIN_TOKEN_TTL) private readonly tokenService: IWalnutAdminTokenTtl,
    // 全量清理同时 bump 快照世代（堵住清理与并发回写的竞态）；同 lib 内注入，无环。
    private readonly cacheAuthzService: AppTechCacheAuthzService,
  ) {}

  private getRolePermissionsKey(roleId: string) {
    return `${WalnutAdminConstAppCacheKeys.AUTH_ROLE_PERMISSIONS}:${roleId}`
  }

  private getRealmPermissionsKey(realm: IWalnutAdminRealm) {
    return `${WalnutAdminConstAppCacheKeys.AUTH_REALM_PERMISSIONS}:${realm}`
  }

  /**
   * @description 失效某用户的用户级授权快照。
   *
   * 快照键带 `av`，版本 bump 后旧键天然不可达；这里按 pattern 清掉历史键，属于
   * 卫生回收（不做全量 SCAN，也不影响正确性）。
   */
  async delPermissionsForUser(userId: string) {
    const deleted = await this.cacheService.delByPattern(
      `${WalnutAdminConstAppCacheKeys.AUTH_USER_AUTHZ}:${userId}:*`,
    )
    this.logger.debug(`del authz snapshots for user ${userId}, keys=${deleted.length}`)
  }

  /**
   * 菜单内容变更不会 bump 用户版本，而用户快照的 `permissions` 由菜单派生 —— 必须连
   * 用户快照一起清。先 bump 全局世代再全清：并发计算读到旧菜单回写的快照带旧世代，
   * 读侧比对后 miss；bump 失败重试并记录，但不阻断清理。
   */
  async delAllPermissions() {
    try {
      await this.cacheAuthzService.bumpGeneration()
    } catch (error) {
      this.logger.error(
        'Authz generation bump failed; stale snapshot write-back may survive this full clear',
        error instanceof Error ? error.message : error,
      )
    }

    const roleDeleted = await this.cacheService.delByPattern(
      `${WalnutAdminConstAppCacheKeys.AUTH_ROLE_PERMISSIONS}:*`,
    )
    const realmDeleted = await this.cacheService.delByPattern(
      `${WalnutAdminConstAppCacheKeys.AUTH_REALM_PERMISSIONS}:*`,
    )
    const userDeleted = await this.cacheService.delByPattern(
      `${WalnutAdminConstAppCacheKeys.AUTH_USER_AUTHZ}:*`,
    )
    this.logger.debug(
      `del all permission caches, roleKeys=${roleDeleted.length}, realmKeys=${realmDeleted.length}, userSnapshotKeys=${userDeleted.length}`,
    )
  }

  // ── 角色维度（跨用户共享）───────────────────────────────────────────────

  /** 某角色的权限串（角色授权/菜单变更前的跨用户共享缓存） */
  async getRolePermissions(roleId: string) {
    return this.cacheService.get<string[]>(this.getRolePermissionsKey(roleId))
  }

  async setRolePermissions(roleId: string, permissions: string[]) {
    await this.cacheService.set(this.getRolePermissionsKey(roleId), permissions, {
      ttl: this.tokenService.getAccessTokenExpireSeconds(),
      t: WalnutAdminConstAppCacheType.AUTH,
    })
  }

  /** 角色变更只清**角色维度**：同角色成员共享一份权限串，不再按用户全量清 */
  async delRolePermissions(roleId: string) {
    await this.cacheService.del(this.getRolePermissionsKey(roleId))
  }

  // ── realm 全量维度（root 的全菜单权限串）────────────────────────────────

  async getRealmPermissions(realm: IWalnutAdminRealm) {
    return this.cacheService.get<string[]>(this.getRealmPermissionsKey(realm))
  }

  async setRealmPermissions(realm: IWalnutAdminRealm, permissions: string[]) {
    await this.cacheService.set(this.getRealmPermissionsKey(realm), permissions, {
      ttl: this.tokenService.getAccessTokenExpireSeconds(),
      t: WalnutAdminConstAppCacheType.AUTH,
    })
  }

  async delRealmPermissions(realm: IWalnutAdminRealm) {
    await this.cacheService.del(this.getRealmPermissionsKey(realm))
  }
}
