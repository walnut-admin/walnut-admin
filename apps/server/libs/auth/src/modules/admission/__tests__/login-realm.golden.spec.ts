import type {
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
  IWalnutAdminRealm,
} from '@walnut/contract'
import { ClientType, LoginChannel, Realm, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { AuthPolicyService } from '../auth-policy.service'

/**
 * 登录 golden 矩阵（四端）：realm 权威是账号 `user.realm`。
 * 静态矩阵（载体上限 × 通道 allowedRealms × 载体能力 / 端类型）：
 * - OTP / QR 双域（四端）；OPAQUE 双域但 miniapp 无 opaqueClient；
 * - OAuth admin 仅 Web/桌面；WeChat app 仅 miniapp；app-password app 仅原生；
 * - 交叉拒绝统一 40137（错误码 / 文案不变）；策略行收窄（status / allowed_login_channels）由
 *   AuthPolicyService 的决议层在 token 签发处返回 40122。
 */

const policy = new AuthPolicyService()

function attempt(
  userRealm: IWalnutAdminRealm,
  clientType: IWalnutAdminClientType,
  channel: IWalnutAdminLoginChannel,
) {
  return () => policy.assertLoginEntryRealm({ userRealm, clientType, channel, userId: 'u-golden' })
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
  realm: IWalnutAdminRealm
  clientType: IWalnutAdminClientType
  allowed: readonly IWalnutAdminLoginChannel[]
}> = [
  {
    realm: Realm.ADMIN,
    clientType: ClientType.ADMIN_WEB,
    allowed: [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.OAUTH, LoginChannel.QR],
  },
  {
    realm: Realm.ADMIN,
    clientType: ClientType.ADMIN_DESKTOP,
    allowed: [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.OAUTH, LoginChannel.QR],
  },
  {
    realm: Realm.ADMIN,
    clientType: ClientType.MINIAPP,
    allowed: [LoginChannel.OTP, LoginChannel.QR],
  },
  {
    realm: Realm.ADMIN,
    clientType: ClientType.MOBILE_APP,
    allowed: [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.QR],
  },
  {
    realm: Realm.APP,
    clientType: ClientType.ADMIN_WEB,
    allowed: [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.QR],
  },
  {
    realm: Realm.APP,
    clientType: ClientType.ADMIN_DESKTOP,
    allowed: [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.QR],
  },
  {
    realm: Realm.APP,
    clientType: ClientType.MINIAPP,
    allowed: [LoginChannel.OTP, LoginChannel.APP_PASSWORD, LoginChannel.WECHAT, LoginChannel.QR],
  },
  {
    realm: Realm.APP,
    clientType: ClientType.MOBILE_APP,
    allowed: [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.APP_PASSWORD, LoginChannel.QR],
  },
]

describe('登录 golden：realm × clientType × channel 静态矩阵（默认拒绝）', () => {
  for (const row of MATRIX) {
    it(`${row.realm} × ${row.clientType}：允许 ${row.allowed.join('/')}，其余 40137`, () => {
      for (const channel of [
        LoginChannel.OTP,
        LoginChannel.OPAQUE,
        LoginChannel.APP_PASSWORD,
        LoginChannel.WECHAT,
        LoginChannel.OAUTH,
        LoginChannel.QR,
      ] as const) {
        if (row.allowed.includes(channel)) {
          expect(attempt(row.realm, row.clientType, channel), channel).not.toThrow()
        } else {
          expect(errCodeOf(attempt(row.realm, row.clientType, channel)), channel).toBe(
            WalnutAdminConstAppResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
          )
        }
      }
    })
  }

  it('未知载体 / realm / 通道 → 40137（默认拒绝）', () => {
    expect(errCodeOf(attempt(Realm.ADMIN, 'bogus' as never, LoginChannel.OTP))).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
    )
    expect(errCodeOf(attempt('bogus' as never, ClientType.ADMIN_WEB, LoginChannel.OTP))).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
    )
    expect(errCodeOf(attempt(Realm.ADMIN, ClientType.ADMIN_WEB, 'bogus' as never))).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
    )
  })
})
