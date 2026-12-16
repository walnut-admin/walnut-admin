import type { IWalnutAdminClientType, IWalnutAdminRealm } from './client'
import type { RoleModeType } from './role'

/**
 * JWT access token payload — shared between frontend (decode) and backend (sign/verify).
 */
export interface IWalnutAdminAccessTokenPayload {
  /**
   * 会话 id（登录 / 刷新的两条签发链都从 `AuthSessionService.createAuthSession` 写入 `sid`）。
   *
   * **可选只用于滚动升级窗口里的旧 AT**：JWT 层把无 `sid` 当作「会话不存在」→ 40101，
   * 客户端刷新后拿到带 `sid` 的新 AT。新签发必须用
   * {@link IWalnutAdminIssuedAccessTokenPayload}（`sid` 必填）。
   */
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
  /**
   * 当前角色 id（`sys_user.current_role_id`，**可空**：用户没有有效角色 / SWITCH
   * 下当前角色被停用时为空）。AT 的登录快照与实时授权快照覆盖都必须允许 null ——
   * 只用 `as string` 收窄会把可空藏进类型系统。
   */
  currentRole: string | null
  /** 用户行 `sys_user.role_mode`；CHECK `ck_user_role_mode` 封闭为两值 */
  roleMode: RoleModeType
  /** 当前角色名（同 `roleNames`：内置角色用 `Role` 常量比较，自定义角色是 string） */
  currentRoleName: string
  /**
   * 账号域：admin / app。可选是为了滚动发布窗口里的旧 AT（按 admin 处理）。
   * JWT strategy 会把 AT 的 realm claim 与服务端会话记录（登录时写入）比对，
   * 不一致无条件直接 40121 —— K6 已删除 `AUTH_CLIENT_ENFORCE` 开关，不再有观察模式。
   */
  realm?: IWalnutAdminRealm
  /**
   * 客户端形态：admin-web / admin-desktop / miniapp / mobile-app。
   * 与会话记录 / RT 行 / 客户端声明三方一致；跨端混用拒绝。
   */
  ct?: IWalnutAdminClientType
  /**
   * 授权版本号：角色变更 / 用户禁用或软删 / 改密 / 全端登出时服务端 INCR。
   * JWT strategy 每次都拿它与 `AUTH:USER:VERSION:<userId>` 比对，落后即 40120
   *（`UNAUTHORIZED_AUTHZ_VERSION_STALE` —— 刷新可自愈，与 40101 的会话失效不同）。
   * 可选是因为滚动发布窗口里的旧 AT 还没有该字段（按 0 处理）。
   */
  av?: number
  mfaSetup: boolean
  mfaVerified: boolean
  /**
   * 当前 `(realm, clientType)` 策略是否要求账号完成 MFA（含「要求绑定」与「要求验证」）。
   * 这是**登录时解析策略得到的 UX 提示**，供客户端在登录成功后决定是否先进入 MFA
   * 验证 / 绑定引导；真正的拒绝仍由 `WalnutAdminGuardMFA` 按实时策略执行，不能只依赖
   * 这个 claim（策略可在会话期间变化）。缺失按 false 兼容旧 token。
   */
  mfaSetupRequired?: boolean
  key?: string
  iat?: number
  exp?: number
}

/** Derived type: access token payload without crypto/time fields */
export type IWalnutAdminTokenUser = Omit<IWalnutAdminAccessTokenPayload, 'key' | 'iat' | 'exp'>

/**
 * **新签发** AT 的 payload：`sid` 必填。
 *
 * 登录 / 刷新两条签发链都先把 `AuthSessionService.createAuthSession` 的 sessionId
 * 写进 `sid` 再签名；用这个类型做 `generateJwtAccessToken` 的入参，可以把
 * 「签出无 sid、必然 40101 的 AT」变成编译期错误，而不是运行期才发现。
 */
export type IWalnutAdminIssuedAccessTokenPayload = IWalnutAdminAccessTokenPayload & {
  sid: string
}

/**
 * JWT refresh token payload —— 只放行级标识。
 *
 * （179346 去重）：RT JWT **不再携带** `realm` / `ct` —— 服务端没有任何
 * 消费点（刷新/登出只读 `sid` / `jti`，端与域以 RT 行 `client_type` / `realm` 为准）。
 * 旧 RT 里的多 claim 仍可验签：strategy 只取 `sid` / `jti`，多余字段忽略。
 */
export interface IWalnutAdminRefreshTokenPayload {
  sid: string
  jti: string
}
