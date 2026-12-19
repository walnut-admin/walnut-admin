import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'

/**
 * 会话记录（凭据载体）：AT / RT / sessionKey / userName。
 * 只在内存、存储端口、refresh/commit 内部流转；**不得**进入 snapshot / event / 日志。
 */
export interface AuthSessionRecord {
  accessToken: string
  /** body RT（jti）；浏览器端 RT 在 HttpOnly cookie，此字段可为空串。 */
  refreshToken: string
  /** 会话签名根密钥：登录时一次性下发，刷新通常不回传。 */
  sessionKey: string
  userName: string
}

/** 登录 / 刷新 / MFA 轮换响应里 SDK 会消费的字段子集（各端 DTO 差异由 adapter 映射）。 */
export interface AuthResponsePayload {
  accessToken?: string
  refreshToken?: string
  sessionKey?: string
  clientType?: string
  signKey?: string
  signKeyId?: string
  signKeyExpiresAt?: number
}

/**
 * `login` = 换会话（先清旧 RT/sessionKey/signMaterial，不继承旧值）；
 * `refresh` / `rotate` = 同会话内轮换（缺 RT/sessionKey 时按规则回落 / 保留）。
 */
export type SessionCommitMode = 'login' | 'refresh' | 'rotate'

export type AuthSessionErrorCode =
  | 'CLIENT_MISMATCH'
  | 'INVALID_TOKEN_PAYLOAD'
  | 'MISSING_REFRESH_TOKEN'

export class AuthSessionError extends Error {
  readonly code: AuthSessionErrorCode

  constructor(code: AuthSessionErrorCode, message: string) {
    super(message)
    this.name = 'AuthSessionError'
    this.code = code
  }
}

/**
 * 会话结束原因。
 *
 * 取值是 `@walnut/request` 的 `SessionEndReason`（业务层形状真源：refresh-expired /
 * client-mismatch / client-not-allowed / session-absolute-expired / rt-reuse / unauthenticated /
 * duplicate-auth / signature-invalid）的超集，并保留 SDK 自身的 `logout` / `expired` /
 * `duplicate` / `absolute-expired` / `restore-failed` / `manual`。
 * 这样 `clearSession(reason?)` 可被 request 的 `SessionPort` 直接调用（结构兼容），
 * 同时 SDK 不反向 import 业务层包。
 */
export type SessionEndReason =
  | 'logout'
  | 'expired'
  | 'duplicate'
  | 'client-mismatch'
  | 'absolute-expired'
  | 'rt-reuse'
  | 'restore-failed'
  | 'manual'
  | 'refresh-expired'
  | 'client-not-allowed'
  | 'session-absolute-expired'
  | 'unauthenticated'
  | 'duplicate-auth'
  | 'signature-invalid'

export type AuthStatus = 'anonymous' | 'restoring' | 'authenticated'

export interface AuthSessionView {
  userName: string
  userId: string | null
  realm: IWalnutAdminRealm | null
  clientType: IWalnutAdminClientType
  sid: string | null
  mfaVerified: boolean
  /** AT exp（毫秒）；无 exp 时为 null（交给服务端 40101 判断）。 */
  accessTokenExpiresAt: number | null
}

/** 无密快照：可进 UI / 事件 / 日志（仍建议不整体上报）。 */
export interface AuthSnapshot {
  readonly status: AuthStatus
  /** 每次 commit / refresh 成功提交 / clear 后递增；用于迟到响应与清理守卫。 */
  readonly version: number
  readonly session: AuthSessionView | null
  readonly deviceId: string | null
  readonly signMaterialExpiresAt: number | null
  readonly storageDegraded: boolean
}

/** 含密凭据：只允许请求适配器 / refresh 传输读取；禁止日志、事件、快照、持久化。 */
export interface AuthCredentials {
  readonly accessToken: string
  readonly refreshToken: string
  readonly sessionKey: string
  readonly deviceId: string
  readonly version: number
}

/** 事件不含任何凭据 / raw / 签名。 */
export type AuthEvent =
  | { type: 'session:login'; version: number; reason: 'login' | 'rotate' }
  | { type: 'session:refreshed'; version: number; reason: 'expired' | 'manual' | 'rotate-race' }
  | { type: 'session:restored'; version: number }
  | { type: 'session:cleared'; reason: SessionEndReason; version: number }
  | { type: 'sign-material:issued'; expiresAt: number | null }
  | { type: 'sign-material:invalidated' }
  | { type: 'refresh:rotate-race'; attempt: number }
  | { type: 'step-up:verified'; expiresAt: number }
  | { type: 'step-up:cleared' }

/** 签名材料最小形状（native signKey / admin opaque 材料）；adapter 可扩展字段。 */
export interface SignMaterial {
  readonly expiresAt?: number
}

/** `ensureSignMaterial(force?)` 的选项形式（也接受直接的 boolean 以对齐 request 的 SessionPort）。 */
export interface EnsureSignMaterialOptions {
  force?: boolean
}
