import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  getTerminalAuthErrorMessage,
  isTerminalAuthErrorCode,
  shouldRevokeServerSessionOnTerminalAuthError,
  TERMINAL_AUTH_ERROR_CODES,
} from './auth-error'

/**
 * canonical 终态是 40121 / 40123 / 40124（安全复审）+ 40127（Round12 Sign v3 会话 key revoked）。
 * 反例（旧实现）：40123 只弹 toast，token/路由都不清 → 用户卡在「每次请求都提示、
 * 但永远不登出」的循环里。
 * 40122 是 capability-denied：只拒绝本次请求、保留会话，不 refresh / 不 revoke / 不清态 / 不跳登录；
 * 旧 admin 回滚管线（USE_LEGACY_INTERCEPTORS）已退役，不再有 40122 的 legacy 终态。
 */
describe('terminal auth error codes', () => {
  it('40121/40123/40124/40127 是 canonical 终态；40122 不是', () => {
    expect(TERMINAL_AUTH_ERROR_CODES).toHaveLength(4)

    for (const code of [
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_REVOKED,
    ]) {
      expect(isTerminalAuthErrorCode(code), `code ${code}`).toBe(true)
    }

    expect(
      isTerminalAuthErrorCode(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED),
      '40122 is capability-denied, not terminal',
    ).toBe(false)
    expect(TERMINAL_AUTH_ERROR_CODES).not.toContain(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    )
  })

  it('40101/40102/40120/40122 不是终态（40101/40120 走 refresh 自愈，40102 是 RT 过期路径，40122 是能力拒绝）', () => {
    for (const code of [
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      WalnutAdminConstAppResponseCode.SUCCESS,
    ]) {
      expect(isTerminalAuthErrorCode(code), `code ${code}`).toBe(false)
    }
  })

  it('canonical：只有 40121 调服务端 signout；40122/40123/40124 只本地登出（40122 是能力拒绝，不登出）', () => {
    expect(
      shouldRevokeServerSessionOnTerminalAuthError(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
      ),
    ).toBe(true)
    expect(
      shouldRevokeServerSessionOnTerminalAuthError(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      ),
    ).toBe(false)

    expect(
      shouldRevokeServerSessionOnTerminalAuthError(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
      ),
    ).toBe(false)
    expect(
      shouldRevokeServerSessionOnTerminalAuthError(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED,
      ),
    ).toBe(false)
    // 40127：服务端已把会话 key 标 revoked，只需清本地会话回登录（不 revoke）。
    expect(
      shouldRevokeServerSessionOnTerminalAuthError(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_REVOKED,
      ),
    ).toBe(false)
  })

  it('只有 40124 使用「RT 重用」提示，其余统一会话结束', () => {
    expect(
      getTerminalAuthErrorMessage(WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED),
    ).toBe('Refresh Token Reuse Detected')

    expect(
      getTerminalAuthErrorMessage(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
      ),
    ).toBe('Session Ended')
    expect(
      getTerminalAuthErrorMessage(WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_REVOKED),
    ).toBe('Session Key Revoked')
  })
})
