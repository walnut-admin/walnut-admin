import type { IWalnutAdminAuthzLiveSnapshot } from '@walnut-server/cache'
import type { IWalnutAdminDataScopeDescriptor } from '@walnut-server/db'
import type { IWalnutAdminClientType, IWalnutAdminRealm, RoleModeType } from '@walnut/contract'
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
import { isWalnutAdminVisitorReadOnlyPermission } from '@walnut-server/const/app/permission'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { SysUserRepositoryService } from '@walnut-server/identity'
import { SharedScopeResolverService } from '@walnut-server/scope-resolver'
import {
  DataScopeService,
  SysMenuRepositoryService,
  SysRoleRepoService,
  WALNUT_DATA_SCOPE_DENY,
} from '@walnut-server/system'
import { AppPermissions, getRealmByClientType, Role } from '@walnut/contract'

/**
 * 默认 RBAC 实现。
 * **不新增真源**（默认）：
 * - 角色面只读 `sys_user_role` / `sys_role` 实时 membership；
 * - 权限面只读 `sys_role_menu` → `sys_menu.permission`；
 * - 缓存只是派生：用户级快照 `AUTH:USER:AUTHZ:<userId>:<av>`（与 JWT strategy 共读，
 * 角色面由登录/刷新写、权限面由本 provider 首次派生后回写）+ 角色/realm 维度缓存。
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
    realm?: IWalnutAdminRealm,
    _clientType?: IWalnutAdminClientType,
  ): Promise<IWalnutAdminAuthorizationRoleSnapshot> {
    const requestedRealm = realm ?? 'admin'
    const generation = await this.cacheAuthzService.getGeneration()
    const version = await this.cacheAuthzService.getVersion(userId)
    const snapshot = await this.cacheAuthzService.getLiveSnapshot(userId, version)

    if (snapshot !== null && (snapshot.realm ?? 'admin') === requestedRealm) {
      // 登录/刷新快照只有用户行 roleMode，没有 `app.functional.role` 解析后的
      // effectiveRoleMode —— 首次用到时补算并**立即回写快照**：MFA 与 permission
      // guard 每请求各调一次 getRoles，不回写会各查一次 `sys_user`。
      const effectiveRoleMode =
        snapshot.effectiveRoleMode ??
        (await this.resolveEffectiveRoleMode(userId, snapshot.roleMode))

      if (snapshot.effectiveRoleMode === undefined) {
        await this.persistEffectiveRoleMode(userId, version, requestedRealm, effectiveRoleMode)
      }

      // 快照里的 roleIds / roleNames 是**登录时的全量 junction**。SWITCH 语义下只有当前角色生效 —— 直接用全量集合会让「root + 低权角色」的用户在
      // currentRole 切到低权角色后仍凭 root 拿到全量权限 / 通过 @HasRole(root)。
      // 这里按 effectiveRoleMode 收窄成有效集合（与 computeRoles 同逻辑）。
      const effective = this.effectiveRolesFromSnapshot(snapshot, effectiveRoleMode)

      return {
        ...effective,
        roleMode: snapshot.roleMode,
        effectiveRoleMode,
        mfaSetup: snapshot.mfaSetup,
        realm: snapshot.realm ?? requestedRealm,
      }
    }

    const computed = await this.computeRoles(userId, requestedRealm)

    // 并发窗口：compute 期间若发生版本 bump 或菜单/权限内容变更（世代 bump），
    // 旧 membership / 旧派生权限不能写到新版本/新世代的键上。
    const versionAfter = await this.cacheAuthzService.getVersion(userId)
    const generationAfter = await this.cacheAuthzService.getGeneration()
    const generationChanged =
      generation !== null && generationAfter !== null && generationAfter !== generation

    if (versionAfter !== version || generationChanged || computed.cacheable === false) {
      return computed
    }

    try {
      await this.cacheAuthzService.setLiveSnapshot(userId, {
        av: version,
        generation: generation ?? undefined,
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

  /**
   * 把快照的全量角色集合按 effectiveRoleMode 收窄成「实际生效」集合。- COMBINE：全部绑定角色都生效（原样返回）；
   * - SWITCH：只保留 currentRole；当前角色不在绑定集（已停用 / 被移除）时回退
   * 绑定集首角色（与 `computeRoles` / `SysRoleSharedService.getCoreMenus` 同口径）；
   * - 空集合：保持空（fail-closed，不把「没有角色」解释成 visitor/root）。
   */
  private effectiveRolesFromSnapshot(
    snapshot: IWalnutAdminAuthzLiveSnapshot,
    effectiveRoleMode: RoleModeType,
  ): Pick<
    IWalnutAdminAuthorizationRoleSnapshot,
    'roleIds' | 'roleNames' | 'currentRole' | 'currentRoleName'
  > {
    if (effectiveRoleMode === WalnutAdminConstRoleMode.COMBINE) {
      return {
        roleIds: snapshot.roleIds,
        roleNames: snapshot.roleNames,
        currentRole: snapshot.currentRole,
        currentRoleName: snapshot.currentRoleName,
      }
    }

    // SWITCH：currentRole 仍在绑定集 → 只保留它
    const index =
      snapshot.currentRole !== null ? snapshot.roleIds.indexOf(snapshot.currentRole) : -1
    if (index >= 0) {
      return {
        roleIds: [snapshot.roleIds[index]!],
        roleNames: [snapshot.roleNames[index] ?? snapshot.currentRoleName],
        currentRole: snapshot.currentRole,
        currentRoleName: snapshot.roleNames[index] ?? snapshot.currentRoleName,
      }
    }

    // 当前角色已失效 → 回退绑定集首角色（快照按 junction 顺序写入，roleIds/roleNames 对齐）
    const firstRoleId = snapshot.roleIds[0]
    if (firstRoleId === undefined) {
      return {
        roleIds: [],
        roleNames: [],
        currentRole: null,
        currentRoleName: snapshot.currentRoleName,
      }
    }

    return {
      roleIds: [firstRoleId],
      roleNames: [snapshot.roleNames[0] ?? snapshot.currentRoleName],
      currentRole: firstRoleId,
      currentRoleName: snapshot.roleNames[0] ?? snapshot.currentRoleName,
    }
  }

  /**
   * 把补算出的 `effectiveRoleMode` 合并回快照（只改这个字段，保留角色面与
   * permissions）。版本 bump 或快照已被设置变更清掉时不写（不复活旧世代）；
   * 失败只 warn —— 回写是性能优化，读路径仍会补算。
   */
  private async persistEffectiveRoleMode(
    userId: string,
    version: number,
    realm: IWalnutAdminRealm,
    effectiveRoleMode: RoleModeType,
  ): Promise<void> {
    try {
      const versionAfter = await this.cacheAuthzService.getVersion(userId)
      if (versionAfter !== version) {
        return
      }

      const latest = await this.cacheAuthzService.getLiveSnapshot(userId, version)
      if (latest === null || (latest.realm ?? 'admin') !== realm) {
        return
      }

      await this.cacheAuthzService.setLiveSnapshot(userId, { ...latest, effectiveRoleMode })
    } catch (error) {
      this.logger.warn(`Failed to cache effective role mode for ${userId}`, error)
    }
  }

  /**
   * 快照里已固化的 `permissions` 是否仍然可信（缓存面）。
   * 修复前的快照可能把「全量 junction（含 root）」派生出的权限串写进同一把键。
   * SWITCH 下只要原始快照不止一个角色，就不能复用这份权限串 —— 必须按有效角色
   * 集合重算（角色维度缓存仍在，重算成本只有一次 Redis 读）。
   */
  private canReuseCachedPermissions(
    snapshot: IWalnutAdminAuthzLiveSnapshot,
    effectiveRoleSnapshot: IWalnutAdminAuthorizationRoleSnapshot,
  ): boolean {
    if (!Array.isArray(snapshot.permissions)) {
      return false
    }

    if (effectiveRoleSnapshot.effectiveRoleMode === WalnutAdminConstRoleMode.COMBINE) {
      return true
    }

    // SWITCH：原始快照必须已经是「单角色」（新写回形态）且与有效角色一致
    if (snapshot.roleIds.length === 0) {
      return effectiveRoleSnapshot.roleIds.length === 0
    }

    return (
      snapshot.roleIds.length === 1 &&
      effectiveRoleSnapshot.roleIds.length === 1 &&
      snapshot.roleIds[0] === effectiveRoleSnapshot.roleIds[0]
    )
  }

  async getPermissions(
    userId: string,
    realm?: IWalnutAdminRealm,
    clientType?: IWalnutAdminClientType,
  ): Promise<string[]> {
    const requestedRealm = realm ?? 'admin'
    const generation = await this.cacheAuthzService.getGeneration()
    const version = await this.cacheAuthzService.getVersion(userId)
    const snapshot = await this.cacheAuthzService.getLiveSnapshot(userId, version)

    // 角色面统一经 getRoles：它会补算 effectiveRoleMode 并按 SWITCH 收窄集合
    const roleSnapshot = await this.getRoles(userId, realm, clientType)

    if (
      snapshot !== null &&
      (snapshot.realm ?? 'admin') === requestedRealm &&
      // visitor 的权限面依赖「可见菜单 + 只读后缀」派生，旧版本
      // 快照可能缓存了空串/全量写串 —— 含 visitor 时一律重算，不跨版本复用。
      !roleSnapshot.roleNames.includes(Role.VISITOR) &&
      this.canReuseCachedPermissions(snapshot, roleSnapshot)
    ) {
      return snapshot.permissions!
    }

    const permissions = await this.computePermissions(roleSnapshot)

    // 回写用户级快照的权限面（同一把键）。角色面**写有效集合**，不再回写全量
    // junction；只在版本与全局世代都未变、且已有快照属于同一 realm 时回写。
    const versionAfter = await this.cacheAuthzService.getVersion(userId)
    const generationAfter = await this.cacheAuthzService.getGeneration()
    const generationChanged =
      generation !== null && generationAfter !== null && generationAfter !== generation

    if (versionAfter === version && !generationChanged) {
      try {
        const latest = await this.cacheAuthzService.getLiveSnapshot(userId, version)
        const latestRealm = latest === null ? null : (latest.realm ?? 'admin')
        if (latest !== null && latestRealm !== requestedRealm) {
          return permissions
        }
        await this.cacheAuthzService.setLiveSnapshot(userId, {
          av: version,
          generation: latest?.generation ?? generation ?? undefined,
          roleIds: roleSnapshot.roleIds,
          roleNames: roleSnapshot.roleNames,
          roleMode: latest?.roleMode ?? roleSnapshot.roleMode,
          effectiveRoleMode: roleSnapshot.effectiveRoleMode,
          currentRole: roleSnapshot.currentRole,
          currentRoleName: roleSnapshot.currentRoleName,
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

  /**
   * 数据权限描述符（R2-B3：realm / clientType 一致性门）。用户缺失/停用、realm 与用户行
   * 不一致、或 clientType 推导的 realm 不一致 → CUSTOM 空集（warn，不泄露跨域部门面）；
   * 否则走 DataScopeService.resolveForUser（实时 membership + 缓存）。
   */
  async getDataScope(
    userId: string,
    realm?: IWalnutAdminRealm,
    clientType?: IWalnutAdminClientType,
  ): Promise<IWalnutAdminDataScopeDescriptor> {
    const user = await this.userRepoService.findUserByUserId(userId)

    if (user === null || user === undefined || user.status === false) {
      return { ...WALNUT_DATA_SCOPE_DENY, deptIds: [] }
    }

    const userRealm = user.realm ?? 'admin'

    if (realm !== undefined && realm !== userRealm) {
      this.logger.warn(
        `getDataScope realm mismatch for ${userId}: requested=${realm} actual=${userRealm}; returning deny`,
      )
      return { ...WALNUT_DATA_SCOPE_DENY, deptIds: [] }
    }

    if (clientType !== undefined && getRealmByClientType(clientType) !== userRealm) {
      this.logger.warn(
        `getDataScope clientType realm mismatch for ${userId}: clientType=${clientType} actual=${userRealm}; returning deny`,
      )
      return { ...WALNUT_DATA_SCOPE_DENY, deptIds: [] }
    }

    return this.dataScopeService.resolveForUser(userId)
  }

  /** 从用户行 + `app.functional.role` 解析 effective roleMode（快照缺字段时补算） */
  private async resolveEffectiveRoleMode(
    userId: string,
    fallback: RoleModeType,
  ): Promise<RoleModeType> {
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
    requestedRealm: IWalnutAdminRealm,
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
      roleNames: effectiveRoles.map((role) => role.roleName),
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

    // visitor 产品语义：visitor 贡献「只读权限」——从本 realm 的
    // **可见菜单**派生只读后缀 + ALI STS 白名单；写权限永远只能来自其他角色。
    if (snapshot.roleNames.includes(Role.VISITOR)) {
      const visibleMenus = await this.menuRepoService.findVisibleMenusByRealm(snapshot.realm)
      for (const menu of visibleMenus) {
        if (
          typeof menu.permission === 'string' &&
          menu.permission !== '' &&
          isWalnutAdminVisitorReadOnlyPermission(menu.permission)
        ) {
          permissions.add(menu.permission)
        }
      }
      permissions.add(AppPermissions.SHARED.ALI.STS)
    }

    for (const [index, roleId] of snapshot.roleIds.entries()) {
      const rolePermissions = await this.getRolePermissions(roleId, snapshot.realm)
      const roleName = snapshot.roleNames[index]
      // visitor 角色行即使被误配了写菜单，也只允许只读后缀（不回归）
      const allowedPermissions =
        roleName === Role.VISITOR
          ? rolePermissions.filter((permission) =>
              isWalnutAdminVisitorReadOnlyPermission(permission),
            )
          : rolePermissions

      for (const permission of allowedPermissions) {
        permissions.add(permission)
      }
    }

    return [...permissions]
  }

  private async getRolePermissions(roleId: string, realm: IWalnutAdminRealm): Promise<string[]> {
    const cached = await this.cachePermissionsService.getRolePermissions(roleId)
    if (cached !== null && cached !== undefined) {
      return cached
    }

    const [role] = await this.roleRepoService.findRolesWithPopulatedMenus([roleId])
    // 角色菜单可能跨 realm（历史脏数据 / 误配），权限串只取本账号域菜单
    const permissions = (role?.menusList ?? [])
      .filter((menu) => (menu.realm ?? 'admin') === realm)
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

  private async getRealmPermissions(realm: IWalnutAdminRealm): Promise<string[]> {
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
