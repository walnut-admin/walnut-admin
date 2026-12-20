import { describe, expect, it } from 'vitest'
import { RequestHeaders } from './http'
import {
  buildResponseSignRawV3,
  findResponseSignDeviceRule,
  findResponseSignRule,
  isResponseSignAnonymousRequired,
  isResponseSignRequired,
  isResponseSignSignFreeRequired,
  normalizeResponseSignMethod,
  normalizeResponseSignPath,
  RESPONSE_SIGN_ANONYMOUS_WHITELIST,
  RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_SIGN_FREE_WHITELIST,
  RESPONSE_SIGN_V3_RAW_PREFIX,
  RESPONSE_SIGN_V3_VERSION,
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

describe('response-sign v3（resp-v3）共享契约', () => {
  it('常量与协商头：v3 / resp-v3 / X-Response-Sign-Version: 3', () => {
    expect(RESPONSE_SIGN_V3_VERSION).toBe('v3')
    expect(RESPONSE_SIGN_V3_RAW_PREFIX).toBe('resp-v3')
    expect(RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX).toBe('walnut-reqsign-v2:anon:resp:')
    expect(RequestHeaders.RESPONSE_SIGN_VERSION).toBe('X-Response-Sign-Version')
  })

  it('方法 / 路径归一：方法大写、路径小写、去 query 与尾斜杠', () => {
    expect(normalizeResponseSignMethod('get')).toBe('GET')
    expect(normalizeResponseSignMethod(' Post ')).toBe('POST')
    expect(normalizeResponseSignMethod(undefined)).toBe('GET')
    expect(normalizeResponseSignMethod('')).toBe('GET')
  })

  it('v3 raw：首行 resp-v3 + 长度前缀（METHOD / path / nonce / status / bodyHash）+ 尾随换行', () => {
    const hash = 'a'.repeat(64)
    const raw = buildResponseSignRawV3({
      method: 'get',
      path: '/AUTH/KEYS/?x=1',
      requestNonce: '0123456789abcdef0123456789abcdef',
      status: 200,
      bodySha256Hex: hash,
    })
    expect(raw).toBe(
      `resp-v3\n3:GET\n10:/auth/keys\n32:0123456789abcdef0123456789abcdef\n3:200\n64:${hash}\n`,
    )
  })

  it('v3 raw 固定向量：与 server / request 测试逐字节对拍', () => {
    // body = {"code":20000,"data":{"v":1}}，SHA-256 见 request response-sign.test.ts 固定向量。
    const hash = '417e7e9964e8814713f40501414bdd1c4dfea934b167d48fad0797df89cec9bd'
    expect(
      buildResponseSignRawV3({
        method: 'GET',
        path: '/auth/keys',
        requestNonce: '0123456789abcdef0123456789abcdef',
        status: 200,
        bodySha256Hex: hash,
      }),
    ).toBe(
      'resp-v3\n3:GET\n10:/auth/keys\n32:0123456789abcdef0123456789abcdef\n3:200\n' +
        `64:${hash}\n`,
    )
  })

  it('v3 raw 长度按 UTF-8 字节（不是 UTF-16 码元）：unicode 路径 / nonce', () => {
    const raw = buildResponseSignRawV3({
      method: 'POST',
      path: '/x/€/é',
      requestNonce: '€',
      status: 200,
      bodySha256Hex: 'ab',
    })
    // '/x/€/é' = 1+1+1+3+1+2 = 9 bytes；'€' = 3 bytes；'POST' = 4。
    expect(raw).toBe('resp-v3\n4:POST\n9:/x/€/é\n3:€\n3:200\n2:ab\n')
  })

  it('v3 raw 不绑 query：同一路径不同 query / 尾斜杠 / 大小写得到同一原文', () => {
    const base = {
      method: 'GET',
      requestNonce: 'n',
      status: 200,
      bodySha256Hex: 'ab',
    }
    const a = buildResponseSignRawV3({ ...base, path: '/auth/keys' })
    const b = buildResponseSignRawV3({ ...base, path: '/AUTH/KEYS/?x=1' })
    const c = buildResponseSignRawV3({ ...base, path: '/auth/keys/' })
    expect(a).toBe(b)
    expect(a).toBe(c)
    // 路径不同（方法 / 路径任一）→ 原文不同。
    expect(buildResponseSignRawV3({ ...base, method: 'POST', path: '/auth/keys' })).not.toBe(a)
    expect(buildResponseSignRawV3({ ...base, path: '/auth/sessions' })).not.toBe(a)
  })

  it('v3 raw 不 URL 解码：%2F 与 / 不同（白名单均为普通 ASCII 路由）', () => {
    const base = {
      method: 'GET',
      requestNonce: 'n',
      status: 200,
      bodySha256Hex: 'ab',
    }
    expect(buildResponseSignRawV3({ ...base, path: '/x%2Fy' })).not.toBe(
      buildResponseSignRawV3({ ...base, path: '/x/y' }),
    )
  })

  it('匿名 / sign-free 设备白名单：命中预期路径且与共享 kResp 白名单互不重叠', () => {
    for (const [method, path] of [
      ['POST', '/auth/opaque/login/start'],
      ['POST', '/auth/opaque/login/finish'],
      ['POST', '/auth/opaque/user/login/start'],
      ['POST', '/auth/opaque/user/login/finish'],
      ['POST', '/auth/otp/verify'],
      ['POST', '/auth/qr/exchange'],
      ['POST', '/auth/opaque/user/password/forget/start'],
      ['POST', '/auth/opaque/user/password/forget/finish'],
    ] as const) {
      expect(isResponseSignAnonymousRequired(method, path), path).toBe(true)
      expect(isResponseSignRequired(method, path), `${path} 不应在共享白名单`).toBe(false)
      expect(findResponseSignDeviceRule(method, path)?.kind).toBe('anonymous')
    }
    for (const [method, path] of [
      ['POST', '/auth/refresh'],
      ['POST', '/auth/signout'],
    ] as const) {
      expect(isResponseSignSignFreeRequired(method, path), path).toBe(true)
      expect(isResponseSignRequired(method, path), `${path} 不应在共享白名单`).toBe(false)
      expect(findResponseSignDeviceRule(method, path)?.kind).toBe('sign-free')
    }
    // 方法 / 路径边界：GET、wechat sign-free 登录、普通读、@FreeResponse 域均不命中设备表。
    for (const [method, path] of [
      ['GET', '/auth/refresh'],
      ['POST', '/auth/wechat/login'],
      ['POST', '/auth/wechat/phone'],
      ['POST', '/auth/mfa/verify'],
      ['POST', '/auth/opaque/user/register/finish'],
      ['GET', '/system/user/preference/basic'],
      ['POST', '/security/sign/reset'],
    ] as const) {
      expect(isResponseSignAnonymousRequired(method, path), path).toBe(false)
      expect(isResponseSignSignFreeRequired(method, path), path).toBe(false)
      expect(findResponseSignDeviceRule(method, path), path).toBeUndefined()
    }
  })

  it('设备白名单 id 唯一；与共享白名单无交集', () => {
    const deviceRules = [...RESPONSE_SIGN_ANONYMOUS_WHITELIST, ...RESPONSE_SIGN_SIGN_FREE_WHITELIST]
    const ids = deviceRules.map((rule) => rule.id)
    expect(new Set(ids).size).toBe(ids.length)
    const sharedIds = new Set(RESPONSE_SIGN_WHITELIST.map((rule) => rule.id))
    for (const id of ids) expect(sharedIds.has(id)).toBe(false)
  })
})
