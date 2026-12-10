import { WalnutAdminConstAppResponseCode } from '@walnut/contract'

/**
 * P1 多端内核的「终态认证错误」判定（2026-12-11 安全复审）。
 *
 * 这些码不能靠 refresh 自愈：
 * - 40121 / 40122：token 的端与入口/会话不符 —— 换端重新登录；
 * - 40123：会话绝对上限已到；
 * - 40124：RT 重用检测（服务端已撤销该设备全部会话）。
 *
 * 前端必须统一 `Signout(false)` + 跳登录页；旧实现只弹 toast，token 与路由都不清，
 * 会形成「提示但永不登出」的循环（40123 是最常见触发点）。
 */
export const TERMINAL_AUTH_ERROR_CODES = [
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED,
] as const

export function isTerminalAuthErrorCode(code: number): boolean {
  return (TERMINAL_AUTH_ERROR_CODES as readonly number[]).includes(code)
}

/** 终态错误的客户端提示（只有 RT 重用需要额外告知，其余统一「会话已结束」） */
export function getTerminalAuthErrorMessage(code: number): string {
  return code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED
    ? 'Refresh Token Reuse Detected'
    : 'Session Ended'
}

/**
 * 是否需要调用服务端 signout（而不是只清本地）。
 *
 * P1-B（2026-12-11 复审）：40121 / 40122 只说明「端不对」，服务端那枚 RT 仍然现役；
 * 若前端只做本地登出，同设备重新登录会撞 40109，可能被锁到 RT 绝对上限。
 * 40123 / 40124 时服务端会话已被撤销，无需再调 signout（调用也只会 40102）。
 */
export function shouldRevokeServerSessionOnTerminalAuthError(code: number): boolean {
  return (
    code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH ||
    code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED
  )
}
