import type {
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
  IWalnutAdminRealm,
} from '@walnut/contract'
import { ClientType, LoginChannel, Realm, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { AuthPolicyService } from '../auth-policy.service'

/**
 * K7a 登录 golden 矩阵（五端用户可见行为不变）：realm 权威是账号 `user.realm`。
 * 登录入口只问「载体能否承载该域 + 通道是否服务该域」；admin 端 × admin 通道、
 * app 端 × app 通道成功，交叉一律 40137（错误码 / 文案不变）。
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

describe('登录 golden：admin 账号', () => {
  it.each([ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP, ClientType.ADMIN_MOBILE])(
    '%s × OTP / OPAQUE / OAUTH / QR → 成功',
    (clientType) => {
      for (const channel of [
        LoginChannel.OTP,
        LoginChannel.OPAQUE,
        LoginChannel.OAUTH,
        LoginChannel.QR,
      ] as const) {
        expect(attempt(Realm.ADMIN, clientType, channel)).not.toThrow()
      }
    },
  )

  it.each([ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP, ClientType.ADMIN_MOBILE])(
    '%s × APP_PASSWORD / WECHAT → 40137（通道只服务 app）',
    (clientType) => {
      for (const channel of [LoginChannel.APP_PASSWORD, LoginChannel.WECHAT] as const) {
        expect(errCodeOf(attempt(Realm.ADMIN, clientType, channel))).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
        )
      }
    },
  )

  it('admin 账号走 miniapp / mobile-app × OTP → 40137（载体只承载 app）', () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      expect(errCodeOf(attempt(Realm.ADMIN, clientType, LoginChannel.OTP))).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
      )
    }
  })
})

describe('登录 golden：app 账号', () => {
  it.each([ClientType.MINIAPP, ClientType.MOBILE_APP])(
    '%s × OTP / APP_PASSWORD / WECHAT → 成功',
    (clientType) => {
      for (const channel of [
        LoginChannel.OTP,
        LoginChannel.APP_PASSWORD,
        LoginChannel.WECHAT,
      ] as const) {
        expect(attempt(Realm.APP, clientType, channel)).not.toThrow()
      }
    },
  )

  it('app 账号走 admin-web / admin-desktop / admin-mobile × OTP → 40137（载体只承载 admin）', () => {
    for (const clientType of [
      ClientType.ADMIN_WEB,
      ClientType.ADMIN_DESKTOP,
      ClientType.ADMIN_MOBILE,
    ] as const) {
      expect(errCodeOf(attempt(Realm.APP, clientType, LoginChannel.OTP))).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
      )
    }
  })

  it('app 账号 × OPAQUE / OAUTH / QR → 40137（通道只服务 admin）', () => {
    for (const channel of [LoginChannel.OPAQUE, LoginChannel.OAUTH, LoginChannel.QR] as const) {
      expect(errCodeOf(attempt(Realm.APP, ClientType.MINIAPP, channel))).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
      )
    }
  })
})
