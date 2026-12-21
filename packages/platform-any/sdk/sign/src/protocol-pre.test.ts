import { Buffer } from 'node:buffer'
import {
  createHash,
  generateKeyPairSync,
  sign as nodeSign,
  verify as nodeVerify,
} from 'node:crypto'

import * as utilsSignRaw from '@walnut/utils/sign-raw'
import { describe, expect, it } from 'vitest'

import type { PreAuthKeyPopRawParts, SignV3PreRawParts } from './protocol'
import {
  buildPreAuthKeyPopRaw,
  buildSessionKeyPopRaw,
  buildSignV3PreRaw,
  buildSignV3PreRequestHeaders,
  buildSignV3Raw,
  formatSignV3Envelope,
  formatSignV3PreEnvelope,
  isSignV3PreAuthKid,
  isSignV3Signature,
  parsePreAuthKeyPopRaw,
  parseSessionKeyPopRaw,
  parseSignV3Envelope,
  parseSignV3PreEnvelope,
  preAuthKeyFingerprint,
  preAuthKeyKidForSpki,
  prepareSignV3PreRequest,
  prepareSignV3Request,
  sessionKeyKidForSpki,
  SIGN_V3_ENVELOPE_PATTERN,
  SIGN_V3_KID_PATTERN,
  SIGN_V3_PREAUTH_CANONICAL_FIELDS,
  SIGN_V3_PREAUTH_CANONICAL_PREFIX,
  SIGN_V3_PREAUTH_ENVELOPE_PATTERN,
  SIGN_V3_PREAUTH_KID_PATTERN,
  SIGN_V3_PREAUTH_KID_PREFIX,
  SIGN_V3_PREAUTH_POP_DOMAIN,
  SIGN_V3_PREAUTH_POP_FIELDS,
  SIGN_V3_VERSION,
} from './protocol'

/**
 * pre-auth（B2：设备级 `pk1-` + `v3-pre` + `walnut-preauth-key-pop-v1`）协议 golden vectors（Round12）。
 * 期望值由独立脚本（logs/gen-v3-pre-vectors.ts，node:crypto + Buffer.byteLength）复算，不 import 实现；
 * 覆盖空 body / GET+query+ticket / JSON body / unicode / 超长 / PoP / 与 v3·sk1·v2 的域隔离。
 */

const TIMESTAMP = 1767225600123
const NONCE = '0123456789abcdef0123456789abcdef'
const PK1_KID = 'pk1-8dWUSbcnFl3nMr8o'
const SK1_KID = 'sk1-8dWUSbcnFl3nMr8o'
const SID = '0123456789abcdef0123456789abcdef'
const DEVICE_ID = 'd1_0123456789abcdef0123456789abcdef'
const ADMIN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const SPKI_BASE64URL =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEUVw9brnjlrkE0_7Kf1T9zQzB6Ze_N13KUVrQpsO0A19FNr46UPMY-_mlR1kCoiFQK-8NV-CMU7LMClbxfZ-TVA'
const SPKI_FP = 'f1d59449b727165de732bf283338122b99628a615918fedc67d878fffcf47da7'
const EMPTY_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const JSON_BODY_TEXT = '{"identifier":"user@example.com","clientType":"admin-web"}'
const JSON_BODY_HASH = '75af656032b177357bdd333297036eef9b494565533f42ec29e57b0696d1d91d'
const CHALLENGE_ID = 'AbCdEfGhIjKlMnOpQrStUv'
const RSA_CHALLENGE_NONCE = 'A'.repeat(43)

const V3_PRE_GET_NO_BODY_RAW = [
  'v3-pre',
  '3:GET',
  '22:/auth/oauth/github/url',
  '0:',
  '0:',
  `64:${EMPTY_HASH}`,
  '13:1767225600123',
  `32:${NONCE}`,
  `20:${PK1_KID}`,
  `35:${DEVICE_ID}`,
  '0:',
  `111:${ADMIN_UA}`,
  '',
].join('\n')

const V3_PRE_GET_QUERY_TICKET_RAW = [
  'v3-pre',
  '3:GET',
  '15:/auth/qr/status',
  '43:ticket=qr_0123456789abcdef&ts=1767225600123',
  '0:',
  `64:${EMPTY_HASH}`,
  '13:1767225600123',
  `32:${NONCE}`,
  `20:${PK1_KID}`,
  `35:${DEVICE_ID}`,
  '21:st_preauth_中文_001',
  `111:${ADMIN_UA}`,
  '',
].join('\n')

const V3_PRE_POST_JSON_RAW = [
  'v3-pre',
  '4:POST',
  '24:/auth/opaque/login/start',
  '0:',
  '16:application/json',
  `64:${JSON_BODY_HASH}`,
  '13:1767225600123',
  `32:${NONCE}`,
  `20:${PK1_KID}`,
  `35:${DEVICE_ID}`,
  '0:',
  `111:${ADMIN_UA}`,
  '',
].join('\n')

const V3_PRE_UNICODE_PATH_QUERY_RAW = [
  'v3-pre',
  '3:GET',
  '14:/登录/回调',
  '39:关键词=%E4%B8%AD%E6%96%87&名称=值',
  '0:',
  `64:${EMPTY_HASH}`,
  '13:1767225600123',
  `32:${NONCE}`,
  `20:${PK1_KID}`,
  `35:${DEVICE_ID}`,
  '0:',
  '23:浏览器 UA/1.0 中文',
  '',
].join('\n')

const V3_PRE_UNICODE_DEVICE_ID_RAW = [
  'v3-pre',
  '4:POST',
  '25:/auth/device/intent/claim',
  '0:',
  '16:application/json',
  `64:${JSON_BODY_HASH}`,
  '13:1767225600123',
  `32:${NONCE}`,
  `20:${PK1_KID}`,
  '17:设备/001:测试',
  '0:',
  `111:${ADMIN_UA}`,
  '',
].join('\n')

const PREAUTH_POP_REGISTER_RAW = [
  'walnut-preauth-key-pop-v1',
  '8:register',
  `35:${DEVICE_ID}`,
  `20:${PK1_KID}`,
  '5:ES256',
  `64:${SPKI_FP}`,
  `22:${CHALLENGE_ID}`,
  `43:${RSA_CHALLENGE_NONCE}`,
  '13:1767225600123',
  '13:1767225720123',
  '',
].join('\n')

const preBaseParts: SignV3PreRawParts = {
  method: 'GET',
  path: '/auth/oauth/github/url',
  bodySha256Hex: EMPTY_HASH,
  timestamp: TIMESTAMP,
  nonce: NONCE,
  kid: PK1_KID,
  deviceId: DEVICE_ID,
  ua: ADMIN_UA,
}

const popBaseParts: PreAuthKeyPopRawParts = {
  purpose: 'register',
  deviceId: DEVICE_ID,
  kid: PK1_KID,
  alg: 'ES256',
  spkiSha256Hex: SPKI_FP,
  challengeId: CHALLENGE_ID,
  nonce: RSA_CHALLENGE_NONCE,
  issuedAt: TIMESTAMP,
  expiresAt: TIMESTAMP + 120_000,
}

/** 测试内独立 oracle（Buffer.byteLength；不调用被测 builder）。 */
function independentV3PreRaw(parts: SignV3PreRawParts): string {
  const fields = [
    parts.method.toUpperCase(),
    parts.path || '/',
    parts.query ?? '',
    parts.contentType ?? '',
    parts.bodySha256Hex,
    String(parts.timestamp),
    parts.nonce,
    parts.kid,
    parts.deviceId,
    parts.ticketId ?? '',
    parts.ua,
  ]
  return `${['v3-pre', ...fields.map((field) => `${Buffer.byteLength(field, 'utf8')}:${field}`)].join('\n')}\n`
}

function sha256HexOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

describe('sign v3-pre canonical golden vectors', () => {
  it('re-exports the preauth wire constants (pk1 / v3-pre / preauth PoP)', () => {
    expect(SIGN_V3_VERSION).toBe('3')
    expect(SIGN_V3_PREAUTH_KID_PREFIX).toBe('pk1-')
    expect(SIGN_V3_PREAUTH_CANONICAL_PREFIX).toBe('v3-pre')
    expect(SIGN_V3_PREAUTH_CANONICAL_FIELDS).toEqual([
      'method',
      'path',
      'query',
      'contentType',
      'bodySha256Hex',
      'timestamp',
      'nonce',
      'kid',
      'deviceId',
      'ticketId',
      'ua',
    ])
    expect(SIGN_V3_PREAUTH_CANONICAL_FIELDS).not.toContain('sid')
    expect(SIGN_V3_PREAUTH_POP_FIELDS).toEqual([
      'purpose',
      'deviceId',
      'kid',
      'alg',
      'spkiSha256Hex',
      'challengeId',
      'nonce',
      'issuedAt',
      'expiresAt',
    ])
    expect(SIGN_V3_PREAUTH_POP_DOMAIN).toBe('walnut-preauth-key-pop-v1')
  })

  it('empty body GET (no query / no ticket): byte-exact golden', () => {
    expect(buildSignV3PreRaw(preBaseParts)).toBe(V3_PRE_GET_NO_BODY_RAW)
  })

  it('get + query + X-Sign-Ticket: byte-exact golden', () => {
    expect(
      buildSignV3PreRaw({
        ...preBaseParts,
        path: '/auth/qr/status',
        query: 'ticket=qr_0123456789abcdef&ts=1767225600123',
        ticketId: 'st_preauth_中文_001',
      }),
    ).toBe(V3_PRE_GET_QUERY_TICKET_RAW)
  })

  it('post JSON body: content-type normalizes (case + params), body hash is wire bytes SHA-256', () => {
    expect(
      buildSignV3PreRaw({
        ...preBaseParts,
        method: 'post',
        path: '/auth/opaque/login/start',
        contentType: 'application/json; charset=utf-8',
        bodySha256Hex: JSON_BODY_HASH,
      }),
    ).toBe(V3_PRE_POST_JSON_RAW)
    expect(sha256HexOf(JSON_BODY_TEXT)).toBe(JSON_BODY_HASH)
  })

  it('unicode path / query / UA + string timestamp: byte-exact golden', () => {
    expect(
      buildSignV3PreRaw({
        ...preBaseParts,
        path: '/登录/回调',
        query: '关键词=%E4%B8%AD%E6%96%87&名称=值',
        timestamp: String(TIMESTAMP),
        ua: '浏览器 UA/1.0 中文',
      }),
    ).toBe(V3_PRE_UNICODE_PATH_QUERY_RAW)
  })

  it('unicode deviceId is length-prefixed by UTF-8 bytes (deviceId replaces sid)', () => {
    expect(
      buildSignV3PreRaw({
        ...preBaseParts,
        method: 'POST',
        path: '/auth/device/intent/claim',
        contentType: 'application/json',
        bodySha256Hex: JSON_BODY_HASH,
        deviceId: '设备/001:测试',
      }),
    ).toBe(V3_PRE_UNICODE_DEVICE_ID_RAW)
  })

  it('empty / omitted query, contentType, ticketId and number/string timestamp are equivalent', () => {
    const omitted = buildSignV3PreRaw(preBaseParts)
    expect(
      buildSignV3PreRaw({
        ...preBaseParts,
        query: '',
        contentType: '',
        ticketId: '',
        timestamp: String(TIMESTAMP),
      }),
    ).toBe(omitted)
    expect(omitted).toBe(V3_PRE_GET_NO_BODY_RAW)
  })

  it('very long query: UTF-8 prefix lengths stay exact', () => {
    const query = `keyword=${'a'.repeat(1024)}&note=${'中'.repeat(40)}`
    const raw = buildSignV3PreRaw({ ...preBaseParts, path: '/auth/qr/status', query })
    expect(raw).toBe(independentV3PreRaw({ ...preBaseParts, path: '/auth/qr/status', query }))
    expect(raw).toContain(`\n1158:${query}\n`)
    expect(raw).toBe(
      buildSignV3PreRaw({
        ...preBaseParts,
        path: '/auth/qr/status',
        query,
        timestamp: String(TIMESTAMP),
      }),
    )
  })

  it('changing any canonical field changes the raw (deviceId included)', () => {
    const raw = buildSignV3PreRaw(preBaseParts)
    const mutations: Array<Partial<SignV3PreRawParts>> = [
      { method: 'POST' },
      { path: '/auth/qr/status' },
      { query: 'a=1' },
      { contentType: 'application/json' },
      { bodySha256Hex: JSON_BODY_HASH },
      { timestamp: TIMESTAMP + 1 },
      { nonce: 'f'.repeat(32) },
      { kid: 'pk1-AbCdEfGhIjKlMnOp' },
      { deviceId: 'd1_fedcba9876543210fedcba9876543210' },
      { ticketId: 'st_x' },
      { ua: 'Custom UA' },
    ]
    for (const mutation of mutations) {
      expect(
        buildSignV3PreRaw({ ...preBaseParts, ...mutation }),
        JSON.stringify(mutation),
      ).not.toBe(raw)
    }
  })

  it('appends a trailing LF after the last field and has no CR', () => {
    const raw = buildSignV3PreRaw(preBaseParts)
    expect(raw.startsWith('v3-pre\n')).toBe(true)
    expect(raw.endsWith('\n')).toBe(true)
    expect(raw.endsWith('\n\n')).toBe(false)
    expect(raw.includes('\r')).toBe(false)
    expect(raw.split('\n')).toHaveLength(13)
  })

  it('rejects malformed pre-auth field shapes (body hash / pk1 kid / deviceId / nonce / timestamp)', () => {
    expect(() => buildSignV3PreRaw({ ...preBaseParts, bodySha256Hex: 'A'.repeat(64) })).toThrow(
      RangeError,
    )
    expect(() => buildSignV3PreRaw({ ...preBaseParts, kid: SK1_KID })).toThrow(RangeError)
    expect(() => buildSignV3PreRaw({ ...preBaseParts, kid: 'pk1-short' })).toThrow(RangeError)
    expect(() => buildSignV3PreRaw({ ...preBaseParts, deviceId: '' })).toThrow(RangeError)
    expect(() => buildSignV3PreRaw({ ...preBaseParts, nonce: 'a'.repeat(31) })).toThrow(RangeError)
    expect(() => buildSignV3PreRaw({ ...preBaseParts, timestamp: -1 })).toThrow(RangeError)
    expect(() => buildSignV3PreRaw({ ...preBaseParts, timestamp: '0123' })).toThrow(RangeError)
    expect(() => buildSignV3PreRaw({ ...preBaseParts, timestamp: Number.NaN })).toThrow(RangeError)
  })

  it('uppercases method and falls back empty path to /', () => {
    const raw = buildSignV3PreRaw({ ...preBaseParts, method: 'get', path: '' })
    expect(raw.split('\n').slice(0, 3)).toEqual(['v3-pre', '3:GET', '1:/'])
  })
})

describe('v3-pre vs v3 / sk1 domain separation', () => {
  const signature = 'A'.repeat(86)

  it('same fields with deviceId vs sid produce different canonical domains', () => {
    const v3Raw = buildSignV3Raw({
      method: 'GET',
      path: '/auth/oauth/github/url',
      bodySha256Hex: EMPTY_HASH,
      timestamp: TIMESTAMP,
      nonce: NONCE,
      kid: SK1_KID,
      sid: SID,
      ua: ADMIN_UA,
    })
    const preRaw = buildSignV3PreRaw(preBaseParts)
    expect(preRaw).not.toBe(v3Raw)
    expect(preRaw.split('\n')[0]).toBe('v3-pre')
    expect(v3Raw.split('\n')[0]).toBe('v3')
    expect(v3Raw).not.toContain('v3-pre')
    expect(preRaw).not.toContain('\nsid')
  })

  it('kid prefixes are strictly crossed: v3 rejects pk1, v3-pre rejects sk1', () => {
    expect(() => buildSignV3Raw({ ...preBaseParts, sid: SID })).toThrow(RangeError)
    const v3Parts = {
      method: preBaseParts.method,
      path: preBaseParts.path,
      bodySha256Hex: preBaseParts.bodySha256Hex,
      timestamp: preBaseParts.timestamp,
      nonce: preBaseParts.nonce,
      sid: SID,
      ua: preBaseParts.ua,
      kid: PK1_KID,
    }
    expect(() => buildSignV3Raw(v3Parts)).toThrow(RangeError)
    expect(() => buildSignV3PreRaw({ ...preBaseParts, kid: SK1_KID })).toThrow(RangeError)
    expect(isSignV3PreAuthKid(PK1_KID)).toBe(true)
    expect(isSignV3PreAuthKid(SK1_KID)).toBe(false)
    expect(SIGN_V3_KID_PATTERN.test(PK1_KID)).toBe(false)
    expect(SIGN_V3_PREAUTH_KID_PATTERN.test(SK1_KID)).toBe(false)
  })

  it('envelopes share v3 prefix but parse/format are isolated (sk1 <-> pk1 rejected)', () => {
    const pk1Envelope = formatSignV3PreEnvelope(PK1_KID, signature)
    const sk1Envelope = formatSignV3Envelope(SK1_KID, signature)
    expect(pk1Envelope).toBe(`v3.${PK1_KID}.${signature}`)
    expect(sk1Envelope).toBe(`v3.${SK1_KID}.${signature}`)
    expect(parseSignV3PreEnvelope(pk1Envelope)).toEqual({ kid: PK1_KID, signature })
    expect(parseSignV3Envelope(sk1Envelope)).toEqual({ kid: SK1_KID, signature })
    expect(parseSignV3Envelope(pk1Envelope)).toBeNull()
    expect(parseSignV3PreEnvelope(sk1Envelope)).toBeNull()
    expect(() => formatSignV3Envelope(PK1_KID, signature)).toThrow(RangeError)
    expect(() => formatSignV3PreEnvelope(SK1_KID, signature)).toThrow(RangeError)
    // pattern-level isolation（不靠解析函数）
    expect(SIGN_V3_ENVELOPE_PATTERN.test(pk1Envelope)).toBe(false)
    expect(SIGN_V3_PREAUTH_ENVELOPE_PATTERN.test(sk1Envelope)).toBe(false)
  })

  it('v2 envelopes are rejected by both v3 parsers (v2 not regressed)', () => {
    const v2Kid = 'e2046'
    const v2Envelope = utilsSignRaw.formatSignV2Envelope(v2Kid, 'a'.repeat(64))
    expect(parseSignV3Envelope(v2Envelope)).toBeNull()
    expect(parseSignV3PreEnvelope(v2Envelope)).toBeNull()
    expect(utilsSignRaw.parseSignV2Envelope(v2Envelope)).toEqual({
      kid: v2Kid,
      epoch: 2046,
      hmac: 'a'.repeat(64),
    })
    expect(
      utilsSignRaw.buildSignV2Raw({
        method: 'GET',
        path: '/auth/oauth/github/url',
        bodySha256Hex: EMPTY_HASH,
        timestamp: TIMESTAMP,
        nonce: NONCE,
        kid: v2Kid,
        ua: ADMIN_UA,
      }),
    ).toMatch(/^v2\n/) // sanity: v2 golden still renders its own prefix
  })

  it('device pre-auth key fingerprint/kid match sk1 hash but use pk1 prefix', () => {
    expect(preAuthKeyFingerprint(SPKI_BASE64URL)).toBe(SPKI_FP)
    expect(preAuthKeyFingerprint(new Uint8Array(Buffer.from(SPKI_BASE64URL, 'base64url')))).toBe(
      SPKI_FP,
    )
    expect(preAuthKeyKidForSpki(SPKI_BASE64URL)).toBe(PK1_KID)
    expect(preAuthKeyKidForSpki(new Uint8Array(Buffer.from(SPKI_BASE64URL, 'base64url')))).toBe(
      PK1_KID,
    )
    expect(sessionKeyKidForSpki(SPKI_BASE64URL)).toBe(SK1_KID)
    expect(PK1_KID).toBe(`pk1-${SK1_KID.slice('sk1-'.length)}`)
    expect(isSignV3PreAuthKid(PK1_KID)).toBe(true)
  })

  it('pre-auth PoP domain is isolated from session-key PoP and from both canonical domains', () => {
    const prePopRaw = buildPreAuthKeyPopRaw(popBaseParts)
    const sessionPopRaw = buildSessionKeyPopRaw({
      purpose: 'register',
      sid: '0123456789abcdef0123456789abcdef',
      userId: 'u_1001',
      deviceId: DEVICE_ID,
      kid: SK1_KID,
      alg: 'ES256',
      spkiSha256Hex: SPKI_FP,
      previousKid: '',
      challengeId: 'sc_0123456789abcdef0123456789abcdef',
      challenge: 'A'.repeat(43),
      issuedAt: TIMESTAMP,
      expiresAt: TIMESTAMP + 120_000,
    })
    expect(prePopRaw.split('\n')[0]).toBe(SIGN_V3_PREAUTH_POP_DOMAIN)
    expect(sessionPopRaw.split('\n')[0]).toBe('walnut-session-key-pop-v1')
    expect(prePopRaw).not.toBe(sessionPopRaw)
    expect(parsePreAuthKeyPopRaw(sessionPopRaw)).toBeNull()
    expect(parseSessionKeyPopRaw(prePopRaw)).toBeNull()
    expect(parsePreAuthKeyPopRaw(buildSignV3PreRaw(preBaseParts))).toBeNull()
    expect(
      parsePreAuthKeyPopRaw(
        buildSignV3Raw({
          method: 'GET',
          path: '/auth/oauth/github/url',
          bodySha256Hex: EMPTY_HASH,
          timestamp: TIMESTAMP,
          nonce: NONCE,
          kid: SK1_KID,
          sid: SID,
          ua: ADMIN_UA,
        }),
      ),
    ).toBeNull()
  })

  it('domain-isolated ECDSA: pre-auth PoP <-> v3-pre <-> v3 signatures do not cross', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const prePopRaw = buildPreAuthKeyPopRaw(popBaseParts)
    const preRaw = buildSignV3PreRaw(preBaseParts)
    const v3Raw = buildSignV3Raw({
      method: 'GET',
      path: '/auth/oauth/github/url',
      bodySha256Hex: EMPTY_HASH,
      timestamp: TIMESTAMP,
      nonce: NONCE,
      kid: SK1_KID,
      sid: SID,
      ua: ADMIN_UA,
    })
    const sign = (raw: string): Buffer =>
      nodeSign('sha256', Buffer.from(raw, 'utf8'), {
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
    const prePopSig = sign(prePopRaw)
    const preSig = sign(preRaw)
    const v3Sig = sign(v3Raw)

    expect(verify(prePopRaw, prePopSig)).toBe(true)
    expect(verify(preRaw, preSig)).toBe(true)
    expect(verify(v3Raw, v3Sig)).toBe(true)
    // 不同域互不通过
    expect(verify(preRaw, prePopSig)).toBe(false)
    expect(verify(v3Raw, prePopSig)).toBe(false)
    expect(verify(prePopRaw, preSig)).toBe(false)
    expect(verify(v3Raw, preSig)).toBe(false)
    expect(verify(preRaw, v3Sig)).toBe(false)
    expect(verify(prePopRaw, v3Sig)).toBe(false)
  })
})

describe('pre-auth envelope parse/format', () => {
  const signature = 'A'.repeat(86)

  it('round-trips the strict pre-auth envelope', () => {
    const value = formatSignV3PreEnvelope(PK1_KID, signature)
    expect(value).toBe(`v3.${PK1_KID}.${signature}`)
    expect(parseSignV3PreEnvelope(value)).toEqual({ kid: PK1_KID, signature })
  })

  it('rejects padding / length / charset / extra-segment / whitespace variants', () => {
    const bad = [
      '',
      'v3',
      `v3.${PK1_KID}`,
      `v3.${PK1_KID}.`,
      `v3..${signature}`,
      `v3.${PK1_KID}.${signature}=`,
      `v3.${PK1_KID}.${signature}.x`,
      `v3.${PK1_KID}.${signature} `,
      ` v3.${PK1_KID}.${signature}`,
      `v3.${PK1_KID}.${signature.slice(0, 85)}`,
      `v3.${PK1_KID}.${signature}A`,
      `v3.${PK1_KID}.${signature.replace('A', '+')}`,
      `v3.${PK1_KID}.${signature.replace('A', '/')}`,
      `v3.${PK1_KID}.${signature.replace('A', ' ')}`,
      `v3.${PK1_KID.replace('pk1-', 'PK1-')}.${signature}`,
      `V3.${PK1_KID}.${signature}`,
      `v2.${PK1_KID}.${signature}`,
      `v3.${PK1_KID.slice(0, 19)}.${signature}`,
      `v3.${PK1_KID}A.${signature}`,
      `v3.${PK1_KID.slice(4)}.${signature}`,
      `v3.${SK1_KID}.${signature}`,
    ]
    for (const value of bad) expect(parseSignV3PreEnvelope(value), value).toBeNull()
  })

  it('format rejects invalid kid / signature with RangeError', () => {
    expect(() => formatSignV3PreEnvelope(SK1_KID, signature)).toThrow(RangeError)
    expect(() => formatSignV3PreEnvelope('e2046', signature)).toThrow(RangeError)
    expect(() => formatSignV3PreEnvelope(PK1_KID, `${signature}=`)).toThrow(RangeError)
    expect(() => formatSignV3PreEnvelope(PK1_KID, signature.slice(1))).toThrow(RangeError)
    expect(() => formatSignV3PreEnvelope(PK1_KID, `${signature.slice(0, 85)}+`)).toThrow(RangeError)
  })

  it('exposes shape guards (pk1 kid / reuses shared signature guard)', () => {
    expect(isSignV3PreAuthKid(PK1_KID)).toBe(true)
    expect(isSignV3PreAuthKid(SK1_KID)).toBe(false)
    expect(isSignV3PreAuthKid('pk1-short')).toBe(false)
    expect(isSignV3PreAuthKid(undefined)).toBe(false)
    expect(isSignV3Signature(signature)).toBe(true)
  })
})

describe('prepareSignV3PreRequest (shared client/server normalization)', () => {
  const context = { timestamp: TIMESTAMP, nonce: NONCE, kid: PK1_KID, deviceId: DEVICE_ID }

  it('normalizes JSON body exactly like the wire; matches golden', () => {
    const prepared = prepareSignV3PreRequest(
      {
        method: 'POST',
        path: '/auth/opaque/login/start',
        body: JSON.parse(JSON_BODY_TEXT) as unknown,
        headers: { 'content-type': 'Application/JSON; charset=UTF-8' },
      },
      context,
      ADMIN_UA,
    )
    expect(prepared.raw).toBe(V3_PRE_POST_JSON_RAW)
    expect(prepared.bodySha256Hex).toBe(JSON_BODY_HASH)
    expect(prepared.contentType).toBe('application/json')
    expect(prepared.ticketId).toBe('')
    expect(prepared.target).toEqual({ path: '/auth/opaque/login/start' })
    expect(prepared.deviceId).toBe(DEVICE_ID)
    expect(prepared.kid).toBe(PK1_KID)
    expect(prepared.headers).toEqual({
      'X-Sign-Version': '3',
      'X-Timestamp': String(TIMESTAMP),
      'X-Nonce': NONCE,
    })
  })

  it('applies JSON.stringify semantics (undefined dropped / NaN→null / Date→ISO) and hashes final text', () => {
    const body = {
      d: new Date('2026-01-01T00:00:00.000Z'),
      n: Number.NaN,
      u: undefined,
      nested: { keep: true, drop: undefined },
    }
    const wireText = JSON.stringify(body)
    expect(wireText).toBe('{"d":"2026-01-01T00:00:00.000Z","n":null,"nested":{"keep":true}}')
    const bodyHash = sha256HexOf(wireText)
    const prepared = prepareSignV3PreRequest(
      {
        method: 'post',
        path: '/auth/opaque/login/start',
        body,
        headers: { 'Content-Type': 'application/json' },
      },
      context,
      ADMIN_UA,
    )
    expect(prepared.bodySha256Hex).toBe(bodyHash)
    expect(prepared.raw).toBe(
      independentV3PreRaw({
        ...preBaseParts,
        method: 'POST',
        path: '/auth/opaque/login/start',
        contentType: 'application/json',
        bodySha256Hex: bodyHash,
      }),
    )
  })

  it('prefers wireBody over body; empty/null wireBody means no body', () => {
    const wireText = '{"b":2}'
    const prepared = prepareSignV3PreRequest(
      {
        method: 'POST',
        path: '/auth/opaque/login/start',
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
      const empty = prepareSignV3PreRequest(
        {
          method: 'POST',
          path: '/auth/opaque/login/start',
          body: { a: 1 },
          wireBody,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        },
        context,
        ADMIN_UA,
      )
      expect(empty.bodySha256Hex).toBe(EMPTY_HASH)
      expect(empty.contentType).toBe('')
      expect(empty.raw).not.toContain('application/json')
    }
  })

  it('merges path-embedded ?query with explicit query and reads X-Sign-Ticket case-insensitively', () => {
    const prepared = prepareSignV3PreRequest(
      {
        method: 'GET',
        path: '/auth/qr/status?ticket=qr_1&keyword=%E4%B8%AD%E6%96%87',
        query: 'ts=1767225600123',
        headers: { 'x-sign-ticket': 'st_preauth_中文_001' },
      },
      context,
      ADMIN_UA,
    )
    expect(prepared.target).toEqual({
      path: '/auth/qr/status',
      query: 'ticket=qr_1&keyword=%E4%B8%AD%E6%96%87&ts=1767225600123',
    })
    expect(prepared.ticketId).toBe('st_preauth_中文_001')
    expect(prepared.raw).toBe(
      independentV3PreRaw({
        ...preBaseParts,
        path: '/auth/qr/status',
        query: 'ticket=qr_1&keyword=%E4%B8%AD%E6%96%87&ts=1767225600123',
        ticketId: 'st_preauth_中文_001',
      }),
    )
  })

  it('rejects non-JSON / unsupported bodies and malformed pre-auth context', () => {
    expect(() =>
      prepareSignV3PreRequest(
        {
          method: 'POST',
          path: '/auth/opaque/login/start',
          wireBody: '{"a":1}',
          headers: { 'content-type': 'text/plain' },
        },
        context,
        ADMIN_UA,
      ),
    ).toThrow(/application\/json/)
    expect(() =>
      prepareSignV3PreRequest(
        { method: 'POST', path: '/auth/otp/send', body: new URLSearchParams('a=1') },
        context,
        ADMIN_UA,
      ),
    ).toThrow(/JSON or empty body only/)
    expect(() =>
      prepareSignV3PreRequest(
        { method: 'POST', path: '/auth/otp/send', body: 'not json' },
        context,
        ADMIN_UA,
      ),
    ).toThrow(/valid JSON text/)
    expect(() =>
      prepareSignV3PreRequest(
        { method: 'GET', path: '/auth/oauth/github/url' },
        { ...context, kid: SK1_KID },
        ADMIN_UA,
      ),
    ).toThrow(RangeError)
    expect(() =>
      prepareSignV3PreRequest(
        { method: 'GET', path: '/auth/oauth/github/url' },
        { ...context, deviceId: '' },
        ADMIN_UA,
      ),
    ).toThrow(RangeError)
    expect(() =>
      prepareSignV3PreRequest(
        { method: 'GET', path: '/auth/oauth/github/url' },
        { ...context, nonce: 'nope' },
        ADMIN_UA,
      ),
    ).toThrow(RangeError)
    expect(() =>
      prepareSignV3PreRequest(
        { method: 'GET', path: '/auth/oauth/github/url' },
        { ...context, timestamp: Number.NaN },
        ADMIN_UA,
      ),
    ).toThrow(RangeError)
  })

  it('buildSignV3PreRequestHeaders adds X-Sign with pk1 envelope; rejects malformed signature', () => {
    const prepared = prepareSignV3PreRequest(
      { method: 'GET', path: '/auth/oauth/github/url' },
      context,
      ADMIN_UA,
    )
    const signature = 'A'.repeat(86)
    expect(buildSignV3PreRequestHeaders(prepared, signature)).toEqual({
      'X-Sign-Version': '3',
      'X-Sign': `v3.${PK1_KID}.${signature}`,
      'X-Timestamp': String(TIMESTAMP),
      'X-Nonce': NONCE,
    })
    expect(() => buildSignV3PreRequestHeaders(prepared, `${signature}=`)).toThrow(RangeError)
    expect(() => buildSignV3PreRequestHeaders(prepared, signature.slice(1))).toThrow(RangeError)
  })

  it('shares body normalization with v3 prepare but keeps the canonical domain separate', () => {
    const request = {
      method: 'POST',
      path: '/auth/opaque/login/start',
      body: JSON.parse(JSON_BODY_TEXT) as unknown,
      headers: { 'content-type': 'application/json' },
    }
    const pre = prepareSignV3PreRequest(request, context, ADMIN_UA)
    const v3 = prepareSignV3Request(
      request,
      { timestamp: TIMESTAMP, nonce: NONCE, kid: SK1_KID, sid: SID },
      ADMIN_UA,
    )
    expect(pre.bodySha256Hex).toBe(v3.bodySha256Hex)
    expect(pre.contentType).toBe(v3.contentType)
    expect(pre.ticketId).toBe(v3.ticketId)
    expect(pre.target).toEqual(v3.target)
    expect(pre.raw.startsWith('v3-pre\n')).toBe(true)
    expect(v3.raw.startsWith('v3\n')).toBe(true)
    expect(pre.raw).not.toBe(v3.raw)
  })
})

describe('pre-auth key PoP raw (walnut-preauth-key-pop-v1)', () => {
  it('register golden: domain + 9 fields + trailing LF', () => {
    expect(buildPreAuthKeyPopRaw(popBaseParts)).toBe(PREAUTH_POP_REGISTER_RAW)
    expect(PREAUTH_POP_REGISTER_RAW.startsWith(`${SIGN_V3_PREAUTH_POP_DOMAIN}\n`)).toBe(true)
    expect(PREAUTH_POP_REGISTER_RAW.endsWith('\n')).toBe(true)
    expect(parsePreAuthKeyPopRaw(PREAUTH_POP_REGISTER_RAW)).toEqual(popBaseParts)
  })

  it('length prefix handles values containing newline / colon / unicode (round-trip)', () => {
    const parts = {
      ...popBaseParts,
      deviceId: '设备\n:001',
      challengeId: 'id:challenge',
    }
    const raw = buildPreAuthKeyPopRaw(parts)
    // 设备(6B) + \n(1B) + :001(4B) = 11B
    expect(raw).toContain('11:设备\n:001\n')
    expect(parsePreAuthKeyPopRaw(raw)).toEqual(parts)
  })

  it('rejects invalid purpose / kid / alg / spki hash / deviceId / challengeId / nonce / timestamps', () => {
    expect(() =>
      buildPreAuthKeyPopRaw({ ...popBaseParts, purpose: 'rotate' as unknown as 'register' }),
    ).toThrow(RangeError)
    expect(() => buildPreAuthKeyPopRaw({ ...popBaseParts, kid: SK1_KID })).toThrow(RangeError)
    expect(() => buildPreAuthKeyPopRaw({ ...popBaseParts, kid: 'pk1-short' })).toThrow(RangeError)
    expect(() => buildPreAuthKeyPopRaw({ ...popBaseParts, alg: 'RS256' })).toThrow(RangeError)
    expect(() => buildPreAuthKeyPopRaw({ ...popBaseParts, spkiSha256Hex: 'A'.repeat(64) })).toThrow(
      RangeError,
    )
    expect(() => buildPreAuthKeyPopRaw({ ...popBaseParts, deviceId: '' })).toThrow(RangeError)
    expect(() => buildPreAuthKeyPopRaw({ ...popBaseParts, challengeId: '' })).toThrow(RangeError)
    expect(() => buildPreAuthKeyPopRaw({ ...popBaseParts, nonce: '' })).toThrow(RangeError)
    expect(() => buildPreAuthKeyPopRaw({ ...popBaseParts, issuedAt: -1 })).toThrow(RangeError)
    expect(() =>
      buildPreAuthKeyPopRaw({ ...popBaseParts, expiresAt: 'x' as unknown as number }),
    ).toThrow(RangeError)
  })

  it('parse rejects wrong domain / missing or extra bytes / malformed length prefixes / field rules', () => {
    const valid = PREAUTH_POP_REGISTER_RAW
    const bad = [
      '',
      valid.replace('walnut-preauth-key-pop-v1', 'walnut-session-key-pop-v1'),
      valid.replace('walnut-preauth-key-pop-v1', 'walnut-preauth-key-pop-v2'),
      valid.replace('walnut-preauth-key-pop-v1\n', 'walnut-preauth-key-pop-v1\r\n'),
      valid.slice(0, -1),
      `${valid}x`,
      `${valid}0:\n`,
      valid.replace('8:register', '08:register'),
      valid.replace('8:register', '7:register'),
      valid.replace('8:register', '8:Register'),
      valid.replace('8:register', '6:rotate'),
      valid.replace(`64:${SPKI_FP}`, `64:${SPKI_FP.toUpperCase()}`),
      valid.replace('5:ES256', '5:ES257'),
      valid.replace(`20:${PK1_KID}`, `20:${SK1_KID}`),
      valid.replace(`22:${CHALLENGE_ID}`, '0:'),
      valid.replace(`43:${RSA_CHALLENGE_NONCE}`, '0:'),
    ]
    for (const candidate of bad) {
      expect(parsePreAuthKeyPopRaw(candidate), JSON.stringify(candidate.slice(0, 60))).toBeNull()
    }
    expect(parsePreAuthKeyPopRaw(buildSignV3PreRaw(preBaseParts))).toBeNull()
  })
})
