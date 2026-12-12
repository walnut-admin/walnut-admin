import type { IWalnutAdminDataScopeDescriptor } from '@walnut-server/db'
import type { IWalnutAdminClientType, IWalnutAdminRealm, RoleModeType } from '@walnut/contract'

/**
 * 授权决策端口。
 * Guard 只依赖本端口，不再直接注入 `SysMenuSharedService` / `SysRoleSharedService` /
 * `AppTechCachePermissionsService`。未来接 ABAC / OpenFGA / Casbin 时替换绑定即可，
 * Guard 与端点装饰器零改动。
 * 默认实现 `RbacAuthorizationProvider`（libs/guards 装配层）：
 * - 读现有 `sys_user_role` / `sys_role` / `sys_role_menu` / `sys_menu` 的**实时 membership**；
 * - 不建 `sys_permission` 表（默认）；
 * - `realm` / `clientType` 参与过滤与未来扩展，客户端传服务端权威值（AT claims）。
 */
export const WALNUT_ADMIN_AUTHORIZATION_PROVIDER = Symbol('WALNUT_ADMIN_AUTHORIZATION_PROVIDER')

/** 角色快照（实时 membership 的产物；与 JWT live 快照同口径） */
export interface IWalnutAdminAuthorizationRoleSnapshot {
  /** 有效角色 id（COMBINE = 全部绑定；SWITCH = 当前角色或绑定首角色） */
  roleIds: string[]
  /**
   * 有效角色名（同上）。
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

  /**
   * 数据权限描述符（数据权限面）。
   * **入参口径**：`realm` / `clientType` 是 AT claims 的服务端权威值（不是客户端自报）；
   * 实现必须做一致性校验 —— `realm` 与用户行不一致、或 `clientType` 推导的 realm 与用户
   * 行不一致时返回 CUSTOM 空集（拒绝），不能把 admin 部门面泄露给 app 域调用。
   * 当前唯一生产消费方是 `ALSRequestInterceptor`（R2 批次 B5）；未来接 ABAC / OpenFGA
   * 只替换本端口的绑定，guard / interceptor 零改动。
   */
  getDataScope: (
    userId: string,
    realm?: IWalnutAdminRealm,
    clientType?: IWalnutAdminClientType,
  ) => Promise<IWalnutAdminDataScopeDescriptor>
}

/**
 * ABAC / 外部授权引擎的**触发条件**（只登记，不实现；R2 批次 B5）：
 * - 资源分享 / 组织层级 / 多产品统一授权，且 `ListObjects` 能显著简化查询 → OpenFGA（ReBAC）；
 * - 权限规则频繁变更、业务自助配置、策略即代码 + 审计 → Casbin / Cerbos；
 * - 对外 OIDC/SAML/SCIM、企业 SSO、多租户 → Casdoor / Keycloak / Logto。
 * 未触发不做 PoC；不新增 `sys_permission` / `sys_role_permission`（`sys_menu.permission`
 * 仍是权限码唯一真源）。触发后只替换 `WALNUT_ADMIN_AUTHORIZATION_PROVIDER` 的实现绑定。
 */
