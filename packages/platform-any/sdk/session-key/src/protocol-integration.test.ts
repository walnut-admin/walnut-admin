import type { StoredSessionKey } from './index'
import { createP256Provider, verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import {
  buildSessionKeyPopRaw,
  buildSignV3Raw,
  formatSignV3Envelope,
  parseSessionKeyPopRaw,
  parseSignV3Envelope,
  prepareSignV3Request,
} from '@walnut/sign-sdk/protocol'
import { describe, expect, it } from 'vitest'
import {
  readPendingRotation,
  toSessionKeyLogView,
  toSessionKeyPublicRecord,
  validateStoredSessionKey,
} from './index'

/**
 * Golden 向量：**逐字节硬编码**期望原文（不调用 SDK 生成期望值）。
 * 与 `@walnut/sign-sdk/protocol` / server 的 v3 验签共享同一 canonical；任何字段顺序 / 长度前缀 /
 * 尾随 LF 的漂移都会在这里失败。向量值见 p256 ADR §4.2 / §3.3。
 */
const GOLDEN_V3_RAW =
  'v3\n3:GET\n8:/auth/me\n27:q=%E4%B8%AD%E6%96%87&page=1\n0:\n' +
  '64:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\n' +
  '13:1766000000000\n32:0123456789abcdef0123456789abcdef\n20:sk1-AbCdEfGhIjKlMnOp\n' +
  '32:0123456789abcdef0123456789abcdef\n5:tkt_7\n22:WalnutAdmin/1.0 (Test)\n'

const GOLDEN_POP_RAW =
  'walnut-session-key-pop-v1\n6:rotate\n32:0123456789abcdef0123456789abcdef\n' +
  '6:user-1\n8:device-1\n20:sk1-AbCdEfGhIjKlMnOp\n5:ES256\n' +
  '64:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n' +
  '20:sk1-ZzYyXxWwVvUuTtSs\n35:sc_0123456789abcdef0123456789abcdef\n' +
  '36:Y2hhbGxlbmdlLTAxMjM0NTY3ODkwYWJjZGVm\n13:1766000000000\n13:1766000120000\n'

const GOLDEN_KID = 'sk1-AbCdEfGhIjKlMnOp'
const GOLDEN_SID = '0123456789abcdef0123456789abcdef'
const GOLDEN_NONCE = '0123456789abcdef0123456789abcdef'
const GOLDEN_TS = 1766000000000
const GOLDEN_UA = 'WalnutAdmin/1.0 (Test)'

describe('golden：v3 canonical / 信封 / PoP（与 protocol 共享实现逐字节一致）', () => {
  it('buildSignV3Raw 输出硬编码 golden（空 body、GET、query、ticket、UA、sid）', () => {
    const raw = buildSignV3Raw({
      method: 'GET',
      path: '/auth/me',
      query: 'q=%E4%B8%AD%E6%96%87&page=1',
      bodySha256Hex: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      timestamp: GOLDEN_TS,
      nonce: GOLDEN_NONCE,
      kid: GOLDEN_KID,
      sid: GOLDEN_SID,
      ticketId: 'tkt_7',
      ua: GOLDEN_UA,
    })
    expect(raw).toBe(GOLDEN_V3_RAW)
    expect(raw.endsWith('\n')).toBe(true)
  })

  it('prepareSignV3Request 与 golden 对齐（headers 读 ticket；context 提供 ts/nonce/kid/sid）', () => {
    const prepared = prepareSignV3Request(
      {
        method: 'get',
        path: '/auth/me',
        query: 'q=%E4%B8%AD%E6%96%87&page=1',
        wireBody: null,
        headers: { 'x-sign-ticket': 'tkt_7', 'content-type': 'application/json' },
      },
      { timestamp: GOLDEN_TS, nonce: GOLDEN_NONCE, kid: GOLDEN_KID, sid: GOLDEN_SID },
      GOLDEN_UA,
    )
    expect(prepared.raw).toBe(GOLDEN_V3_RAW)
    expect(prepared.ticketId).toBe('tkt_7')
    expect(prepared.contentType).toBe('')
    expect(prepared.headers).toEqual({
      'X-Sign-Version': '3',
      'X-Timestamp': String(GOLDEN_TS),
      'X-Nonce': GOLDEN_NONCE,
    })
  })

  it('v3 信封 format / parse roundtrip；非法形态返回 null / 抛错', () => {
    const signature = 'A'.repeat(86)
    const envelope = formatSignV3Envelope(GOLDEN_KID, signature)
    expect(envelope).toBe(`v3.${GOLDEN_KID}.${signature}`)
    expect(parseSignV3Envelope(envelope)).toEqual({ kid: GOLDEN_KID, signature })
    expect(parseSignV3Envelope(`v2.${GOLDEN_KID}.${signature}`)).toBeNull()
    expect(parseSignV3Envelope(`${envelope} `)).toBeNull()
    expect(() => formatSignV3Envelope('sk1-short', signature)).toThrowError(RangeError)
    expect(() => formatSignV3Envelope(GOLDEN_KID, 'short')).toThrowError(RangeError)
  })

  it('buildSessionKeyPopRaw 输出硬编码 golden；parseSessionKeyPopRaw 往返', () => {
    const parts = {
      purpose: 'rotate' as const,
      sid: GOLDEN_SID,
      userId: 'user-1',
      deviceId: 'device-1',
      kid: GOLDEN_KID,
      alg: 'ES256',
      spkiSha256Hex: 'a'.repeat(64),
      previousKid: 'sk1-ZzYyXxWwVvUuTtSs',
      challengeId: 'sc_0123456789abcdef0123456789abcdef',
      challenge: 'Y2hhbGxlbmdlLTAxMjM0NTY3ODkwYWJjZGVm',
      issuedAt: GOLDEN_TS,
      expiresAt: GOLDEN_TS + 120_000,
    }
    const raw = buildSessionKeyPopRaw(parts)
    expect(raw).toBe(GOLDEN_POP_RAW)
    expect(parseSessionKeyPopRaw(raw)).toEqual(parts)

    // 域分离：PoP 与 v3 canonical 首行不同，不能互相冒用。
    expect(GOLDEN_POP_RAW.startsWith('walnut-session-key-pop-v1\n')).toBe(true)
    expect(GOLDEN_V3_RAW.startsWith('v3\n')).toBe(true)
    // register 不得带 previousKid；rotate 必须带有效 previousKid。
    expect(() => buildSessionKeyPopRaw({ ...parts, purpose: 'register' })).toThrowError(RangeError)
    expect(() => buildSessionKeyPopRaw({ ...parts, previousKid: parts.kid })).toThrowError(
      RangeError,
    )
  })

  it('真实 ES256：PoP 签名不能通过 v3 canonical 验签（反之亦然）；同一原文可验证', async () => {
    const provider = createP256Provider()
    const pair = await provider.generateKeyPair({ extractablePrivate: false })
    const spki = pair.spki
    const popParts = {
      purpose: 'register' as const,
      sid: GOLDEN_SID,
      userId: 'user-1',
      deviceId: 'device-1',
      kid: pair.kid,
      alg: 'ES256',
      spkiSha256Hex: pair.fp,
      previousKid: '',
      challengeId: 'sc_0123456789abcdef0123456789abcdef',
      challenge: 'Y2hhbGxlbmdlLTAxMjM0NTY3ODkwYWJjZGVm',
      issuedAt: GOLDEN_TS,
      expiresAt: GOLDEN_TS + 120_000,
    }
    const popRaw = buildSessionKeyPopRaw(popParts)
    const v3Raw = buildSignV3Raw({
      method: 'POST',
      path: '/x',
      bodySha256Hex: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      timestamp: GOLDEN_TS,
      nonce: GOLDEN_NONCE,
      kid: pair.kid,
      sid: GOLDEN_SID,
      ua: GOLDEN_UA,
    })
    const popSig = await provider.sign({ privateKey: pair.privateKey, message: popRaw })
    const v3Sig = await provider.sign({ privateKey: pair.privateKey, message: v3Raw })
    expect(await verifyP256Sha256(spki, popRaw, popSig)).toBe(true)
    expect(await verifyP256Sha256(spki, v3Raw, v3Sig)).toBe(true)
    expect(await verifyP256Sha256(spki, v3Raw, popSig)).toBe(false)
    expect(await verifyP256Sha256(spki, popRaw, v3Sig)).toBe(false)
  })
})

describe('record 校验与脱敏视图', () => {
  it('非对象 / 版本 / sid / 字段缺失的错误被定位；rotation 问题带前缀、不掩盖 active 问题', () => {
    expect(validateStoredSessionKey(null)).toEqual(['not-object'])
    expect(validateStoredSessionKey({ v: 2 })).toEqual(
      expect.arrayContaining([
        'version',
        'sid',
        'kid',
        'alg',
        'spki',
        'fp',
        'material',
        'created-at',
        'expires-at',
      ]),
    )
    const fake = {
      v: 1,
      sid: GOLDEN_SID,
      kid: GOLDEN_KID,
      alg: 'ES256',
      spki: 'AAAA',
      fp: 'a'.repeat(64),
      createdAt: 1,
      expiresAt: 2,
      material: {},
      state: 'active',
      rotation: { kid: 'bad', alg: 'ES256' },
    } as unknown as StoredSessionKey
    const issues = validateStoredSessionKey(fake, GOLDEN_SID)
    expect(issues).toContain('kid-mismatch')
    expect(issues.some((issue) => issue.startsWith('rotation:'))).toBe(true)
    expect(issues).not.toContain('material')
    expect(readPendingRotation(fake)).toBeNull()
    const { rotation: _dropped, ...withoutRotation } = fake
    expect(validateStoredSessionKey(withoutRotation, GOLDEN_SID)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/^rotation:/)]),
    )
  })

  it('public / log 视图不包含 material；log 视图不含 SPKI / sid / fp', () => {
    const record = {
      v: 1,
      sid: GOLDEN_SID,
      kid: GOLDEN_KID,
      alg: 'ES256',
      spki: 'spki-material-placeholder',
      fp: 'a'.repeat(64),
      createdAt: 1,
      expiresAt: 2,
      material: { secret: 'do-not-print' },
      state: 'active',
      rotation: {
        kid: 'sk1-ZzYyXxWwVvUuTtSs',
        alg: 'ES256',
        spki: 'next-spki',
        fp: 'b'.repeat(64),
        createdAt: 1,
        expiresAt: 2,
        material: { secret: 'next-secret' },
        previousKid: GOLDEN_KID,
        startedAt: 1,
      },
    } as StoredSessionKey
    const log = toSessionKeyLogView(record)
    expect(log).toEqual({
      v: 1,
      kid: GOLDEN_KID,
      alg: 'ES256',
      createdAt: 1,
      expiresAt: 2,
      state: 'active',
      pendingRotationKid: 'sk1-ZzYyXxWwVvUuTtSs',
    })
    expect(JSON.stringify(log)).not.toContain('do-not-print')
    expect(JSON.stringify(log)).not.toContain('spki-material-placeholder')
    const publicRecord = toSessionKeyPublicRecord(record)
    expect('material' in publicRecord).toBe(false)
    expect('rotation' in publicRecord).toBe(false)
    expect(publicRecord.pendingRotationKid).toBe('sk1-ZzYyXxWwVvUuTtSs')
    expect(publicRecord.spki).toBe('spki-material-placeholder')
  })
})
