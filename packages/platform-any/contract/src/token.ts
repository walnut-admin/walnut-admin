import type { RoleType } from './role'

/**
 * JWT access token payload — shared between frontend (decode) and backend (sign/verify).
 */
export interface IWalnutAdminAccessTokenPayload {
  sid?: string
  userName: string
  userId: string
  roleIds: string[]
  roleNames: RoleType[]
  currentRole: string
  roleMode: string
  currentRoleName: RoleType
  /**
   * 授权版本号（P0-2）：角色变更 / 用户禁用或软删 / 改密 / 全端登出时服务端 INCR。
   * JWT strategy 每次都拿它与 `AUTH:USER:VERSION:<userId>` 比对，落后即 40101。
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

/** JWT refresh token payload */
export interface IWalnutAdminRefreshTokenPayload {
  sid: string
  jti: string
}
