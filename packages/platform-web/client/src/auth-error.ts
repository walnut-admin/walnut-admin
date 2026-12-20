import { WalnutAdminConstAppResponseCode } from '@walnut/contract'

/**
 * 多端内核的「终态认证错误」判定（canonical）。
 *
 * 40121 / 40123 / 40124 不能靠 refresh 自愈（换端重登 / 绝对上限 / RT 重用）；
 * 前端必须 `Signout(false)` + 跳登录页，否则会卡在「只提示、永不登出」。
 * 40122 是 capability-denied（保留会话、只拒本次请求），不是 canonical 终态；
 * 旧 admin 回滚拦截器 / legacy 终态集合已删除（`USE_LEGACY_INTERCEPTORS` 退役）。
 */
export const TERMINAL_AUTH_ERROR_CODES = [
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED,
  // Round12 Sign v3：会话 P-256 key 已 revoked / 不可恢复（40127）→ 清会话重登，不能 refresh 自愈。
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_REVOKED,
] as const

export function isTerminalAuthErrorCode(code: number): boolean {
  return (TERMINAL_AUTH_ERROR_CODES as readonly number[]).includes(code)
}

/** 终态错误的客户端提示（只有 RT 重用需要额外告知，其余统一「会话已结束」） */
export function getTerminalAuthErrorMessage(code: number): string {
  if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED) {
    return 'Refresh Token Reuse Detected'
  }
  if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_REVOKED) {
    return 'Session Key Revoked'
  }
  return 'Session Ended'
}

/**
 * 是否需要调用服务端 signout（而不是只清本地）。
 * 40121 只说明「端不对」，服务端 RT 仍现役；只清本地会让同设备重登撞 40109。
 * 40122 是 capability-denied，不在这里（保留会话、不撤 RT）。
 */
export function shouldRevokeServerSessionOnTerminalAuthError(code: number): boolean {
  return code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH
}
