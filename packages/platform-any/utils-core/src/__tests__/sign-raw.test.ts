import { describe, expect, it } from 'vitest'

import * as signRaw from '../sign-raw'
import { buildSignV2Raw, MINIAPP_SIGN_UA, splitPathAndQuery, stripApiPrefix } from '../sign-raw'

/**
 * v1 的扁平化 `buildSignRaw` 已随 server legacy（Round12 C3）删除 —— 这里守住「不再回来」，
 * 并保留仍被 server / 小程序消费的路径预处理与 native 固定 UA 段断言。
 */
describe('v1 buildSignRaw 已删除', () => {
  it('模块不再导出 buildSignRaw（生产 / 测试均无消费者）', () => {
    expect(Object.hasOwn(signRaw, 'buildSignRaw')).toBe(false)
  })
})

describe('路径预处理', () => {
  it('splitPathAndQuery 保留 query 原文（无解码/重编码）', () => {
    expect(splitPathAndQuery('/system/log?page=1&keyword=%E4%B8%AD')).toEqual({
      path: '/system/log',
      query: 'page=1&keyword=%E4%B8%AD',
    })
    expect(splitPathAndQuery('/system/user/me')).toEqual({ path: '/system/user/me' })
    expect(splitPathAndQuery('/system/log?')).toEqual({ path: '/system/log', query: '' })
  })

  it('stripApiPrefix 与服务端旧正则同口径', () => {
    expect(stripApiPrefix('/w/v1/system/user/me', 'w', 1)).toBe('/system/user/me')
    expect(stripApiPrefix('/w/v1', 'w', 1)).toBe('/')
    expect(stripApiPrefix('/other/path', 'w', 1)).toBe('/other/path')
  })
})

/**
 * 小程序签名通道的固定 UA 段：wx.request 的 UA 与 wx.getRendererUserAgent() 不保证一致，
 * 双端必须用同一常量进 raw —— 这个字符串一旦漂移，服务端算出的签名与小程序的会分叉。
 * v2 canonical 把 `ua` 作为第 10 字段（与 v1 不同，不是 `ua=...` 尾巴）。
 */
describe('miniapp 签名 UA 固定段（MINIAPP_SIGN_UA）', () => {
  it('是固定值，且作为 v2 canonical 的 ua 字段原样进入原文', () => {
    expect(MINIAPP_SIGN_UA).toBe('walnut-miniapp')
    const raw = buildSignV2Raw({
      method: 'POST',
      path: '/auth/wechat/status',
      bodySha256Hex: '0'.repeat(64),
      timestamp: 1767225600123,
      nonce: '0123456789abcdef0123456789abcdef',
      kid: 'e0',
      ua: MINIAPP_SIGN_UA,
    })
    // 长度前缀：`14:walnut-miniapp`（UTF-8 字节数 14）
    expect(raw).toContain('14:walnut-miniapp\n')
    expect(raw.endsWith('14:walnut-miniapp\n')).toBe(true)
  })
})

describe('native 签名 UA 固定段（K7c：miniapp / mobile-app 共用）', () => {
  it('没有 admin-mobile 专用常量；两端都使用同一个固定 UA', () => {
    expect(Object.hasOwn(signRaw, 'ADMIN_MOBILE_SIGN_UA')).toBe(false)
    expect(MINIAPP_SIGN_UA).toBe('walnut-miniapp')
  })
})
