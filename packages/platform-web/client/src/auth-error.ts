import { WalnutAdminConstAppResponseCode } from '@walnut/contract'

/**
 * 多端内核的「终态认证错误」判定（canonical）。
 *
 * 40121 / 40123 / 40124 不能靠 refresh 自愈（换端重登 / 绝对上限 / RT 重用）；
 * 前端必须 `Signout(false)` + 跳登录页，否则会卡在「只提示、永不登出」。
 * 40122 是 capability-denied（保留会话、只拒本次请求），不是 canonical 终态；
 * 仅旧 admin 回滚拦截器经 LEGACY_* 保留其 legacy 终态（回滚窗口）。
 */
export const TERMINAL_AUTH_ERROR_CODES = [
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED,
] as const

/**
 * 旧 admin 回滚管线（`USE_LEGACY_INTERCEPTORS=true`）专用的终态集合：
 * 保留 40122 的 legacy「terminal + revoke + Session Ended」行为，仅作回滚窗口。
 * 默认新管线不使用本集合，也不应再以它作为 canonical 判定。
 */
export const LEGACY_TERMINAL_AUTH_ERROR_CODES = [
  ...TERMINAL_AUTH_ERROR_CODES,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
] as const

export function isTerminalAuthErrorCode(code: number): boolean {
  return (TERMINAL_AUTH_ERROR_CODES as readonly number[]).includes(code)
}

/** 旧 admin 回滚管线用：40122 在此 legacy 集合内仍按终态处理。 */
export function isLegacyTerminalAuthErrorCode(code: number): boolean {
  return (LEGACY_TERMINAL_AUTH_ERROR_CODES as readonly number[]).includes(code)
}

/** 终态错误的客户端提示（只有 RT 重用需要额外告知，其余统一「会话已结束」） */
export function getTerminalAuthErrorMessage(code: number): string {
  return code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED
    ? 'Refresh Token Reuse Detected'
    : 'Session Ended'
}

/**
 * 是否需要调用服务端 signout（而不是只清本地）。
 * 40121 只说明「端不对」，服务端 RT 仍现役；只清本地会让同设备重登撞 40109。
 * 40122 是 capability-denied，不在这里（保留会话、不撤 RT）。
 */
export function shouldRevokeServerSessionOnTerminalAuthError(code: number): boolean {
  return code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH
}

/**
 * 旧 admin 回滚管线（`USE_LEGACY_INTERCEPTORS=true`）：40121 / 40122 均 `Signout(true)`
 * 撤 RT（历史行为，回滚窗口保留）。默认新管线不要调用。
 */
export function shouldRevokeServerSessionOnLegacyTerminalAuthError(code: number): boolean {
  return (
    code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH ||
    code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED
  )
}
