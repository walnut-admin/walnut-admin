import type { IWalnutAdminDataScopeDescriptor } from '@walnut-server/db'
import type { IWalnutAdminClientType, IWalnutAdminRealm, RoleModeType } from '@walnut/contract'

/**
 * 授权决策端口（P2-1，2026-12-11）。
 *
 * Guard 只依赖本端口，不再直接注入 `SysMenuSharedService` / `SysRoleSharedService` /
 * `AppTechCachePermissionsService`。未来接 ABAC / OpenFGA / Casbin 时替换绑定即可，
 * Guard 与端点装饰器零改动。
 *
 * 默认实现 `RbacAuthorizationProvider`（libs/guards 装配层）：
 * - 读现有 `sys_user_role` / `sys_role` / `sys_role_menu` / `sys_menu` 的**实时 membership**；
 * - 不建 `sys_permission` 表（D4 默认）；
 * - `realm` / `clientType` 参与过滤与未来扩展，客户端传服务端权威值（AT claims）。
 */
export const WALNUT_ADMIN_AUTHORIZATION_PROVIDER = Symbol('WALNUT_ADMIN_AUTHORIZATION_PROVIDER')

/** 角色快照（实时 membership 的产物；与 JWT live 快照同口径） */
export interface IWalnutAdminAuthorizationRoleSnapshot {
  /** 有效角色 id（COMBINE = 全部绑定；SWITCH = 当前角色或绑定首角色） */
  roleIds: string[]
  /**
   * 有效角色名（同上）。
   *
   * `sys_role.role_name` 没有值域 CHECK（只在 realm 内唯一）—— 允许自定义角色，
   * 因此类型是 `string[]`：内置角色用 `Role` 常量比较，自定义角色是任意 string。
   */
  roleNames: string[]
  /** 用户行 `sys_user.role_mode`（CHECK `ck_user_role_mode`：switchable / combinable） */
  roleMode: RoleModeType
  /** `app.functional.role` 解析后的有效 roleMode（权限计算口径） */
  effectiveRoleMode: RoleModeType
  /** 用户行 `current_role_id`（未设置 / 已失效时为 null） */
  currentRole: string | null
  /**
   * 有效当前角色名（SWITCH 的判定依据；已失效时回退绑定首角色）。
   * 同 `roleNames`：可能是自定义角色名（string）。
   */
  currentRoleName: string
  /** 账号级 MFA 派生标志（与 AT payload 同源，供 JWT 快照覆盖时保持） */
  mfaSetup: boolean
  /** 账号域（权限域隔离；CHECK `ck_sys_user_realm`：admin / app） */
  realm: IWalnutAdminRealm
}

export interface IWalnutAdminAuthorizationProvider {
  /** 实时角色快照（roles 端口） */
  getRoles: (
    userId: string,
    realm?: IWalnutAdminRealm,
    clientType?: IWalnutAdminClientType,
  ) => Promise<IWalnutAdminAuthorizationRoleSnapshot>

  /** 有效权限串（角色 → 菜单 → `meta.permission`；root 返回本 realm 全量） */
  getPermissions: (
    userId: string,
    realm?: IWalnutAdminRealm,
    clientType?: IWalnutAdminClientType,
  ) => Promise<string[]>

  /** 数据权限描述符（仅 admin realm 有意义；由 DataScopeService 实时解析） */
  getDataScope: (
    userId: string,
    realm?: IWalnutAdminRealm,
    clientType?: IWalnutAdminClientType,
  ) => Promise<IWalnutAdminDataScopeDescriptor>
}
