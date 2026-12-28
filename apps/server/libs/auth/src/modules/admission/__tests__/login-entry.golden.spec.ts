import type { IWalnutAdminClientType, IWalnutAdminLoginChannel } from '@walnut/contract'
import { ClientType, LoginChannel, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { AuthPolicyService } from '../auth-policy.service'

/**
 * 登录 golden 矩阵（四端）：策略键只有 clientType 一维。
 * 静态矩阵（通道 allowedClientTypes × 载体能力）：
 * - OTP / OPAQUE / QR 全端（miniapp 经 WXWebAssembly 适配）；
 * - OAuth 仅 Web/桌面；WeChat 仅 miniapp；旧 app 口令通道已移除；
 * - 拒绝统一 40122；策略行收窄（status / allowed_login_channels）由
 *   AuthPolicyService 的决议层在 token 签发处返回 40122。
 */

const policy = new AuthPolicyService()

function attempt(clientType: IWalnutAdminClientType, channel: IWalnutAdminLoginChannel) {
  return () => policy.assertLoginEntry({ clientType, channel, userId: 'u-golden' })
}

function errCodeOf(run: () => void): number {
  try {
    run()
  } catch (error) {
    const response = (error as { getResponse?: () => unknown }).getResponse?.()
    if (typeof response === 'object' && response !== null && 'errCode' in response) {
      return Number(response.errCode)
    }
    throw error
  }
  throw new Error('expected login entry to be denied')
}

const MATRIX: Array<{
  clientType: IWalnutAdminClientType
  allowed: readonly IWalnutAdminLoginChannel[]
}> = [
  {
    clientType: ClientType.ADMIN_WEB,
    allowed: [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.OAUTH, LoginChannel.QR],
  },
  {
    clientType: ClientType.ADMIN_DESKTOP,
    allowed: [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.OAUTH, LoginChannel.QR],
  },
  {
    clientType: ClientType.MINIAPP,
    allowed: [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.WECHAT, LoginChannel.QR],
  },
  {
    clientType: ClientType.MOBILE_APP,
    allowed: [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.QR],
  },
]

describe('登录 golden：clientType × channel 静态矩阵（默认拒绝）', () => {
  for (const row of MATRIX) {
    it(`${row.clientType}：允许 ${row.allowed.join('/')}，其余 40122`, () => {
      for (const channel of [
        LoginChannel.OTP,
        LoginChannel.OPAQUE,
        LoginChannel.WECHAT,
        LoginChannel.OAUTH,
        LoginChannel.QR,
      ] as const) {
        if (row.allowed.includes(channel)) {
          expect(attempt(row.clientType, channel), channel).not.toThrow()
        } else {
          expect(errCodeOf(attempt(row.clientType, channel)), channel).toBe(
            WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
          )
        }
      }
    })
  }

  it('未知载体 / 通道 → 40122（默认拒绝）', () => {
    expect(errCodeOf(attempt('bogus' as never, LoginChannel.OTP))).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    )
    expect(errCodeOf(attempt(ClientType.ADMIN_WEB, 'bogus' as never))).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    )
  })
})
