/**
 * 会话记录校验 / 持久化失败码（mobile-app）。
 *
 * 与 `@walnut/auth-sdk` 的 `AuthSessionErrorCode` 同值；`applyAuthResponse` 把 SDK 的
 * `AuthSessionError` 归一为本端 `MobileSessionError`，保持页面 / API 既有 `instanceof` 与
 * `code` 分支不变。
 */
export type MobileSessionErrorCode =
  | 'CLIENT_MISMATCH'
  | 'INVALID_TOKEN_PAYLOAD'
  | 'MISSING_REFRESH_TOKEN'

export class MobileSessionError extends Error {
  readonly code: MobileSessionErrorCode

  constructor(code: MobileSessionErrorCode, message: string) {
    super(message)
    this.name = 'MobileSessionError'
    this.code = code
  }
}
