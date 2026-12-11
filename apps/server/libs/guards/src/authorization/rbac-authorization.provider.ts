import type { IWalnutAdminDataScopeDescriptor } from '@walnut-server/db'
import type {
  IWalnutAdminAuthorizationProvider,
  IWalnutAdminAuthorizationRoleSnapshot,
} from './authorization.port'
import { Injectable, Logger } from '@nestjs/common'
import {
  AppTechCacheAppSettingsService,
  AppTechCacheAuthzService,
  AppTechCachePermissionsService,
} from '@walnut-server/cache'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { SysUserRepositoryService } from '@walnut-server/identity'
import { SharedScopeResolverService } from '@walnut-server/scope-resolver'
import {
  DataScopeService,
  SysMenuRepositoryService,
  SysRoleRepoService,
} from '@walnut-server/system'
import { Role, RoleType } from '@walnut/contract'

/**
 * 默认 RBAC 实现（P2-1，2026-12-11）。
 *
 * **不新增真源**（D4 默认）：
 * - 角色面只读 `sys_user_role` / `sys_role` 实时 membership；
 * - 权限面只读 `sys_role_menu` → `sys_menu.permission`；
 * - 缓存只是派生：用户级快照 `AUTH:USER:AUTHZ:<userId>:<av>`（与 JWT strategy 共读，
 *   角色面由登录/刷新写、权限面由本 provider 首次派生后回写）+ 角色/realm 维度缓存。
 *
 * `effectiveRoleMode`：`app.functional.role` 的 GLOBAL/LOCAL 解析结果，与
 * `SysRoleSharedService.getCoreMenus` 同口径（COMBINE = 全部绑定角色，SWITCH = 当前角色）。
 */
@Injectable()
export class RbacAuthorizationProvider implements IWalnutAdminAuthorizationProvider {
  private readonly logger = new Logger(RbacAuthorizationProvider.name)

  constructor(
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    private readonly cachePermissionsService: AppTechCachePermissionsService,
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
    private readonly scopeResolverService: SharedScopeResolverService,
    private readonly userRepoService: SysUserRepositoryService,
    private readonly roleRepoService: SysRoleRepoService,
    private readonly menuRepoService: SysMenuRepositoryService,
    private readonly dataScopeService: DataScopeService,
  ) {}

  async getRoles(
    userId: string,
    realm?: string,
    _clientType?: string,
  ): Promise<IWalnutAdminAuthorizationRoleSnapshot> {
    const requestedRealm = realm ?? 'admin'
    const version = await this.cacheAuthzService.getVersion(userId)
    const snapshot = await this.cacheAuthzService.getLiveSnapshot(userId, version)

    if (snapshot !== null && (snapshot.realm ?? 'admin') === requestedRealm) {
      // 登录/刷新写入的快照只有用户行 roleMode，没有 `app.functional.role` 解析后的
      // effectiveRoleMode —— 权限计算必须按 effective 值（GLOBAL=COMBINE 时 row=SWITCH
      // 也要合并全部角色），因此首次用到时补算（一次性，随后由权限回写固化）。
      const effectiveRoleMode =
        snapshot.effectiveRoleMode ??
        (await this.resolveEffectiveRoleMode(userId, snapshot.roleMode))

      return {
        roleIds: snapshot.roleIds,
        roleNames: snapshot.roleNames as RoleType[],
        roleMode: snapshot.roleMode,
        effectiveRoleMode,
        currentRole: snapshot.currentRole,
        currentRoleName: snapshot.currentRoleName,
        mfaSetup: snapshot.mfaSetup,
        realm: snapshot.realm ?? requestedRealm,
      }
    }

    const computed = await this.computeRoles(userId, requestedRealm)

    // 并发窗口：compute 期间若发生 bump，旧成员关系不能写到新版本键上；
    // 用户不存在 / realm 不匹配的快照不写（避免把「暂时查不到」固化成空权限）。
    const versionAfter = await this.cacheAuthzService.getVersion(userId)
    if (versionAfter !== version || computed.cacheable === false) {
      return computed
    }

    try {
      await this.cacheAuthzService.setLiveSnapshot(userId, {
        av: version,
        roleIds: computed.roleIds,
        roleNames: computed.roleNames,
        roleMode: computed.roleMode,
        effectiveRoleMode: computed.effectiveRoleMode,
        currentRole: computed.currentRole,
        currentRoleName: computed.currentRoleName,
        mfaSetup: computed.mfaSetup,
        realm: computed.realm,
      })
    } catch (error) {
      this.logger.warn(`Failed to cache authz snapshot for ${userId}`, error)
    }

    return computed
  }

  async getPermissions(userId: string, realm?: string, clientType?: string): Promise<string[]> {
    const requestedRealm = realm ?? 'admin'
    const version = await this.cacheAuthzService.getVersion(userId)
    const snapshot = await this.cacheAuthzService.getLiveSnapshot(userId, version)

    if (
      snapshot !== null &&
      (snapshot.realm ?? 'admin') === requestedRealm &&
      Array.isArray(snapshot.permissions)
    ) {
      return snapshot.permissions
    }

    // 快照存在但没有权限面（登录/刷新只写角色面）→ 统一走 getRoles 拿角色快照
    // （它会补算 effectiveRoleMode 并处理 realm 不匹配）。
    const roleSnapshot = await this.getRoles(userId, realm, clientType)

    const permissions = await this.computePermissions(roleSnapshot)

    // 回写用户级快照的权限面（同一把键；角色面字段保持原值）。
    // 只在版本未变、且已有快照属于**同一 realm** 时回写：跨 realm 请求不能把
    // 另一个账号域的快照覆盖成空权限。
    const versionAfter = await this.cacheAuthzService.getVersion(userId)
    if (versionAfter === version) {
      try {
        const latest = await this.cacheAuthzService.getLiveSnapshot(userId, version)
        const latestRealm = latest === null ? null : (latest.realm ?? 'admin')
        if (latest !== null && latestRealm !== requestedRealm) {
          return permissions
        }
        await this.cacheAuthzService.setLiveSnapshot(userId, {
          av: version,
          roleIds: latest?.roleIds ?? roleSnapshot.roleIds,
          roleNames: latest?.roleNames ?? roleSnapshot.roleNames,
          roleMode: latest?.roleMode ?? roleSnapshot.roleMode,
          effectiveRoleMode:
            latest?.effectiveRoleMode ?? roleSnapshot.effectiveRoleMode ?? roleSnapshot.roleMode,
          currentRole: latest?.currentRole ?? roleSnapshot.currentRole,
          currentRoleName: latest?.currentRoleName ?? roleSnapshot.currentRoleName,
          mfaSetup: latest?.mfaSetup ?? roleSnapshot.mfaSetup,
          realm: latest?.realm ?? roleSnapshot.realm,
          permissions,
        })
      } catch (error) {
        this.logger.warn(`Failed to cache permissions for ${userId}`, error)
      }
    }

    return permissions
  }

  async getDataScope(
    userId: string,
    _realm?: string,
    _clientType?: string,
  ): Promise<IWalnutAdminDataScopeDescriptor> {
    return this.dataScopeService.resolveForUser(userId)
  }

  /** 从用户行 + `app.functional.role` 解析 effective roleMode（快照缺字段时补算） */
  private async resolveEffectiveRoleMode(userId: string, fallback: string): Promise<string> {
    try {
      const user = await this.userRepoService.findUserByUserId(userId)
      if (user === null || user === undefined) {
        return fallback
      }
      const functionalRole = await this.cacheAppSettingsService.getFunctionalRole()
      return this.scopeResolverService.resolve(functionalRole, user)
    } catch (error) {
      // 设置读取失败不改变授权语义：回落用户行值（与服务启动期零配置默认一致）
      this.logger.warn(`Failed to resolve effective role mode for ${userId}`, error)
      return fallback
    }
  }

  /**
   * 实时 membership 计算（与 `SysRoleSharedService.getCoreMenus` 同口径）：
   * - COMBINE（effective）：全部绑定且启用、同 realm 的角色；
   * - SWITCH（effective）：当前角色仍在绑定集内则只用它，否则回退绑定首角色；
   * - 无启用角色 → 空快照（guard 会拒绝，root/visitor 都不会被复活）。
   */
  private async computeRoles(
    userId: string,
    requestedRealm: string,
  ): Promise<IWalnutAdminAuthorizationRoleSnapshot & { cacheable?: boolean }> {
    const empty: IWalnutAdminAuthorizationRoleSnapshot & { cacheable?: boolean } = {
      roleIds: [],
      roleNames: [],
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRole: null,
      currentRoleName: '',
      mfaSetup: false,
      realm: requestedRealm,
      cacheable: false,
    }

    const user = await this.userRepoService.findUserByUserId(userId)
    if (user === null || user === undefined || user.status === false) {
      return empty
    }

    const realm = user.realm ?? requestedRealm
    if (realm !== requestedRealm) {
      // 请求域与用户域不一致：按空快照 fail-closed（跨 realm 混用由 JWT 层先拒），
      // 且**不写缓存** —— 不能用一个错误域的请求覆盖合法域的快照。
      return { ...empty, realm: requestedRealm }
    }

    const boundRoleIds = await this.roleRepoService.findRoleIdsByUserId(userId)
    const roles =
      boundRoleIds.length === 0 ? [] : await this.roleRepoService.findByIds(boundRoleIds)

    const enabledRoles = roles.filter((role) => role.status && (role.realm ?? 'admin') === realm)

    if (enabledRoles.length === 0) {
      return { ...empty, roleMode: user.roleMode, realm, mfaSetup: user.mfaSetup, cacheable: true }
    }

    const functionalRole = await this.cacheAppSettingsService.getFunctionalRole()
    const effectiveRoleMode = this.scopeResolverService.resolve(functionalRole, user)

    const enabledById = new Map(enabledRoles.map((role) => [role.id, role]))
    const orderedEnabledIds = boundRoleIds.filter((roleId) => enabledById.has(roleId))

    let effectiveRoleIds: string[]
    if (effectiveRoleMode === WalnutAdminConstRoleMode.COMBINE) {
      effectiveRoleIds = orderedEnabledIds
    } else if (user.currentRole !== null && enabledById.has(user.currentRole)) {
      effectiveRoleIds = [user.currentRole]
    } else {
      effectiveRoleIds = orderedEnabledIds.slice(0, 1)
    }

    const effectiveRoles = effectiveRoleIds
      .map((roleId) => enabledById.get(roleId))
      .filter((role): role is NonNullable<typeof role> => role !== undefined)

    // SWITCH 的 currentRoleName 用「有效当前角色」（失效/停用时回退绑定首角色）；
    // COMBINE 下 guard 的 root 短路看 roleNames 集合，不依赖它。
    const currentRoleName = effectiveRoles[0]?.roleName ?? ''

    return {
      roleIds: effectiveRoleIds,
      roleNames: effectiveRoles.map((role) => role.roleName) as RoleType[],
      roleMode: user.roleMode,
      effectiveRoleMode,
      currentRole: user.currentRole ?? null,
      currentRoleName,
      mfaSetup: user.mfaSetup === true,
      realm,
    }
  }

  private async computePermissions(
    snapshot: IWalnutAdminAuthorizationRoleSnapshot,
  ): Promise<string[]> {
    if (snapshot.roleIds.length === 0) {
      return []
    }

    // root：本 realm 全量菜单权限串（与 menu.shared 的 root 短路同口径）
    if (snapshot.roleNames.includes(Role.ROOT)) {
      return this.getRealmPermissions(snapshot.realm)
    }

    const permissions = new Set<string>()
    for (const roleId of snapshot.roleIds) {
      const rolePermissions = await this.getRolePermissions(roleId)
      for (const permission of rolePermissions) {
        permissions.add(permission)
      }
    }

    return [...permissions]
  }

  private async getRolePermissions(roleId: string): Promise<string[]> {
    const cached = await this.cachePermissionsService.getRolePermissions(roleId)
    if (cached !== null && cached !== undefined) {
      return cached
    }

    const [role] = await this.roleRepoService.findRolesWithPopulatedMenus([roleId])
    const permissions = (role?.menusList ?? [])
      .map((menu) => menu.meta?.permission)
      .filter(
        (permission): permission is string => typeof permission === 'string' && permission !== '',
      )

    try {
      await this.cachePermissionsService.setRolePermissions(roleId, permissions)
    } catch (error) {
      this.logger.warn(`Failed to cache role permissions for ${roleId}`, error)
    }

    return permissions
  }

  private async getRealmPermissions(realm: string): Promise<string[]> {
    const cached = await this.cachePermissionsService.getRealmPermissions(realm)
    if (cached !== null && cached !== undefined) {
      return cached
    }

    const menus = await this.menuRepoService.findAllMenusByRealm(realm)
    const permissions = menus
      .filter(
        (menu) => menu.status && typeof menu.permission === 'string' && menu.permission !== '',
      )
      .map((menu) => menu.permission as string)

    try {
      await this.cachePermissionsService.setRealmPermissions(realm, permissions)
    } catch (error) {
      this.logger.warn(`Failed to cache realm permissions for ${realm}`, error)
    }

    return permissions
  }
}
