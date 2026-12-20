import { Buffer } from 'node:buffer'
import {
  createHash,
  generateKeyPairSync,
  sign as nodeSign,
  verify as nodeVerify,
} from 'node:crypto'

import * as utilsSignRaw from '@walnut/utils/sign-raw'
import { describe, expect, it } from 'vitest'

import type { SignV3RawParts } from './protocol'
import {
  buildSessionKeyPopRaw,
  buildSignV3Raw,
  buildSignV3RequestHeaders,
  formatSignV3Envelope,
  isSignV3Kid,
  isSignV3Nonce,
  isSignV3Sid,
  isSignV3Signature,
  isSignV3TimestampInWindow,
  parseSessionKeyPopRaw,
  parseSignV3Envelope,
  parseSignV3Timestamp,
  prepareSignV3Request,
  readSignHeader,
  sessionKeyFingerprint,
  sessionKeyKidForSpki,
} from './protocol'

/**
 * v3 协议 golden vectors（Round12）：期望值由独立脚本（logs/gen-v3-vectors.ts，node:crypto +
 * Buffer.byteLength）复算，不 import 本包实现；覆盖空 body / GET+query / JSON body / unicode /
 * native+ticket / 超长字段 / PoP register+rotate。任一 canonical 字节变化都会让这组向量变红。
 */

const TIMESTAMP = 1767225600123
const NONCE = '0123456789abcdef0123456789abcdef'
const KID = 'sk1-AbCdEfGhIjKlMnOp'
const SID = '0123456789abcdef0123456789abcdef'
const SID2 = 'fedcba9876543210fedcba9876543210'
const ADMIN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const EMPTY_BODY_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const JSON_BODY_TEXT =
  '{"name":"菜单","parentId":null,"meta":{"title":"标题","order":1,"hidden":false}}'
const JSON_BODY_HASH = 'd11a30d0ce45ac126e11f6d1dd87b0acc620e79340dfa6d13a9d49e76458b3c4'
/** 固定 P-256 SPKI（base64url；仅测试向量用，非任何生产密钥） */
const SPKI_BASE64URL =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEZ3UwcUf-laWp_bNxUYgw2uleKjLPtmcV0zq-2hjkdTS4WUOnCarOCW4lJyWXnVGZ8oapt-PzcC1CQi5evfga3g'
const SPKI_FP = '88fe81774c5611b48365f4c3faebd4db0707f8f9f22f46a37dbd39685386daf0'
const SPKI_KID = 'sk1-iP6Bd0xWEbSDZfTD'

const V3_GET_NO_BODY_RAW = [
  'v3',
  '3:GET',
  '15:/system/user/me',
  '0:',
  '0:',
  `64:${EMPTY_BODY_HASH}`,
  '13:1767225600123',
  `32:${NONCE}`,
  `20:${KID}`,
  `32:${SID}`,
  '0:',
  `111:${ADMIN_UA}`,
  '',
].join('\n')

const V3_GET_QUERY_TICKET_RAW = [
  'v3',
  '3:GET',
  '11:/system/log',
  '69:page=1&pageSize=10&keyword=%E4%B8%AD%E6%96%87%20%E5%80%BC%2B%26%3F%3D',
  '0:',
  `64:${EMPTY_BODY_HASH}`,
  '13:1767225600123',
  `32:${NONCE}`,
  `20:${KID}`,
  `32:${SID}`,
  '35:st_0123456789abcdef0123456789abcdef',
  `111:${ADMIN_UA}`,
  '',
].join('\n')

const V3_POST_JSON_RAW = [
  'v3',
  '4:POST',
  '12:/system/menu',
  '0:',
  '16:application/json',
  `64:${JSON_BODY_HASH}`,
  '13:1767225600123',
  `32:${NONCE}`,
  `20:${KID}`,
  `32:${SID}`,
  '0:',
  `111:${ADMIN_UA}`,
  '',
].join('\n')

const V3_UNICODE_PATH_QUERY_RAW = [
  'v3',
  '3:GET',
  '14:/系统/日志',
  '37:keyword=%E4%B8%AD%E6%96%87&名称=值',
  '0:',
  `64:${EMPTY_BODY_HASH}`,
  '13:1767225600123',
  `32:${NONCE}`,
  `20:${KID}`,
  `32:${SID2}`,
  '0:',
  '23:浏览器 UA/1.0 中文',
  '',
].join('\n')

const V3_NATIVE_TICKET_RAW = [
  'v3',
  '6:DELETE',
  '17:/auth/session-key',
  '0:',
  '0:',
  `64:${EMPTY_BODY_HASH}`,
  '13:1767225600123',
  `32:${NONCE}`,
  `20:${KID}`,
  `32:${SID}`,
  '20:st_ticket_中文_001',
  '14:walnut-miniapp',
  '',
].join('\n')

const POP_REGISTER_RAW = [
  'walnut-session-key-pop-v1',
  '8:register',
  `32:${SID}`,
  '6:u_1001',
  '35:d1_0123456789abcdef0123456789abcdef',
  `20:${KID}`,
  '5:ES256',
  `64:${SPKI_FP}`,
  '0:',
  '35:sc_0123456789abcdef0123456789abcdef',
  `43:${'A'.repeat(43)}`,
  '13:1767225600123',
  '13:1767225720123',
  '',
].join('\n')

const POP_ROTATE_RAW = [
  'walnut-session-key-pop-v1',
  '6:rotate',
  `32:${SID}`,
  '11:用户/1001',
  '35:d1_0123456789abcdef0123456789abcdef',
  '20:sk1-ZyXwVuTsRqPoNmLk',
  '5:ES256',
  `64:${SPKI_FP}`,
  `20:${KID}`,
  '35:sc_fedcba9876543210fedcba9876543210',
  `43:${'B'.repeat(43)}`,
  '13:1767225600123',
  '13:1767225720123',
  '',
].join('\n')

/** 测试内独立 oracle（Buffer.byteLength 计长度；不调用被测 builder）。 */
function independentV3Raw(parts: {
  method: string
  path: string
  query?: string
  contentType?: string
  bodySha256Hex: string
  timestamp: number | string
  nonce: string
  kid: string
  sid: string
  ticketId?: string
  ua: string
}): string {
  const fields = [
    parts.method.toUpperCase(),
    parts.path || '/',
    parts.query ?? '',
    parts.contentType ?? '',
    parts.bodySha256Hex,
    String(parts.timestamp),
    parts.nonce,
    parts.kid,
    parts.sid,
    parts.ticketId ?? '',
    parts.ua,
  ]
  return `${['v3', ...fields.map((field) => `${Buffer.byteLength(field, 'utf8')}:${field}`)].join('\n')}\n`
}

function sha256HexOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

const baseParts = {
  method: 'GET',
  path: '/system/user/me',
  bodySha256Hex: EMPTY_BODY_HASH,
  timestamp: TIMESTAMP,
  nonce: NONCE,
  kid: KID,
  sid: SID,
  ua: ADMIN_UA,
}

describe('sign v3 canonical golden vectors', () => {
  it('empty body GET (no query / no ticket): byte-exact golden', () => {
    expect(buildSignV3Raw(baseParts)).toBe(V3_GET_NO_BODY_RAW)
  })

  it('get + query + X-Sign-Ticket: byte-exact golden', () => {
    expect(
      buildSignV3Raw({
        ...baseParts,
        path: '/system/log',
        query: 'page=1&pageSize=10&keyword=%E4%B8%AD%E6%96%87%20%E5%80%BC%2B%26%3F%3D',
        ticketId: 'st_0123456789abcdef0123456789abcdef',
      }),
    ).toBe(V3_GET_QUERY_TICKET_RAW)
  })

  it('post JSON body: content-type normalizes (case + params), body hash is wire bytes SHA-256', () => {
    expect(
      buildSignV3Raw({
        ...baseParts,
        method: 'post',
        path: '/system/menu',
        contentType: 'application/json; charset=utf-8',
        bodySha256Hex: JSON_BODY_HASH,
      }),
    ).toBe(V3_POST_JSON_RAW)
    expect(sha256HexOf(JSON_BODY_TEXT)).toBe(JSON_BODY_HASH)
  })

  it('unicode path / query / UA + string timestamp + sid is length-prefixed by UTF-8 bytes', () => {
    expect(
      buildSignV3Raw({
        ...baseParts,
        path: '/系统/日志',
        query: 'keyword=%E4%B8%AD%E6%96%87&名称=值',
        timestamp: String(TIMESTAMP),
        sid: SID2,
        ua: '浏览器 UA/1.0 中文',
      }),
    ).toBe(V3_UNICODE_PATH_QUERY_RAW)
  })

  it('native fixed UA + unicode ticketId: byte-exact golden', () => {
    expect(
      buildSignV3Raw({
        ...baseParts,
        method: 'DELETE',
        path: '/auth/session-key',
        ticketId: 'st_ticket_中文_001',
        ua: 'walnut-miniapp',
      }),
    ).toBe(V3_NATIVE_TICKET_RAW)
  })

  it('empty / omitted query, contentType, ticketId and number/string timestamp are equivalent', () => {
    const omitted = buildSignV3Raw(baseParts)
    const empty = buildSignV3Raw({
      ...baseParts,
      query: '',
      contentType: '',
      ticketId: '',
      timestamp: String(TIMESTAMP),
    })
    expect(empty).toBe(omitted)
    expect(empty).toBe(V3_GET_NO_BODY_RAW)
  })

  it('very long query / unicode UA: UTF-8 prefix lengths stay exact', () => {
    const query = `keyword=${'a'.repeat(1024)}&note=${'中'.repeat(40)}`
    const raw = buildSignV3Raw({ ...baseParts, path: '/system/log', query })
    expect(raw).toBe(independentV3Raw({ ...baseParts, path: '/system/log', query }))
    // 1024 a + 40 中(3B) + 'keyword=' / '&note=' → 1158 UTF-8 字节
    expect(raw).toContain(`\n1158:${query}\n`)
    expect(raw).toBe(
      buildSignV3Raw({ ...baseParts, path: '/system/log', query, timestamp: String(TIMESTAMP) }),
    )
  })

  it('changing any canonical field changes the raw (sid included)', () => {
    const raw = buildSignV3Raw(baseParts)
    const mutations: Array<Partial<SignV3RawParts>> = [
      { method: 'POST' },
      { path: '/system/user/me2' },
      { query: 'a=1' },
      { contentType: 'application/json' },
      { bodySha256Hex: JSON_BODY_HASH },
      { timestamp: TIMESTAMP + 1 },
      { nonce: 'f'.repeat(32) },
      { kid: 'sk1-ZyXwVuTsRqPoNmLk' },
      { sid: SID2 },
      { ticketId: 'st_x' },
      { ua: 'walnut-miniapp' },
    ]
    for (const mutation of mutations) {
      expect(buildSignV3Raw({ ...baseParts, ...mutation }), JSON.stringify(mutation)).not.toBe(raw)
    }
  })

  it('appends a trailing LF after the last field and has no CR', () => {
    const raw = buildSignV3Raw(baseParts)
    expect(raw.endsWith('\n')).toBe(true)
    expect(raw.endsWith('\n\n')).toBe(false)
    expect(raw.includes('\r')).toBe(false)
    expect(raw.split('\n')).toHaveLength(13) // v3 + 11 字段 + join 后末尾空串
  })

  it('rejects malformed field shapes (body hash / kid / sid / nonce / timestamp)', () => {
    expect(() => buildSignV3Raw({ ...baseParts, bodySha256Hex: 'A'.repeat(64) })).toThrow(
      RangeError,
    )
    expect(() => buildSignV3Raw({ ...baseParts, bodySha256Hex: '' })).toThrow(RangeError)
    expect(() => buildSignV3Raw({ ...baseParts, kid: 'e123' })).toThrow(RangeError)
    expect(() => buildSignV3Raw({ ...baseParts, kid: 'sk1-short' })).toThrow(RangeError)
    expect(() => buildSignV3Raw({ ...baseParts, sid: '' })).toThrow(RangeError)
    expect(() => buildSignV3Raw({ ...baseParts, sid: SID.toUpperCase() })).toThrow(RangeError)
    expect(() => buildSignV3Raw({ ...baseParts, sid: 'abc' })).toThrow(RangeError)
    expect(() => buildSignV3Raw({ ...baseParts, nonce: 'a'.repeat(31) })).toThrow(RangeError)
    expect(() => buildSignV3Raw({ ...baseParts, nonce: 'g'.repeat(32) })).toThrow(RangeError)
    expect(() => buildSignV3Raw({ ...baseParts, timestamp: -1 })).toThrow(RangeError)
    expect(() => buildSignV3Raw({ ...baseParts, timestamp: 1.5 })).toThrow(RangeError)
    expect(() => buildSignV3Raw({ ...baseParts, timestamp: '0123' })).toThrow(RangeError)
    expect(() => buildSignV3Raw({ ...baseParts, timestamp: '1e3' })).toThrow(RangeError)
    expect(() => buildSignV3Raw({ ...baseParts, timestamp: 'abc' })).toThrow(RangeError)
    expect(() => buildSignV3Raw({ ...baseParts, timestamp: Number.NaN })).toThrow(RangeError)
  })

  it('uppercases method and falls back empty path to /', () => {
    const raw = buildSignV3Raw({ ...baseParts, method: 'get', path: '' })
    expect(raw.split('\n').slice(1, 3)).toEqual(['3:GET', '1:/'])
  })
})

describe('v2 canonical stays unchanged (v3 is additive only)', () => {
  it('v2 golden vector (10 fields, no sid) is unchanged', () => {
    const v2Fields = [
      'GET',
      '/system/log',
      'page=1&pageSize=10',
      '',
      EMPTY_BODY_HASH,
      String(TIMESTAMP),
      NONCE,
      'e2046',
      '',
      ADMIN_UA,
    ]
    const expected = `${[
      'v2',
      ...v2Fields.map((field) => `${Buffer.byteLength(field, 'utf8')}:${field}`),
    ].join('\n')}\n`
    expect(
      utilsSignRaw.buildSignV2Raw({
        method: 'GET',
        path: '/system/log',
        query: 'page=1&pageSize=10',
        bodySha256Hex: EMPTY_BODY_HASH,
        timestamp: TIMESTAMP,
        nonce: NONCE,
        kid: 'e2046',
        ua: ADMIN_UA,
      }),
    ).toBe(expected)
    // v3 的 canonical 多一个 sid 字段，绝不与 v2 混用
    expect(buildSignV3Raw(baseParts)).not.toContain('v2')
    expect(
      utilsSignRaw.buildSignV2Raw({
        method: 'GET',
        path: '/system/user/me',
        bodySha256Hex: EMPTY_BODY_HASH,
        timestamp: TIMESTAMP,
        nonce: NONCE,
        kid: 'e2046',
        ua: ADMIN_UA,
      }),
    ).not.toBe(buildSignV3Raw(baseParts))
  })

  it('v2 and v3 envelopes are isolated in both directions', () => {
    const v2Kid = 'e2046'
    const v2Hmac = 'a'.repeat(64)
    const sig = 'A'.repeat(86)
    const v2Envelope = utilsSignRaw.formatSignV2Envelope(v2Kid, v2Hmac)
    const v3Envelope = formatSignV3Envelope(KID, sig)
    expect(utilsSignRaw.parseSignV2Envelope(v3Envelope)).toBeNull()
    expect(parseSignV3Envelope(v2Envelope)).toBeNull()
    expect(parseSignV3Envelope(`v2.${KID}.${sig}`)).toBeNull()
    expect(utilsSignRaw.parseSignV2Envelope(v2Envelope)).toEqual({
      kid: v2Kid,
      epoch: 2046,
      hmac: v2Hmac,
    })
    expect(parseSignV3Envelope(v3Envelope)).toEqual({ kid: KID, signature: sig })
  })
})

describe('sign v3 envelope parse/format', () => {
  const signature = 'A'.repeat(86)

  it('round-trips the strict v3 envelope', () => {
    const value = formatSignV3Envelope(KID, signature)
    expect(value).toBe(`v3.${KID}.${signature}`)
    expect(parseSignV3Envelope(value)).toEqual({ kid: KID, signature })
  })

  it('rejects padding / length / charset / extra-segment / whitespace variants', () => {
    const bad = [
      '',
      'v3',
      `v3.${KID}`,
      `v3.${KID}.`,
      `v3..${signature}`,
      `v3.${KID}.${signature}=`, // padding
      `v3.${KID}.${signature}==`,
      `v3.${KID}.${signature}.x`, // extra segment
      `v3.${KID}.${signature} `, // trailing space
      ` v3.${KID}.${signature}`, // leading space
      `v3.${KID}.${signature.slice(0, 85)}`, // short sig
      `v3.${KID}.${signature}A`, // long sig
      `v3.${KID}.${signature.replace('A', '+')}`, // + not base64url
      `v3.${KID}.${signature.replace('A', '/')}`, // / not base64url
      `v3.${KID}.${signature.replace('A', ' ')}`,
      `v3.${KID.replace('sk1-', 'SK1-')}.${signature}`, // sk1 prefix must be lowercase
      `V3.${KID}.${signature}`,
      `v2.${KID}.${signature}`,
      `v3.${KID.slice(0, 19)}.${signature}`, // 15-char kid
      `v3.${KID}A.${signature}`, // 17-char kid
      `v3.${KID.slice(4)}.${signature}`, // no sk1- prefix
    ]
    for (const value of bad) expect(parseSignV3Envelope(value), value).toBeNull()
  })

  it('format rejects invalid kid / signature with RangeError', () => {
    expect(() => formatSignV3Envelope('e2046', signature)).toThrow(RangeError)
    expect(() => formatSignV3Envelope(KID, `${signature}=`)).toThrow(RangeError)
    expect(() => formatSignV3Envelope(KID, signature.slice(1))).toThrow(RangeError)
    expect(() => formatSignV3Envelope(KID, `${signature.slice(0, 85)}+`)).toThrow(RangeError)
  })

  it('exposes shape guards (kid / signature / nonce / sid)', () => {
    expect(isSignV3Kid(KID)).toBe(true)
    expect(isSignV3Kid('e2046')).toBe(false)
    expect(isSignV3Signature(signature)).toBe(true)
    expect(isSignV3Signature(`${signature}=`)).toBe(false)
    expect(isSignV3Nonce(NONCE)).toBe(true)
    expect(isSignV3Nonce('A'.repeat(32))).toBe(false)
    expect(isSignV3Sid(SID)).toBe(true)
    expect(isSignV3Sid('A'.repeat(32))).toBe(false)
    expect(isSignV3Sid('')).toBe(false)
  })
})

describe('sign v3 timestamp window / header parsing', () => {
  it('parseSignV3Timestamp accepts canonical decimal integers only', () => {
    expect(parseSignV3Timestamp('1767225600123')).toBe(TIMESTAMP)
    expect(parseSignV3Timestamp('0')).toBe(0)
    for (const value of [
      '',
      ' 1767225600123',
      '1767225600123 ',
      '+1767225600123',
      '-1',
      '1.0',
      '1e3',
      '01767225600123',
      '9007199254740993',
      'abc',
      undefined,
      null,
    ]) {
      expect(parseSignV3Timestamp(value), String(value)).toBeNull()
    }
  })

  it('window is inclusive: past 120s / future 60s', () => {
    expect(isSignV3TimestampInWindow(TIMESTAMP, TIMESTAMP)).toBe(true)
    expect(isSignV3TimestampInWindow(TIMESTAMP, TIMESTAMP + 120_000)).toBe(true)
    expect(isSignV3TimestampInWindow(TIMESTAMP, TIMESTAMP + 120_001)).toBe(false)
    expect(isSignV3TimestampInWindow(TIMESTAMP, TIMESTAMP - 60_000)).toBe(true)
    expect(isSignV3TimestampInWindow(TIMESTAMP, TIMESTAMP - 60_001)).toBe(false)
    expect(isSignV3TimestampInWindow(Number.NaN, TIMESTAMP)).toBe(false)
    expect(isSignV3TimestampInWindow(TIMESTAMP, Number.POSITIVE_INFINITY)).toBe(false)
    expect(isSignV3TimestampInWindow(TIMESTAMP, TIMESTAMP + 120_000, 60_000, 30_000)).toBe(false)
    expect(isSignV3TimestampInWindow(TIMESTAMP, TIMESTAMP + 60_000, 60_000, 30_000)).toBe(true)
  })

  it('readSignHeader is case-insensitive and tolerates repeated (string[]) headers', () => {
    expect(readSignHeader({ 'Content-Type': 'application/json' }, 'content-type')).toBe(
      'application/json',
    )
    expect(readSignHeader({ 'x-sign-ticket': 'st_1' }, 'X-Sign-Ticket')).toBe('st_1')
    expect(readSignHeader({ 'X-Sign-Ticket': ['st_a', 'st_b'] }, 'x-sign-ticket')).toBe('st_a')
    expect(readSignHeader({}, 'x-sign-ticket')).toBeUndefined()
    expect(readSignHeader(undefined, 'x-sign-ticket')).toBeUndefined()
    expect(readSignHeader({ 'X-Sign-Ticket': [] }, 'x-sign-ticket')).toBeUndefined()
  })
})

describe('prepareSignV3Request (shared client/server normalization)', () => {
  const context = { timestamp: TIMESTAMP, nonce: NONCE, kid: KID, sid: SID }

  it('normalizes JSON body exactly like the wire (object → JSON.stringify → sha256); matches golden', () => {
    const prepared = prepareSignV3Request(
      {
        method: 'POST',
        path: '/system/menu',
        body: JSON.parse(JSON_BODY_TEXT) as unknown,
        headers: { 'content-type': 'Application/JSON; charset=UTF-8' },
      },
      context,
      ADMIN_UA,
    )
    expect(prepared.raw).toBe(V3_POST_JSON_RAW)
    expect(prepared.bodySha256Hex).toBe(JSON_BODY_HASH)
    expect(prepared.contentType).toBe('application/json')
    expect(prepared.ticketId).toBe('')
    expect(prepared.target).toEqual({ path: '/system/menu' })
    expect(prepared.headers).toEqual({
      'X-Sign-Version': '3',
      'X-Timestamp': String(TIMESTAMP),
      'X-Nonce': NONCE,
    })
  })

  it('applies JSON.stringify semantics (undefined dropped / NaN→null / Date→ISO) and hashes the final text', () => {
    const body = {
      d: new Date('2026-01-01T00:00:00.000Z'),
      n: Number.NaN,
      u: undefined,
      nested: { keep: true, drop: undefined },
    }
    const wireText = JSON.stringify(body)
    expect(wireText).toBe('{"d":"2026-01-01T00:00:00.000Z","n":null,"nested":{"keep":true}}')
    const bodyHash = sha256HexOf(wireText)

    const prepared = prepareSignV3Request(
      {
        method: 'post',
        path: '/system/menu',
        body,
        headers: { 'Content-Type': 'application/json' },
      },
      context,
      ADMIN_UA,
    )
    expect(prepared.contentType).toBe('application/json')
    expect(prepared.bodySha256Hex).toBe(bodyHash)
    expect(prepared.raw).toBe(
      independentV3Raw({
        method: 'POST',
        path: '/system/menu',
        contentType: 'application/json',
        bodySha256Hex: bodyHash,
        timestamp: TIMESTAMP,
        nonce: NONCE,
        kid: KID,
        sid: SID,
        ua: ADMIN_UA,
      }),
    )
  })

  it('prefers wireBody over body; empty/null wireBody means no body (empty hash / empty content-type)', () => {
    const wireText = '{"b":2}'
    const prepared = prepareSignV3Request(
      {
        method: 'POST',
        path: '/system/menu',
        body: { a: 1 },
        wireBody: wireText,
        headers: { 'content-type': 'application/json' },
      },
      context,
      ADMIN_UA,
    )
    expect(prepared.bodySha256Hex).toBe(sha256HexOf(wireText))
    expect(prepared.raw).toContain(`64:${sha256HexOf(wireText)}`)

    for (const wireBody of ['', null]) {
      const empty = prepareSignV3Request(
        {
          method: 'POST',
          path: '/system/menu',
          body: { a: 1 },
          wireBody,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        },
        context,
        ADMIN_UA,
      )
      expect(empty.bodySha256Hex).toBe(EMPTY_BODY_HASH)
      expect(empty.contentType).toBe('')
      expect(empty.raw).not.toContain('application/json')
    }
  })

  it('merges path-embedded ?query with explicit query and keeps wire text verbatim', () => {
    const prepared = prepareSignV3Request(
      {
        method: 'GET',
        path: '/system/log?page=1&keyword=%E4%B8%AD%E6%96%87',
        query: 'pageSize=10',
        headers: { 'content-type': 'application/json' },
      },
      context,
      'walnut-miniapp',
    )
    expect(prepared.target).toEqual({
      path: '/system/log',
      query: 'page=1&keyword=%E4%B8%AD%E6%96%87&pageSize=10',
    })
    expect(prepared.contentType).toBe('')
    expect(prepared.raw).toBe(
      independentV3Raw({
        method: 'GET',
        path: '/system/log',
        query: 'page=1&keyword=%E4%B8%AD%E6%96%87&pageSize=10',
        bodySha256Hex: EMPTY_BODY_HASH,
        timestamp: TIMESTAMP,
        nonce: NONCE,
        kid: KID,
        sid: SID,
        ua: 'walnut-miniapp',
      }),
    )
  })

  it('reads X-Sign-Ticket case-insensitively from the request headers (before signature)', () => {
    const prepared = prepareSignV3Request(
      {
        method: 'DELETE',
        path: '/auth/session-key',
        headers: { 'x-sign-ticket': 'st_0123456789abcdef0123456789abcdef' },
      },
      context,
      ADMIN_UA,
    )
    expect(prepared.ticketId).toBe('st_0123456789abcdef0123456789abcdef')
    expect(prepared.raw).toBe(
      independentV3Raw({
        method: 'DELETE',
        path: '/auth/session-key',
        bodySha256Hex: EMPTY_BODY_HASH,
        timestamp: TIMESTAMP,
        nonce: NONCE,
        kid: KID,
        sid: SID,
        ticketId: 'st_0123456789abcdef0123456789abcdef',
        ua: ADMIN_UA,
      }),
    )
  })

  it('rejects non-JSON / unsupported bodies and malformed context', () => {
    expect(() =>
      prepareSignV3Request(
        {
          method: 'POST',
          path: '/system/menu',
          wireBody: '{"a":1}',
          headers: { 'content-type': 'text/plain' },
        },
        context,
        ADMIN_UA,
      ),
    ).toThrow(/application\/json/)
    expect(() =>
      prepareSignV3Request(
        { method: 'POST', path: '/system/menu', body: new URLSearchParams('a=1') },
        context,
        ADMIN_UA,
      ),
    ).toThrow(/JSON or empty body only/)
    expect(() =>
      prepareSignV3Request(
        { method: 'POST', path: '/system/menu', body: 'not json' },
        context,
        ADMIN_UA,
      ),
    ).toThrow(/valid JSON text/)
    expect(() =>
      prepareSignV3Request({ method: 'GET', path: '/x' }, { ...context, sid: 'short' }, ADMIN_UA),
    ).toThrow(RangeError)
    expect(() =>
      prepareSignV3Request({ method: 'GET', path: '/x' }, { ...context, nonce: 'nope' }, ADMIN_UA),
    ).toThrow(RangeError)
    expect(() =>
      prepareSignV3Request({ method: 'GET', path: '/x' }, { ...context, kid: 'e1' }, ADMIN_UA),
    ).toThrow(RangeError)
    expect(() =>
      prepareSignV3Request(
        { method: 'GET', path: '/x' },
        { ...context, timestamp: Number.NaN },
        ADMIN_UA,
      ),
    ).toThrow(RangeError)
  })

  it('buildSignV3RequestHeaders adds X-Sign; rejects malformed signature', () => {
    const prepared = prepareSignV3Request(
      { method: 'GET', path: '/system/user/me' },
      context,
      ADMIN_UA,
    )
    const signature = 'A'.repeat(86)
    expect(buildSignV3RequestHeaders(prepared, signature)).toEqual({
      'X-Sign-Version': '3',
      'X-Sign': `v3.${KID}.${signature}`,
      'X-Timestamp': String(TIMESTAMP),
      'X-Nonce': NONCE,
    })
    expect(() => buildSignV3RequestHeaders(prepared, `${signature}=`)).toThrow(RangeError)
    expect(() => buildSignV3RequestHeaders(prepared, signature.slice(1))).toThrow(RangeError)
  })
})

describe('session key fingerprint / kid', () => {
  it('derives fp = sha256(SPKI DER) hex and kid = sk1- + base64url(hash[0..12]) (golden)', () => {
    const spkiBytes = Buffer.from(SPKI_BASE64URL, 'base64url')
    expect(createHash('sha256').update(spkiBytes).digest('hex')).toBe(SPKI_FP)
    expect(sessionKeyFingerprint(SPKI_BASE64URL)).toBe(SPKI_FP)
    expect(sessionKeyFingerprint(new Uint8Array(spkiBytes))).toBe(SPKI_FP)
    expect(sessionKeyKidForSpki(SPKI_BASE64URL)).toBe(SPKI_KID)
    expect(sessionKeyKidForSpki(new Uint8Array(spkiBytes))).toBe(SPKI_KID)
    expect(isSignV3Kid(SPKI_KID)).toBe(true)
    expect(SPKI_FP).toMatch(/^[0-9a-f]{64}$/)
    expect(SPKI_KID).toMatch(/^sk1-[\w-]{16}$/)
  })

  // 与 @walnut/crypto-sdk/p256 的 p256Fingerprint 同口径对拍（p256-crypto agent 提供的固定向量）；
  // 两处各自独立计算 SHA-256，同一 SPKI 必须得到同一 fp/kid。
  it('matches the @walnut/crypto-sdk/p256 golden vector (same fp / kid)', () => {
    const vectorSpki =
      'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEUVw9brnjlrkE0_7Kf1T9zQzB6Ze_N13KUVrQpsO0A19FNr46UPMY-_mlR1kCoiFQK-8NV-CMU7LMClbxfZ-TVA'
    expect(sessionKeyFingerprint(vectorSpki)).toBe(
      'f1d59449b727165de732bf283338122b99628a615918fedc67d878fffcf47da7',
    )
    expect(sessionKeyKidForSpki(vectorSpki)).toBe('sk1-8dWUSbcnFl3nMr8o')
    expect(sessionKeyKidForSpki(new Uint8Array(Buffer.from(vectorSpki, 'base64url')))).toBe(
      'sk1-8dWUSbcnFl3nMr8o',
    )
  })

  it('is deterministic and rejects empty input', () => {
    const spki = Buffer.from(SPKI_BASE64URL, 'base64url')
    expect(sessionKeyFingerprint(spki)).toBe(sessionKeyFingerprint(new Uint8Array(spki)))
    expect(sessionKeyKidForSpki(spki)).toBe(sessionKeyKidForSpki(new Uint8Array(spki)))
    expect(() => sessionKeyFingerprint('')).toThrow(RangeError)
    expect(() => sessionKeyFingerprint(new Uint8Array(0))).toThrow(RangeError)
    expect(() => sessionKeyFingerprint(123 as unknown as string)).toThrow(TypeError)
  })
})

describe('session key PoP raw (walnut-session-key-pop-v1)', () => {
  const registerParts = {
    purpose: 'register' as const,
    sid: SID,
    userId: 'u_1001',
    deviceId: 'd1_0123456789abcdef0123456789abcdef',
    kid: KID,
    alg: 'ES256',
    spkiSha256Hex: SPKI_FP,
    challengeId: 'sc_0123456789abcdef0123456789abcdef',
    challenge: 'A'.repeat(43),
    issuedAt: TIMESTAMP,
    expiresAt: TIMESTAMP + 120_000,
  }
  const rotateParts = {
    purpose: 'rotate' as const,
    sid: SID,
    userId: '用户/1001',
    deviceId: 'd1_0123456789abcdef0123456789abcdef',
    kid: 'sk1-ZyXwVuTsRqPoNmLk',
    alg: 'ES256',
    spkiSha256Hex: SPKI_FP,
    previousKid: KID,
    challengeId: 'sc_fedcba9876543210fedcba9876543210',
    challenge: 'B'.repeat(43),
    issuedAt: TIMESTAMP,
    expiresAt: TIMESTAMP + 120_000,
  }

  it('register golden: domain + 12 fields, no previousKid, trailing LF', () => {
    expect(buildSessionKeyPopRaw(registerParts)).toBe(POP_REGISTER_RAW)
    expect(POP_REGISTER_RAW.startsWith('walnut-session-key-pop-v1\n')).toBe(true)
    expect(POP_REGISTER_RAW.endsWith('\n')).toBe(true)
    expect(POP_REGISTER_RAW).toContain('\n0:\n')
  })

  it('rotate golden: previousKid = old activeKid; unicode userId length-prefixed', () => {
    expect(buildSessionKeyPopRaw(rotateParts)).toBe(POP_ROTATE_RAW)
    expect(parseSessionKeyPopRaw(POP_ROTATE_RAW)).toEqual(rotateParts)
  })

  it('parse round-trips register raw (previousKid becomes "" and stays in parts)', () => {
    expect(parseSessionKeyPopRaw(POP_REGISTER_RAW)).toEqual({ ...registerParts, previousKid: '' })
  })

  it('length prefix handles values containing newline / colon / unicode (round-trip)', () => {
    const parts = {
      ...registerParts,
      userId: '用户\n:1001|a:b',
      deviceId: 'd1_设备:01',
      challengeId: 'sc_0123456789abcdef0123456789abcdef',
      challenge: 'C'.repeat(43),
    }
    const raw = buildSessionKeyPopRaw(parts)
    // 用户(6B) + \n(1B) + :1001|a:b(9B) = 16B
    expect(raw).toContain(`16:用户\n:1001|a:b\n`)
    expect(parseSessionKeyPopRaw(raw)).toEqual({ ...parts, previousKid: '' })
  })

  it('purpose is bound: register / rotate raws differ and register forbids previousKid', () => {
    const registerRaw = buildSessionKeyPopRaw(registerParts)
    const rotateRaw = buildSessionKeyPopRaw(rotateParts)
    expect(registerRaw).not.toBe(rotateRaw)
    expect(() => buildSessionKeyPopRaw({ ...registerParts, previousKid: KID })).toThrow(RangeError)
    expect(() => buildSessionKeyPopRaw({ ...rotateParts, previousKid: '' })).toThrow(RangeError)
    expect(() => buildSessionKeyPopRaw({ ...rotateParts, previousKid: rotateParts.kid })).toThrow(
      RangeError,
    )
    expect(() => buildSessionKeyPopRaw({ ...rotateParts, previousKid: 'e123' })).toThrow(RangeError)
  })

  it('rejects invalid alg / kid / spki hash / sid / empty challenge fields', () => {
    expect(() => buildSessionKeyPopRaw({ ...registerParts, alg: 'RS256' })).toThrow(RangeError)
    expect(() => buildSessionKeyPopRaw({ ...registerParts, kid: 'e123' })).toThrow(RangeError)
    expect(() =>
      buildSessionKeyPopRaw({ ...registerParts, spkiSha256Hex: 'A'.repeat(64) }),
    ).toThrow(RangeError)
    expect(() => buildSessionKeyPopRaw({ ...registerParts, sid: '' })).toThrow(RangeError)
    expect(() => buildSessionKeyPopRaw({ ...registerParts, challengeId: '' })).toThrow(RangeError)
    expect(() => buildSessionKeyPopRaw({ ...registerParts, challenge: '' })).toThrow(RangeError)
    expect(() => buildSessionKeyPopRaw({ ...registerParts, userId: '' })).toThrow(RangeError)
    expect(() => buildSessionKeyPopRaw({ ...registerParts, deviceId: '' })).toThrow(RangeError)
  })

  it('domain separation: PoP signature cannot verify a v3 canonical and vice versa', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const popRaw = buildSessionKeyPopRaw(registerParts)
    const v3Raw = buildSignV3Raw(baseParts)
    const popSignature = nodeSign('sha256', Buffer.from(popRaw, 'utf8'), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    })
    const v3Signature = nodeSign('sha256', Buffer.from(v3Raw, 'utf8'), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    })

    const verify = (raw: string, signature: Buffer): boolean =>
      nodeVerify(
        'sha256',
        Buffer.from(raw, 'utf8'),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        signature,
      )

    expect(verify(popRaw, popSignature)).toBe(true)
    expect(verify(v3Raw, v3Signature)).toBe(true)
    // 不同 domain：互不通过
    expect(verify(v3Raw, popSignature)).toBe(false)
    expect(verify(popRaw, v3Signature)).toBe(false)
    // 同一 purpose：register 签名不能当 rotate PoP
    expect(verify(buildSessionKeyPopRaw(rotateParts), popSignature)).toBe(false)
  })

  it('parse rejects wrong domain / extra or missing bytes / malformed length prefixes', () => {
    const valid = POP_REGISTER_RAW
    const bad = [
      '',
      valid.replace('walnut-session-key-pop-v1', 'v3'),
      valid.replace('walnut-session-key-pop-v1', 'walnut-session-key-pop-v2'),
      valid.replace('walnut-session-key-pop-v1\n', 'walnut-session-key-pop-v1\r\n'),
      valid.slice(0, -1), // 去掉末尾 LF
      `${valid}x`, // 多余尾巴
      `${valid}0:\n`, // 多一个字段
      valid.replace('8:register', '08:register'), // 非规范长度
      valid.replace('8:register', '7:register'), // 长度不符
      valid.replace('8:register', '8:Register'), // purpose 不在枚举
      valid.replace('0:\n35:sc_', '1:x\n35:sc_'), // register 却带 previousKid
      valid.replace(`64:${SPKI_FP}`, `64:${SPKI_FP.toUpperCase()}`), // spki hash 非小写
      valid.replace('5:ES256', '5:ES257'), // alg 非 ES256
      valid.replace(`32:${SID}`, `32:${SID.toUpperCase()}`), // sid 非小写 hex
    ]
    for (const candidate of bad) {
      expect(parseSessionKeyPopRaw(candidate), JSON.stringify(candidate.slice(0, 60))).toBeNull()
    }
    // v3 canonical 不能当 PoP 解析
    expect(parseSessionKeyPopRaw(buildSignV3Raw(baseParts))).toBeNull()
    // rotate 缺 previousKid / 同 kid 均拒绝
    expect(parseSessionKeyPopRaw(POP_ROTATE_RAW.replace(`20:${KID}\n`, '0:\n'))).toBeNull()
    expect(
      parseSessionKeyPopRaw(POP_ROTATE_RAW.replace(`20:${KID}\n`, '20:sk1-ZyXwVuTsRqPoNmLk\n')),
    ).toBeNull()
  })
})
