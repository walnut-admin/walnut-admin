import { describe, expect, it } from 'vitest'
import {
  findResponseSignRule,
  isResponseSignRequired,
  normalizeResponseSignPath,
  RESPONSE_SIGN_WHITELIST,
  ResponseHeaders,
} from './response-sign'

/**
 * 响应签名共享白名单（Round7 task-54）：服务端签 + 客户端「缺头即失败」共用同一张表。
 * 钉表的目的：漏加 = 静默弱保护；误加 sign-free 端点 = 客户端要求一个服务端不会签的头 → 全量 fail-closed。
 */
describe('response-sign 共享契约', () => {
  it('响应头名固定为 X-Response-Sign', () => {
    expect(ResponseHeaders.RESPONSE_SIGN).toBe('X-Response-Sign')
  })

  it.each([
    ['GET', '/auth/keys'],
    ['GET', '/shared/ali/sts'],
    ['GET', '/security/sensitive/check'],
    ['POST', '/security/sensitive/verify'],
    ['POST', '/system/user/mfa/totp/bind'],
    ['DELETE', '/system/user/mfa/webauthn/unbind/abc'],
    ['PUT', '/system/user/device/lock/d1_x'],
    ['DELETE', '/system/user/device/force-quit/d1_x'],
    ['PATCH', '/system/user/lock'],
    ['PATCH', '/system/user/lock/preference'],
    ['PUT', '/system/user/lock/reset/u1'],
    ['PATCH', '/system/device/abc/lock'],
    ['PATCH', '/system/device/abc/unban'],
    ['PATCH', '/system/user/me/role/switch/r1'],
    ['PATCH', '/system/user/me/roleMode/switch/super'],
    ['POST', '/auth/opaque/user/change-password/finish'],
    ['POST', '/auth/opaque/user/register/finish'],
    ['POST', '/auth/opaque/admin/password/update/finish'],
    ['POST', '/auth/device/key/rotate'],
    ['DELETE', '/auth/sessions/sid-1'],
    ['POST', '/auth/sessions/revoke-all'],
    ['PATCH', '/system/policy-center/modes'],
    ['PATCH', '/system/auth/policy/admin/admin-web'],
    ['PATCH', '/system/user/identity/bind/mobile/phone'],
    ['DELETE', '/system/user/identity/oauth/unbind/github'],
    ['POST', '/system/user'],
    ['PUT', '/system/user/u1'],
    ['DELETE', '/system/user/u1'],
    ['POST', '/system/role'],
    ['PUT', '/system/role/r1'],
    ['DELETE', '/system/role/r1'],
  ])('高价值端点 %s %s 命中白名单', (method, path) => {
    expect(isResponseSignRequired(method, path)).toBe(true)
    expect(findResponseSignRule(method, path)).toBeDefined()
  })

  it.each([
    // sign-free 握手 / 匿名 / 生命周期：服务端不签 → 绝不能要求客户端缺头即失败
    ['POST', '/security/sign/challenge'],
    ['POST', '/security/sign/initial'],
    ['POST', '/security/sign/aes-key'],
    ['GET', '/security/rsa/public-key'],
    ['POST', '/security/cap/challenge'],
    ['POST', '/security/cap/redeem'],
    ['POST', '/security/sign/miniapp/key'],
    ['POST', '/auth/refresh'],
    ['POST', '/auth/signout'],
    ['GET', '/auth/permissions'],
    ['POST', '/auth/otp/send'],
    ['POST', '/auth/otp/verify'],
    ['POST', '/auth/opaque/user/login/finish'],
    ['POST', '/auth/opaque/user/password/forget/start'],
    ['POST', '/auth/opaque/user/password/forget/finish'],
    ['POST', '/auth/wechat/login'],
    // sign-free / 普通读 / 普通业务
    ['GET', '/system/user/preference/basic'],
    ['GET', '/system/user/list'],
    ['POST', '/system/user/list'],
    ['POST', '/system/role/list'],
    ['POST', '/system/user/export'],
    ['GET', '/system/user/u1'],
    ['GET', '/system/role'],
    ['GET', '/system/role/r1'],
    ['GET', '/system/user/me/profile'],
    ['PUT', '/system/user/me/profile'],
    ['GET', '/system/device/initial'],
    ['GET', '/app/monitor/server/cpu'],
    ['GET', '/app/setting/public'],
    ['GET', '/system/log/operate/list'],
    ['GET', '/shared/area/children'],
  ])('普通 / sign-free 端点 %s %s 不在白名单', (method, path) => {
    expect(isResponseSignRequired(method, path)).toBe(false)
    expect(findResponseSignRule(method, path)).toBeUndefined()
  })

  it('管理写规则限定方法：GET /system/user 不签，POST 签', () => {
    expect(isResponseSignRequired('GET', '/system/user')).toBe(false)
    expect(isResponseSignRequired('POST', '/system/user')).toBe(true)
    expect(isResponseSignRequired('GET', '/system/role')).toBe(false)
    expect(isResponseSignRequired('POST', '/system/role')).toBe(true)
  })

  it('归一化：query / 尾斜杠 / 尾随 ? 不影响命中', () => {
    expect(isResponseSignRequired('GET', '/auth/keys?t=1')).toBe(true)
    expect(isResponseSignRequired('GET', '/auth/keys/')).toBe(true)
    expect(isResponseSignRequired('GET', '/auth/keys/?x=y')).toBe(true)
    expect(isResponseSignRequired(undefined, '/auth/keys')).toBe(true)
    expect(normalizeResponseSignPath('/system/user/lock/')).toBe('/system/user/lock')
    expect(normalizeResponseSignPath('/AUTH/KEYS/?x=1')).toBe('/auth/keys')
    expect(normalizeResponseSignPath('/')).toBe('/')
    expect(isResponseSignRequired('GET', '/AUTH/KEYS')).toBe(true)
  })

  it('白名单 id 唯一（防复制粘贴重复规则）', () => {
    const ids = RESPONSE_SIGN_WHITELIST.map((rule) => rule.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
