import { describe, expect, it } from 'vitest'
import {
  CLIENT_PROFILES,
  ClientPolicyOnNewLogin,
  ClientPolicySource,
  ClientType,
  ClientTypeList,
  createDefaultClientPolicy,
  DefaultAbsoluteTtlSeconds,
  DefaultClientType,
  getClientProfile,
  LoginChannel,
  PUBLIC_SIGNUP_DEFAULT_ROLE_KEY,
  resolveAllowedLoginChannelsForClient,
} from './client'

/**
 * 兼容画像 / 通道默认值 / 默认策略。账号与权限是全局模型，客户端形态只表达载体能力。
 */

describe('载体画像 CLIENT_PROFILES：四端矩阵', () => {
  it('覆盖全部 ClientType，且与 ClientTypeList 一一对应', () => {
    expect(Object.keys(CLIENT_PROFILES).sort()).toEqual([...ClientTypeList].sort())

    for (const clientType of ClientTypeList) {
      expect(CLIENT_PROFILES[clientType].clientType).toBe(clientType)
    }
  })

  it('admin-mobile 不再是合法 clientType（K7c 移除）', () => {
    expect(Object.values(ClientType)).not.toContain('admin-mobile')
    expect(ClientTypeList).toEqual([
      ClientType.ADMIN_WEB,
      ClientType.ADMIN_DESKTOP,
      ClientType.MINIAPP,
      ClientType.MOBILE_APP,
    ])
    expect(Object.hasOwn(CLIENT_PROFILES, 'admin-mobile')).toBe(false)
    expect(getClientProfile('admin-mobile' as never)).toBe(CLIENT_PROFILES[DefaultClientType])
  })

  it('admin-web：cookie RT + cap-js + browser 签名 + 可 MFA / QR', () => {
    expect(CLIENT_PROFILES[ClientType.ADMIN_WEB]).toEqual({
      clientType: ClientType.ADMIN_WEB,
      refreshToken: 'cookie',
      cap: 'cap-js',
      sign: 'browser',
      mfaVerify: true,
      qrConfirm: true,
    })
  })

  it('admin-desktop：cookie RT + cap-js + browser 签名 + 可 MFA / QR', () => {
    expect(CLIENT_PROFILES[ClientType.ADMIN_DESKTOP]).toEqual({
      clientType: ClientType.ADMIN_DESKTOP,
      refreshToken: 'cookie',
      cap: 'cap-js',
      sign: 'browser',
      mfaVerify: true,
      qrConfirm: true,
    })
  })

  it('miniapp：body RT + cap-wx（WXWebAssembly 适配）+ browser 签名 + 可 MFA / QR', () => {
    expect(CLIENT_PROFILES[ClientType.MINIAPP]).toEqual({
      clientType: ClientType.MINIAPP,
      refreshToken: 'body',
      cap: 'cap-wx',
      sign: 'browser',
      mfaVerify: true,
      qrConfirm: true,
    })
  })

  it('mobile-app：body RT + cap-js + browser 签名 + 可 MFA / QR', () => {
    expect(CLIENT_PROFILES[ClientType.MOBILE_APP]).toEqual({
      clientType: ClientType.MOBILE_APP,
      refreshToken: 'body',
      cap: 'cap-js',
      sign: 'browser',
      mfaVerify: true,
      qrConfirm: true,
    })
  })

  it('getClientProfile：已知端返回画像，非法端回落默认端（admin-web）', () => {
    expect(getClientProfile(ClientType.MINIAPP)).toBe(CLIENT_PROFILES[ClientType.MINIAPP])
    expect(getClientProfile('bogus' as never)).toBe(CLIENT_PROFILES[DefaultClientType])
  })
})

describe('客户端策略默认值：安全义务、会话与 TTL', () => {
  it('默认新登录策略：同端新设备 replace / same_client（同账号同 clientType 只保留最新一台设备）', () => {
    for (const clientType of ClientTypeList) {
      expect(createDefaultClientPolicy(clientType), clientType).toMatchObject({
        clientType,
        onNewLogin: 'replace',
        replaceScope: 'same_client',
        // replace 不消费这两个字段；保留旧默认供显式 reject / allow 使用。
        allowConcurrent: true,
        maxSessions: 5,
      })
    }
    // 旧策略选项保留（不是删除枚举，只是改默认）
    expect(Object.values(ClientPolicyOnNewLogin).sort()).toEqual(['allow', 'reject', 'replace'])
  })

  it('默认义务：四端 device + sign + 标准 CAP；MFA 默认 false，由角色属性按需开启', () => {
    for (const clientType of ClientTypeList) {
      expect(createDefaultClientPolicy(clientType), clientType).toMatchObject({
        requireDevice: true,
        requireSign: true,
        requireCap: true,
        requireMfa: false,
        requireMfaSetup: false,
        status: true,
        absoluteTtlSeconds: null,
      })
    }
  })

  it('默认 allowedLoginChannels 按 clientType 静态推导', () => {
    expect(createDefaultClientPolicy(ClientType.ADMIN_WEB).allowedLoginChannels).toEqual([
      LoginChannel.OTP,
      LoginChannel.OPAQUE,
      LoginChannel.OAUTH,
      LoginChannel.QR,
    ])
    expect(createDefaultClientPolicy(ClientType.ADMIN_DESKTOP).allowedLoginChannels).toEqual([
      LoginChannel.OTP,
      LoginChannel.OPAQUE,
      LoginChannel.OAUTH,
      LoginChannel.QR,
    ])
    expect(createDefaultClientPolicy(ClientType.MINIAPP).allowedLoginChannels).toEqual([
      LoginChannel.OTP,
      LoginChannel.OPAQUE,
      LoginChannel.WECHAT,
      LoginChannel.QR,
    ])
    expect(createDefaultClientPolicy(ClientType.MOBILE_APP).allowedLoginChannels).toEqual([
      LoginChannel.OTP,
      LoginChannel.OPAQUE,
      LoginChannel.QR,
    ])
  })

  it('绝对 TTL 默认按 clientType：Web / 桌面 7 天，miniapp / mobile-app 30 天', () => {
    expect(DefaultAbsoluteTtlSeconds).toEqual({
      [ClientType.ADMIN_WEB]: 7 * 24 * 60 * 60,
      [ClientType.ADMIN_DESKTOP]: 7 * 24 * 60 * 60,
      [ClientType.MINIAPP]: 30 * 24 * 60 * 60,
      [ClientType.MOBILE_APP]: 30 * 24 * 60 * 60,
    })
  })

  it('策略来源仅保留当前可产生的枚举', () => {
    expect(Object.values(ClientPolicySource).sort()).toEqual(['default', 'env', 'invalid', 'row'])
  })
})

describe('allow login channels：策略行只能收窄静态默认', () => {
  it('nULL / undefined / 非法值回落 clientType 默认', () => {
    for (const value of [null, undefined, ['bogus'] as never]) {
      expect(resolveAllowedLoginChannelsForClient(ClientType.MINIAPP, value)).toEqual([
        LoginChannel.OTP,
        LoginChannel.OPAQUE,
        LoginChannel.WECHAT,
        LoginChannel.QR,
      ])
    }
  })

  it('显式空数组禁用全部通道', () => {
    expect(resolveAllowedLoginChannelsForClient(ClientType.ADMIN_WEB, [])).toEqual([])
  })

  it('显式数组与静态默认取交集，不能添加该载体不支持的通道', () => {
    expect(
      resolveAllowedLoginChannelsForClient(ClientType.ADMIN_WEB, [
        LoginChannel.OTP,
        LoginChannel.WECHAT,
      ]),
    ).toEqual([LoginChannel.OTP])

    expect(
      resolveAllowedLoginChannelsForClient(ClientType.MINIAPP, [
        LoginChannel.OPAQUE,
        LoginChannel.OAUTH,
        LoginChannel.WECHAT,
      ]),
    ).toEqual([LoginChannel.OPAQUE, LoginChannel.WECHAT])
  })

  it('非法 clientType 默认拒绝', () => {
    expect(resolveAllowedLoginChannelsForClient('bogus' as never, [LoginChannel.OTP])).toEqual([])
  })

  it('公共自助注册默认角色键为最低权限角色', () => {
    expect(PUBLIC_SIGNUP_DEFAULT_ROLE_KEY).toBe('app-user')
  })
})
