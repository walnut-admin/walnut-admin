import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  isSignGuardNonce,
  parseSignGuardTimestamp,
  readSignGuardHeader,
  resolveSignBusinessPath,
  resolveSignGuardBody,
  resolveSignRequestTarget,
} from '../sign-request-normalizer'

/**
 * 请求归一回归：v1 / v2 / v3 / v3-pre 共用 header / 路径 / wire body 口径；
 * 失败只返回 reason，由 verifier 各自映射错误码（v2 → 40112，v3 → 40126 body_invalid）。
 */

const configService = {
  get: (key: string) => {
    if (key === 'app.api.prefix') return 'w'
    if (key === 'app.api.version') return 1
    return undefined
  },
} as never

function request(overrides: Record<string, unknown> = {}): IWalnutAdminExpressRequest {
  return {
    method: 'POST',
    url: '/w/v1/system/user/lock/read',
    headers: {},
    ...overrides,
  } as unknown as IWalnutAdminExpressRequest
}

const EMPTY_SHA256 = createHash('sha256').update(Buffer.alloc(0)).digest('hex')

describe('sign-request-normalizer：header / 业务路径', () => {
  it('readSignGuardHeader：字符串 / 数组首项 / 空串与缺失统一 undefined', () => {
    const req = request({
      headers: {
        'x-sign': 'abc',
        'x-nonce': ['first', 'second'],
        'x-timestamp': '',
        'user-agent': [],
      },
    })
    expect(readSignGuardHeader(req, 'x-sign')).toBe('abc')
    expect(readSignGuardHeader(req, 'x-nonce')).toBe('first')
    expect(readSignGuardHeader(req, 'x-timestamp')).toBeUndefined()
    expect(readSignGuardHeader(req, 'user-agent')).toBeUndefined()
    expect(readSignGuardHeader(req, 'x-absent')).toBeUndefined()
  })

  it('resolveSignRequestTarget：剥离 /{prefix}/v{version}，保留 query 原文（含尾随 ?）', () => {
    expect(
      resolveSignRequestTarget(request({ url: '/w/v1/system/user/lock/read' }), configService),
    ).toEqual({
      path: '/system/user/lock/read',
    })
    expect(
      resolveSignRequestTarget(request({ url: '/w/v1/auth/keys?a=1&b=%E4%B8%AD' }), configService),
    ).toEqual({ path: '/auth/keys', query: 'a=1&b=%E4%B8%AD' })
    expect(resolveSignRequestTarget(request({ url: '/w/v1/auth/keys?' }), configService)).toEqual({
      path: '/auth/keys',
      query: '',
    })
    expect(resolveSignBusinessPath(request({ url: '/w/v1/' }), configService)).toBe('/')
  })
})

describe('sign-request-normalizer：wire body 归一（v2 / v3 共用）', () => {
  it('无 body（无 rawBody、无声明）→ 空字节 hash + 空 content-type', () => {
    expect(resolveSignGuardBody(request())).toEqual({
      ok: true,
      bodySha256Hex: EMPTY_SHA256,
      contentType: '',
    })
  })

  it('空 rawBody 即使带 content-length 也按空 body 处理（与既有语义一致）', () => {
    expect(
      resolveSignGuardBody(
        request({ rawBody: Buffer.alloc(0), headers: { 'content-length': '10' } }),
      ),
    ).toEqual({ ok: true, bodySha256Hex: EMPTY_SHA256, contentType: '' })
  })

  it('非空 JSON：按实际 wire 字节 hash（不重新 stringify），content-type 归一 application/json', () => {
    const rawBody = Buffer.from('{ "a": 1 }', 'utf8')
    const expected = createHash('sha256').update(rawBody).digest('hex')
    expect(
      resolveSignGuardBody(
        request({ rawBody, headers: { 'content-type': 'Application/JSON; charset=utf-8' } }),
      ),
    ).toEqual({ ok: true, bodySha256Hex: expected, contentType: 'application/json' })
  })

  it('非空但非 JSON → unsupported_content_type（v2 自己记日志并 40112；v3 映射 40126）', () => {
    expect(
      resolveSignGuardBody(
        request({
          rawBody: Buffer.from('hello', 'utf8'),
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        }),
      ),
    ).toEqual({
      ok: false,
      reason: 'unsupported_content_type',
      normalizedContentType: 'text/plain',
    })
    expect(resolveSignGuardBody(request({ rawBody: Buffer.from('hello', 'utf8') }))).toEqual({
      ok: false,
      reason: 'unsupported_content_type',
      normalizedContentType: '',
    })
  })

  it('声明了 body（content-length > 0 / transfer-encoding）但 rawBody 缺失 → raw_body_unavailable', () => {
    expect(resolveSignGuardBody(request({ headers: { 'content-length': '7' } }))).toEqual({
      ok: false,
      reason: 'raw_body_unavailable',
    })
    expect(resolveSignGuardBody(request({ headers: { 'transfer-encoding': 'chunked' } }))).toEqual({
      ok: false,
      reason: 'raw_body_unavailable',
    })
    // content-length 非数字 / 0 不视作声明了 body
    expect(resolveSignGuardBody(request({ headers: { 'content-length': 'oops' } }))).toEqual({
      ok: true,
      bodySha256Hex: EMPTY_SHA256,
      contentType: '',
    })
  })
})

describe('sign-request-normalizer：timestamp / nonce 形态', () => {
  it('parseSignGuardTimestamp：有限数字 → 毫秒；非法 → null', () => {
    expect(parseSignGuardTimestamp('1800000000000')).toBe(1_800_000_000_000)
    expect(parseSignGuardTimestamp('not-a-number')).toBeNull()
    expect(parseSignGuardTimestamp('Infinity')).toBeNull()
  })

  it('isSignGuardNonce：32 位十六进制（大小写不敏感），其余拒绝', () => {
    expect(isSignGuardNonce('a1b2c3d4e5f60718a1b2c3d4e5f60718')).toBe(true)
    expect(isSignGuardNonce('A1B2C3D4E5F60718A1B2C3D4E5F60718')).toBe(true)
    expect(isSignGuardNonce('a1b2c3d4e5f60718a1b2c3d4e5f6071')).toBe(false)
    expect(isSignGuardNonce('z1b2c3d4e5f60718a1b2c3d4e5f60718')).toBe(false)
  })
})
