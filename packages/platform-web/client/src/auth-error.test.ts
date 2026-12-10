import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  getTerminalAuthErrorMessage,
  isTerminalAuthErrorCode,
  shouldRevokeServerSessionOnTerminalAuthError,
  TERMINAL_AUTH_ERROR_CODES,
} from './auth-error'

/**
 * P1-4（2026-12-11 安全复审）：40121-40124 必须被识别为终态认证错误。
 *
 * 反例（旧实现）：40123 只弹 toast，token/路由都不清 → 用户卡在「每次请求都提示、
 * 但永远不登出」的循环里。
 */
describe('terminal auth error codes', () => {
  it('40121/40122/40123/40124 全部识别为终态', () => {
    expect(TERMINAL_AUTH_ERROR_CODES).toHaveLength(4)

    for (const code of [
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED,
    ]) {
      expect(isTerminalAuthErrorCode(code), `code ${code}`).toBe(true)
    }
  })

  it('40101/40102/40120 不是终态（40101/40120 走 refresh 自愈，40102 是 RT 过期路径）', () => {
    for (const code of [
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
      WalnutAdminConstAppResponseCode.SUCCESS,
    ]) {
      expect(isTerminalAuthErrorCode(code), `code ${code}`).toBe(false)
    }
  })

  it('40121/40122 必须调服务端 signout；40123/40124 只做本地登出（P1-B）', () => {
    expect(
      shouldRevokeServerSessionOnTerminalAuthError(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
      ),
    ).toBe(true)
    expect(
      shouldRevokeServerSessionOnTerminalAuthError(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      ),
    ).toBe(true)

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
  })
})
