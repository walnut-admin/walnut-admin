import { describe, expect, it } from 'vitest'
import {
  buildSignRaw,
  MINIAPP_SIGN_UA,
  normalizeRequestTarget,
  normalizeSignBody,
  splitPathAndQuery,
  stripApiPrefix,
} from './sign-raw'

const TIMESTAMP = 1_760_000_000_000
const NONCE = 'a'.repeat(32)

describe('签名原文（与服务端 SignGuard 同口径）', () => {
  it('逐字节拼接：METHOD|path?query|扁平 body 排序|timestamp|nonce|ua', () => {
    const raw = buildSignRaw({
      method: 'post',
      path: '/system/user/me',
      query: 'b=2&a=1',
      body: { b: { d: 4, c: 3 }, a: 1 },
      timestamp: TIMESTAMP,
      nonce: NONCE,
      ua: MINIAPP_SIGN_UA,
    })

    expect(raw).toBe(
      [
        'POST',
        '/system/user/me?b=2&a=1',
        'a=1&b.c=3&b.d=4',
        `timestamp=${TIMESTAMP}`,
        `nonce=${NONCE}`,
        `ua=${MINIAPP_SIGN_UA}`,
      ].join('|'),
    )
  })

  it('无 query 时不出现 ?；空 path 回落 /', () => {
    expect(
      buildSignRaw({
        method: 'GET',
        path: '',
        body: undefined,
        timestamp: 1,
        nonce: 'b'.repeat(32),
        ua: 'ua',
      }),
    ).toBe(`GET|/||timestamp=1|nonce=${'b'.repeat(32)}|ua=ua`)
  })

  it('query 为空串时保留尾随问号语义（与服务端 splitPathAndQuery 一致）', () => {
    expect(
      buildSignRaw({
        method: 'GET',
        path: '/x',
        query: '',
        timestamp: 1,
        nonce: NONCE,
        ua: MINIAPP_SIGN_UA,
      }),
    ).toBe(`GET|/x?||timestamp=1|nonce=${NONCE}|ua=${MINIAPP_SIGN_UA}`)
  })

  it('query 原文不重新编码：中文 / 保留字符按字节保留', () => {
    const raw = buildSignRaw({
      method: 'GET',
      path: '/x',
      query: 'name=%E4%B8%AD%E6%96%87&q=a b+c',
      timestamp: 1,
      nonce: NONCE,
      ua: MINIAPP_SIGN_UA,
    })
    expect(raw.split('|')[1]).toBe('/x?name=%E4%B8%AD%E6%96%87&q=a b+c')
  })
})

describe('splitPathAndQuery / stripApiPrefix', () => {
  it('拆分 path 与 query（不做解码）；无 ? 时 query 为 undefined；尾随 ? 保留空串', () => {
    expect(splitPathAndQuery('/a/b?x=1&y=2')).toEqual({ path: '/a/b', query: 'x=1&y=2' })
    expect(splitPathAndQuery('/a/b')).toEqual({ path: '/a/b' })
    expect(splitPathAndQuery('/a/b?')).toEqual({ path: '/a/b', query: '' })
  })

  it('剥离 /{apiPrefix}/v{version} 前缀；前缀根路径回落 /', () => {
    expect(stripApiPrefix('/api/v1/auth/wechat/status', 'api', '1')).toBe('/auth/wechat/status')
    expect(stripApiPrefix('/api/v1', 'api', '1')).toBe('/')
    expect(stripApiPrefix('/other/path', 'api', '1')).toBe('/other/path')
  })

  it('服务端流程（剥前缀 → 拆 path/query）与客户端业务路由得到同一 raw', () => {
    const serverUrl = '/api/v1/system/user/me?b=2&a=1'
    const serverParts = splitPathAndQuery(stripApiPrefix(serverUrl, 'api', '1'))
    const serverRaw = buildSignRaw({
      method: 'POST',
      path: serverParts.path,
      ...(serverParts.query === undefined ? {} : { query: serverParts.query }),
      body: { b: { d: 4, c: 3 }, a: 1 },
      timestamp: TIMESTAMP,
      nonce: NONCE,
      ua: MINIAPP_SIGN_UA,
    })

    const clientRaw = buildSignRaw({
      method: 'POST',
      path: '/system/user/me',
      query: 'b=2&a=1',
      body: { b: { d: 4, c: 3 }, a: 1 },
      timestamp: TIMESTAMP,
      nonce: NONCE,
      ua: MINIAPP_SIGN_UA,
    })

    expect(serverParts).toEqual({ path: '/system/user/me', query: 'b=2&a=1' })
    expect(clientRaw).toBe(serverRaw)
  })
})

describe('normalizeRequestTarget', () => {
  it('path 自带 query 时拆开；显式 query 与 path query 合并', () => {
    expect(normalizeRequestTarget({ path: '/x?b=2&a=1' })).toEqual({
      path: '/x',
      query: 'b=2&a=1',
    })
    expect(normalizeRequestTarget({ path: '/x', query: 'a=1' })).toEqual({
      path: '/x',
      query: 'a=1',
    })
    expect(normalizeRequestTarget({ path: '/x?b=2', query: 'a=1' })).toEqual({
      path: '/x',
      query: 'b=2&a=1',
    })
  })

  it('无 query / 空 path / 空 query 的边界', () => {
    expect(normalizeRequestTarget({ path: '/x' })).toEqual({ path: '/x' })
    expect(normalizeRequestTarget({ path: '' })).toEqual({ path: '/' })
    expect(normalizeRequestTarget({ path: '/x?' })).toEqual({ path: '/x', query: '' })
    expect(normalizeRequestTarget({ path: '/x', query: '' })).toEqual({ path: '/x', query: '' })
  })
})

describe('normalizeSignBody', () => {
  it('json 字符串解析为对象；非 json 字符串保留原值；非 json 体原样返回', () => {
    const body = { a: 1 }
    expect(normalizeSignBody(body)).toEqual(body)
    expect(normalizeSignBody(undefined)).toBeUndefined()
    expect(normalizeSignBody('{"a":1,"b":"中文"}')).toEqual({ a: 1, b: '中文' })
    expect(normalizeSignBody('[1,2,3]')).toEqual([1, 2, 3])
    expect(normalizeSignBody('not-json')).toBe('not-json')
    expect(normalizeSignBody('"quoted"')).toBe('quoted')
    const date = new Date('2026-01-01T00:00:00.000Z')
    expect(normalizeSignBody(date)).toBe(date)
  })

  it('对象 / 数组按 wire JSON 往返归一：undefined 丢弃、NaN→null、Date→ISO、toJSON 生效', () => {
    expect(normalizeSignBody({ a: 1, opt: undefined })).toEqual({ a: 1 })
    expect(Object.keys(normalizeSignBody({ a: 1, opt: undefined }) as object)).toEqual(['a'])
    expect(normalizeSignBody({ a: Number.NaN, b: Number.POSITIVE_INFINITY, c: -0 })).toEqual({
      a: null,
      b: null,
      c: 0,
    })
    expect(normalizeSignBody({ at: new Date('2026-01-01T00:00:00.000Z') })).toEqual({
      at: '2026-01-01T00:00:00.000Z',
    })
    expect(
      normalizeSignBody({
        toJSON: () => ({ shortened: true }),
        a: 1,
      }),
    ).toEqual({ shortened: true })
    expect(normalizeSignBody([1, undefined, Number.NaN])).toEqual([1, null, null])
  })
})
