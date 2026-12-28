import type { IWalnutAdminAuthzLiveSnapshot } from '@walnut-server/cache'
import type { IWalnutAdminDataScopeDescriptor } from '@walnut-server/db'
import type { IWalnutAdminClientType, RoleModeType } from '@walnut/contract'
import type {
  IWalnutAdminAuthorizationProvider,
  IWalnutAdminAuthorizationRoleSnapshot,
} from './authorization.port'
import { Injectable, Logger } from '@nestjs/common'
import { AppTechCacheAuthzService, AppTechCachePermissionsService } from '@walnut-server/cache'
import { isWalnutAdminVisitorReadOnlyPermission } from '@walnut-server/const/app/permission'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import {
  DataScopeService,
  EffectiveRoleLoaderService,
  selectWalnutAdminEffectiveRoleIds,
  SysMenuRepositoryService,
  SysRoleRepoService,
  WALNUT_DATA_SCOPE_DENY,
} from '@walnut-server/system'

/**
 * 默认 RBAC 实现（全局角色 / 菜单 / 权限模型）。
 * **不新增真源**（默认）：角色面只读 `sys_user_role` / `sys_role` 实时 membership；权限面只读
 * `sys_role_menu` → `sys_menu.permission`；缓存只是派生（用户级快照与 JWT strategy 共读、角色维度、
 * `AUTH:GLOBAL:PERMISSIONS`），角色面由登录/刷新写、权限面由本 provider 首次派生后回写。
 * `effectiveRoleMode` 与 `SysRoleSharedService.getCoreMenus` 同口径（COMBINE = 全部绑定角色，SWITCH = 当前角色）。
 * 授权语义只看显式角色属性，不按角色名短路：`hasSuper` → 全量全局菜单权限 / 数据范围 ALL；
 * `readOnlyOnly`（有效选择非空且全为 is_read_only）→ 只派生只读后缀；普通角色只取自身菜单权限；
 * 无角色 → 空权限（默认拒绝）；`requiresMfa` 取全部启用绑定角色（不看 SWITCH 收窄），防切换绕过。
 */
@Injectable()
export class RbacAuthorizationProvider implements IWalnutAdminAuthorizationProvider {
  private readonly logger = new Logger(RbacAuthorizationProvider.name)

  constructor(
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    private readonly cachePermissionsService: AppTechCachePermissionsService,
    private readonly menuRepoService: SysMenuRepositoryService,
    private readonly roleRepoService: SysRoleRepoService,
    private readonly dataScopeService: DataScopeService,
    private readonly effectiveRoleLoader: EffectiveRoleLoaderService,
  ) {}

  /** 快照是否带有新模型所需的角色属性（旧快照缺字段时重算并回写） */
  private hasRoleFlags(snapshot: IWalnutAdminAuthzLiveSnapshot): boolean {
    return (
      typeof snapshot.hasSuper === 'boolean' &&
      typeof snapshot.readOnlyOnly === 'boolean' &&
      typeof snapshot.requiresMfa === 'boolean' &&
      Array.isArray(snapshot.readOnlyRoleIds)
    )
  }

  async getRoles(
    userId: string,
    _clientType?: IWalnutAdminClientType,
  ): Promise<IWalnutAdminAuthorizationRoleSnapshot> {
    const generation = await this.cacheAuthzService.getGeneration()
    const version = await this.cacheAuthzService.getVersion(userId)
    const snapshot = await this.cacheAuthzService.getLiveSnapshot(userId, version)

    if (
      snapshot !== null &&
      snapshot.effectiveRoleMode !== undefined &&
      this.hasRoleFlags(snapshot)
    ) {
      // 登录/刷新快照可能只有用户行 roleMode；effectiveRoleMode 与角色属性一起由
      // provider 首次派生后回写。缺任一字段都回到 DB 重算，避免用旧形态快照判权。
      const effective = this.effectiveRolesFromSnapshot(snapshot, snapshot.effectiveRoleMode)

      return {
        ...effective,
        roleMode: snapshot.roleMode,
        effectiveRoleMode: snapshot.effectiveRoleMode,
        mfaSetup: snapshot.mfaSetup,
        hasSuper: snapshot.hasSuper === true,
        readOnlyOnly: snapshot.readOnlyOnly === true,
        requiresMfa: snapshot.requiresMfa === true,
        readOnlyRoleIds: (snapshot.readOnlyRoleIds ?? []).filter((roleId) =>
          effective.roleIds.includes(roleId),
        ),
      }
    }

    const computed = await this.computeRoles(userId)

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
        hasSuper: computed.hasSuper,
        readOnlyOnly: computed.readOnlyOnly,
        requiresMfa: computed.requiresMfa,
        readOnlyRoleIds: computed.readOnlyRoleIds,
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
   * - 空集合：保持空（fail-closed，不把「没有角色」解释成只读或 super）。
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

    // SWITCH：currentRole 仍在绑定集 → 只保留它；已失效 → 回退绑定集首角色
    // （快照按 junction 顺序写入，roleIds/roleNames 对齐；选择口径与数据权限共用同一纯函数）
    const selection = selectWalnutAdminEffectiveRoleIds(
      effectiveRoleMode,
      snapshot.currentRole,
      snapshot.roleIds,
    )

    if (selection.roleIds.length === 0) {
      return {
        roleIds: [],
        roleNames: [],
        currentRole: null,
        currentRoleName: snapshot.currentRoleName,
      }
    }

    const currentRoleName =
      snapshot.roleNames[selection.currentRoleIndex] ?? snapshot.currentRoleName

    return {
      roleIds: selection.roleIds,
      roleNames: [currentRoleName],
      currentRole: selection.currentRole,
      currentRoleName,
    }
  }

  /**
   * 快照里已固化的 `permissions` 是否仍然可信（缓存面）。
   * 需要新模型的角色属性字段（provider 已回写）且 SWITCH 下原始快照必须已经是
   * 「单角色」（新写回形态）并与有效角色一致。
   */
  private canReuseCachedPermissions(
    snapshot: IWalnutAdminAuthzLiveSnapshot,
    effectiveRoleSnapshot: IWalnutAdminAuthorizationRoleSnapshot,
  ): boolean {
    if (!Array.isArray(snapshot.permissions) || !this.hasRoleFlags(snapshot)) {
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

  async getPermissions(userId: string, clientType?: IWalnutAdminClientType): Promise<string[]> {
    const generation = await this.cacheAuthzService.getGeneration()
    const version = await this.cacheAuthzService.getVersion(userId)
    const snapshot = await this.cacheAuthzService.getLiveSnapshot(userId, version)

    // 角色面统一经 getRoles：它会补算 effectiveRoleMode / 角色属性并按 SWITCH 收窄集合
    const roleSnapshot = await this.getRoles(userId, clientType)

    if (snapshot !== null && this.canReuseCachedPermissions(snapshot, roleSnapshot)) {
      return snapshot.permissions!
    }

    const permissions = await this.computePermissions(roleSnapshot)

    // 回写用户级快照的权限面（同一把键）。角色面**写有效集合**，不再回写全量
    // junction；只在版本与全局世代都未变时回写。
    const versionAfter = await this.cacheAuthzService.getVersion(userId)
    const generationAfter = await this.cacheAuthzService.getGeneration()
    const generationChanged =
      generation !== null && generationAfter !== null && generationAfter !== generation

    if (versionAfter === version && !generationChanged) {
      try {
        const latest = await this.cacheAuthzService.getLiveSnapshot(userId, version)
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
          hasSuper: roleSnapshot.hasSuper,
          readOnlyOnly: roleSnapshot.readOnlyOnly,
          requiresMfa: roleSnapshot.requiresMfa,
          readOnlyRoleIds: roleSnapshot.readOnlyRoleIds,
          permissions,
        })
      } catch (error) {
        this.logger.warn(`Failed to cache permissions for ${userId}`, error)
      }
    }

    return permissions
  }

  /**
   * 数据权限描述符（R2-B3 / K7a）：用户缺失/停用 → CUSTOM 空集（fail-closed）。
   * 数据范围由角色显式属性与 data_scope 解析（super 恒 ALL、只读角色 SELF）。
   * `clientType` 是载体（不是身份），不参与数据权限判定。
   */
  async getDataScope(
    userId: string,
    _clientType?: IWalnutAdminClientType,
  ): Promise<IWalnutAdminDataScopeDescriptor> {
    const user = await this.effectiveRoleLoader.loadUser(userId)

    if (user === null || user === undefined || user.status === false) {
      return { ...WALNUT_DATA_SCOPE_DENY, deptIds: [] }
    }

    return this.dataScopeService.resolveForUser(userId)
  }

  /**
   * 实时 membership 计算（与 `SysRoleSharedService.getCoreMenus` 同口径）：
   * - COMBINE（effective）：全部绑定且启用的角色；
   * - SWITCH（effective）：当前角色仍在绑定集内则只用它，否则回退绑定首角色；
   * - 无启用角色 → 空快照（guard 会拒绝，不会复活任何特权）。
   */
  private async computeRoles(
    userId: string,
  ): Promise<IWalnutAdminAuthorizationRoleSnapshot & { cacheable?: boolean }> {
    const empty: IWalnutAdminAuthorizationRoleSnapshot & { cacheable?: boolean } = {
      roleIds: [],
      roleNames: [],
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRole: null,
      currentRoleName: '',
      mfaSetup: false,
      hasSuper: false,
      readOnlyOnly: false,
      requiresMfa: false,
      readOnlyRoleIds: [],
      cacheable: false,
    }

    const context = await this.effectiveRoleLoader.loadUserRoleContext(userId)
    const user = context.user
    if (user === null || user === undefined || user.status === false) {
      return empty
    }

    if (context.enabledRoles.length === 0) {
      return {
        ...empty,
        roleMode: user.roleMode,
        effectiveRoleMode: user.roleMode,
        mfaSetup: user.mfaSetup,
        cacheable: true,
      }
    }

    const roleModeResolution = await this.effectiveRoleLoader.resolveEffectiveRoleMode(user)
    const effectiveRoleMode = roleModeResolution.mode
    const selection = this.effectiveRoleLoader.resolveSelectionFromContext(
      context,
      effectiveRoleMode,
    )
    const effectiveRoles = selection.roles

    // SWITCH 的 currentRoleName 用「有效当前角色」（失效/停用时回退绑定首角色）；
    // COMBINE 下按有效角色集合判定角色属性。
    const currentRoleName = effectiveRoles[0]?.roleName ?? ''

    return {
      roleIds: selection.roleIds,
      roleNames: selection.roleNames,
      roleMode: user.roleMode,
      effectiveRoleMode,
      currentRole: user.currentRole ?? null,
      currentRoleName,
      mfaSetup: user.mfaSetup === true,
      hasSuper: selection.hasSuper,
      readOnlyOnly: selection.readOnlyOnly,
      requiresMfa: selection.requiresMfa,
      readOnlyRoleIds: effectiveRoles
        .filter((role) => role.isReadOnly === true)
        .map((role) => role.id),
    }
  }

  private async computePermissions(
    snapshot: IWalnutAdminAuthorizationRoleSnapshot,
  ): Promise<string[]> {
    if (snapshot.roleIds.length === 0) {
      return []
    }

    // super：所有启用菜单的权限串（全局模型，不再按账号维度分桶）
    if (snapshot.hasSuper) {
      return this.getGlobalPermissions()
    }

    const permissions = new Set<string>()
    const readOnlyRoleIds = new Set(snapshot.readOnlyRoleIds)
    const readOnlyOnly =
      snapshot.readOnlyOnly ||
      (snapshot.roleIds.length > 0 &&
        snapshot.roleIds.every((roleId) => readOnlyRoleIds.has(roleId)))

    // 普通角色：只取自身菜单权限；显式只读角色不并入自身写权限。
    if (!readOnlyOnly) {
      for (const roleId of snapshot.roleIds) {
        if (readOnlyRoleIds.has(roleId)) {
          continue
        }
        const rolePermissions = await this.getRolePermissions(roleId)

        for (const permission of rolePermissions) {
          permissions.add(permission)
        }
      }
    }

    // 只读角色：从**全局可见菜单**派生只读后缀（不依赖 role_menu 写授权，不含账号维度特例）。
    if (readOnlyOnly || readOnlyRoleIds.size > 0) {
      const visibleMenus = await this.menuRepoService.findVisibleMenus()
      for (const menu of visibleMenus) {
        if (
          typeof menu.permission === 'string' &&
          menu.permission !== '' &&
          isWalnutAdminVisitorReadOnlyPermission(menu.permission)
        ) {
          permissions.add(menu.permission)
        }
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

  private async getGlobalPermissions(): Promise<string[]> {
    const cached = await this.cachePermissionsService.getGlobalPermissions()
    if (cached !== null && cached !== undefined) {
      return cached
    }

    const menus = await this.menuRepoService.findAllMenus()
    const permissions = menus
      .filter(
        (menu) => menu.status && typeof menu.permission === 'string' && menu.permission !== '',
      )
      .map((menu) => menu.permission as string)

    try {
      await this.cachePermissionsService.setGlobalPermissions(permissions)
    } catch (error) {
      this.logger.warn('Failed to cache global permissions', error)
    }

    return permissions
  }
}
