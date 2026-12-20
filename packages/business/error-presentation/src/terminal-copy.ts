/**
 * 会话终态固定文案（admin `CodePolicyOverride.message` 消费）。
 *
 * 归属：文案表现归 `@walnut/error-presentation`；**不做终态判定 / 清态 / revoke**
 * —— 哪些码是 terminal 由 `@walnut/request` 的 canonical 策略决定，本表只提供覆盖文案。
 * 旧 `@walnut/client/auth-error.ts` 已删除：其 `TERMINAL_AUTH_ERROR_CODES` /
 * `isTerminalAuthErrorCode` / `shouldRevokeServerSessionOnTerminalAuthError` 生产无消费者
 * （终态判定在 request，revoke 由 code-policy 的 `revoke` 字段决定）。
 */
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'

/** 40124 RT 重用的专用文案。 */
export const RT_REUSE_DETECTED_MESSAGE = 'Refresh Token Reuse Detected'
/** 40127 非 rotation_in_progress 终态文案（会话 P-256 key revoked / 不可恢复）。 */
export const SESSION_KEY_REVOKED_MESSAGE = 'Session Key Revoked'
/** 其余终态（40121 / 40123 等）的统一文案。 */
export const SESSION_ENDED_MESSAGE = 'Session Ended'

const TERMINAL_AUTH_ERROR_MESSAGES: Readonly<Record<number, string>> = Object.freeze({
  [Code.UNAUTHORIZED_RT_REUSE_DETECTED]: RT_REUSE_DETECTED_MESSAGE,
  [Code.UNAUTHORIZED_SESSION_KEY_REVOKED]: SESSION_KEY_REVOKED_MESSAGE,
})

/**
 * 终态错误的客户端固定文案：只有 40124 / 40127 有专用文案，其余（含未知码）统一 `Session Ended`。
 * 与旧 `@walnut/client/auth-error.ts#getTerminalAuthErrorMessage` 逐字一致（迁移不改文案）。
 */
export function getTerminalAuthErrorMessage(code: number): string {
  return TERMINAL_AUTH_ERROR_MESSAGES[code] ?? SESSION_ENDED_MESSAGE
}
