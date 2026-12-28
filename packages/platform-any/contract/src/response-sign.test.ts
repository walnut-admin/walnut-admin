import { describe, expect, it } from 'vitest'
import { RequestHeaders } from './http'
import * as responseSignModule from './response-sign'
import {
  buildResponseSignRawV3,
  normalizeResponseSignMethod,
  normalizeResponseSignPath,
  RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_V3_RAW_PREFIX,
  RESPONSE_SIGN_V3_VERSION,
  ResponseHeaders,
} from './response-sign'

/**
 * 响应签共享契约（v3-only）：协议常量与 raw 逐字节一致；是否签发不再由业务路径白名单决定。
 */
describe('response-sign 共享契约', () => {
  it('响应头名固定为 X-Response-Sign', () => {
    expect(ResponseHeaders.RESPONSE_SIGN).toBe('X-Response-Sign')
  })

  it('不再导出路径白名单、设备白名单或按路径判定函数', () => {
    for (const removed of [
      'RESPONSE_SIGN_WHITELIST',
      'RESPONSE_SIGN_ANONYMOUS_WHITELIST',
      'RESPONSE_SIGN_SIGN_FREE_WHITELIST',
      'isResponseSignRequired',
      'findResponseSignRule',
      'isResponseSignAnonymousRequired',
      'isResponseSignSignFreeRequired',
      'findResponseSignDeviceRule',
      'ResponseSignWhitelistRule',
    ]) {
      expect(removed in responseSignModule, removed).toBe(false)
    }
  })

  it('路径归一仍服务 raw 绑定：query / 尾斜杠 / 大小写归一', () => {
    expect(normalizeResponseSignPath('/system/user/lock/')).toBe('/system/user/lock')
    expect(normalizeResponseSignPath('/AUTH/KEYS/?x=1')).toBe('/auth/keys')
    expect(normalizeResponseSignPath('/')).toBe('/')
    expect(normalizeResponseSignPath('/AUTH/KEYS')).toBe('/auth/keys')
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

  it('v3 raw 不 URL 解码：%2F 与 / 不同', () => {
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
})
