import type { IWalnutAdminClientType, IWalnutAdminRealm } from './client'
import type { RoleModeType } from './role'

/**
 * JWT access token payload — shared between frontend (decode) and backend (sign/verify).
 */
export interface IWalnutAdminAccessTokenPayload {
  sid?: string
  userName: string
  userId: string
  roleIds: string[]
  /**
   * 角色名：`sys_role.role_name` 是 `text NOT NULL`（只有 realm 内唯一约束，没有值域
   * CHECK），因此**允许自定义角色** —— 内置角色（root/developer/admin/visitor）用
   * `Role` 常量比较，其余角色是任意 string。不要收窄成 `RoleType[]`。
   */
  roleNames: string[]
  currentRole: string
  /** 用户行 `sys_user.role_mode`；CHECK `ck_user_role_mode` 封闭为两值 */
  roleMode: RoleModeType
  /** 当前角色名（同 `roleNames`：内置角色用 `Role` 常量比较，自定义角色是 string） */
  currentRoleName: string
  /**
   * 账号域（P1-1）：admin / app。可选是为了滚动发布窗口里的旧 AT（按 admin 处理）。
   * JWT strategy 会与服务端会话记录（登录时写入）比对，`AUTH_CLIENT_ENFORCE` 开启后
   * 不一致直接 40121。
   */
  realm?: IWalnutAdminRealm
  /**
   * 客户端形态（P1-2）：admin-web / admin-desktop / miniapp / mobile-app。
   * 与会话记录 / RT 行 / 客户端声明三方一致；跨端混用拒绝。
   */
  ct?: IWalnutAdminClientType
  /**
   * 授权版本号（P0-2）：角色变更 / 用户禁用或软删 / 改密 / 全端登出时服务端 INCR。
   * JWT strategy 每次都拿它与 `AUTH:USER:VERSION:<userId>` 比对，落后即 40120
   *（`UNAUTHORIZED_AUTHZ_VERSION_STALE` —— 刷新可自愈，与 40101 的会话失效不同）。
   * 可选是因为滚动发布窗口里的旧 AT 还没有该字段（按 0 处理）。
   */
  av?: number
  mfaSetup: boolean
  mfaVerified: boolean
  key?: string
  iat?: number
  exp?: number
}

/** Derived type: access token payload without crypto/time fields */
export type IWalnutAdminTokenUser = Omit<IWalnutAdminAccessTokenPayload, 'key' | 'iat' | 'exp'>

/**
 * JWT refresh token payload —— 只放行级标识。
 *
 * 2026-12-11（179346 去重）：RT JWT **不再携带** `realm` / `ct` —— 服务端没有任何
 * 消费点（刷新/登出只读 `sid` / `jti`，端与域以 RT 行 `client_type` / `realm` 为准）。
 * 旧 RT 里的多 claim 仍可验签：strategy 只取 `sid` / `jti`，多余字段忽略。
 */
export interface IWalnutAdminRefreshTokenPayload {
  sid: string
  jti: string
}
