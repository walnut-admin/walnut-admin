import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  getTerminalAuthErrorMessage,
  RT_REUSE_DETECTED_MESSAGE,
  SESSION_ENDED_MESSAGE,
  SESSION_KEY_REVOKED_MESSAGE,
} from './terminal-copy'

/**
 * 终态文案层从 `@walnut/client/auth-error.ts` 迁入：
 * 这里只守文案映射与旧实现逐字一致；**终态判定**仍由 `@walnut/request` 的 canonical 策略负责。
 */
describe('终态固定文案（getTerminalAuthErrorMessage）', () => {
  it('只有 40124 使用「RT 重用」、40127 使用「会话 key revoked」专用文案', () => {
    expect(getTerminalAuthErrorMessage(Code.UNAUTHORIZED_RT_REUSE_DETECTED)).toBe(
      'Refresh Token Reuse Detected',
    )
    expect(getTerminalAuthErrorMessage(Code.UNAUTHORIZED_SESSION_KEY_REVOKED)).toBe(
      'Session Key Revoked',
    )
  })

  it('40121 / 40123 与未知码统一回落 Session Ended（与迁移前一致）', () => {
    expect(getTerminalAuthErrorMessage(Code.UNAUTHORIZED_CLIENT_MISMATCH)).toBe('Session Ended')
    expect(getTerminalAuthErrorMessage(Code.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED)).toBe(
      'Session Ended',
    )
    // 40122 是 capability-denied，不是终态；即便调用也只是旧行为的统一回落（admin 不会调用）
    expect(getTerminalAuthErrorMessage(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED)).toBe('Session Ended')
    expect(getTerminalAuthErrorMessage(Code.SUCCESS)).toBe('Session Ended')
    expect(getTerminalAuthErrorMessage(0)).toBe('Session Ended')
  })

  it('导出的文案常量与函数返回值同源', () => {
    expect(RT_REUSE_DETECTED_MESSAGE).toBe('Refresh Token Reuse Detected')
    expect(SESSION_KEY_REVOKED_MESSAGE).toBe('Session Key Revoked')
    expect(SESSION_ENDED_MESSAGE).toBe('Session Ended')
    expect(getTerminalAuthErrorMessage(Code.UNAUTHORIZED_RT_REUSE_DETECTED)).toBe(
      RT_REUSE_DETECTED_MESSAGE,
    )
  })
})
