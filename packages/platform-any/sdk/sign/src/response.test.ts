import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import * as contractResponseSign from '@walnut/contract/response-sign'
import { describe, expect, it } from 'vitest'
import {
  buildResponseSignRaw,
  buildResponseSignRawV3,
  deriveResponseSignDeviceKey,
  deriveResponseSignKey,
  deriveSignV2ResponseKey,
  generateResponseSignNonce,
  isResponseSignHmacHex,
  parseResponseSignHeader,
  RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_EPOCH_MS,
  RESPONSE_SIGN_EPOCH_TOLERANCE,
  RESPONSE_SIGN_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_RAW_PREFIX,
  RESPONSE_SIGN_V3_RAW_PREFIX,
  RESPONSE_SIGN_VERSION,
  responseSignEpoch,
  responseSignEpochForKid,
  responseSignHmacHex,
  responseSignHmacMatches,
  sha256HexOfText,
} from './response'

/**
 * 响应签纯协议（自 `@walnut/request/src/response-sign.ts` 收敛到 `@walnut/sign-sdk/response`）：
 * kResp / kRespDevice 派生、resp-v2 raw、envelope / epoch、HMAC 比对，全部与 Node crypto 独立对拍。
 * 同一组固定向量在 request / server 测试中断言（跨层对拍）。
 */
const SESSION_KEY = 'cmVzcG9uc2Utc2lnbi1zZXNzaW9uLXJvb3QtMzJieXRlcyEh'
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const KID = `e${EPOCH}`
const NOW = EPOCH * RESPONSE_SIGN_EPOCH_MS + 60_000
const NONCE = '0123456789abcdef0123456789abcdef'
const BODY_TEXT = '{"data":{"ok":true,"n":1},"code":20000,"msg":"response.20000","requestId":"r1"}'

function hexOf(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

function nodeKey(info: string, ikm: Buffer, salt: string): Buffer {
  return Buffer.from(
    hkdfSync('sha256', ikm, Buffer.from(salt, 'utf8'), Buffer.from(info, 'utf8'), 32),
  )
}

describe('response protocol constants（真源 = @walnut/contract/response-sign）', () => {
  it('raw 前缀 / info 前缀 / 版本 / v3 常量与 contract 一致；v3 raw 为同一函数引用', () => {
    expect(RESPONSE_SIGN_RAW_PREFIX).toBe(contractResponseSign.RESPONSE_SIGN_RAW_PREFIX)
    expect(RESPONSE_SIGN_HKDF_INFO_PREFIX).toBe(contractResponseSign.RESPONSE_SIGN_HKDF_INFO_PREFIX)
    expect(RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX).toBe(
      contractResponseSign.RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX,
    )
    expect(RESPONSE_SIGN_VERSION).toBe(contractResponseSign.RESPONSE_SIGN_VERSION)
    expect(RESPONSE_SIGN_V3_RAW_PREFIX).toBe(contractResponseSign.RESPONSE_SIGN_V3_RAW_PREFIX)
    const v3Input = {
      method: 'post',
      path: '/auth/keys',
      requestNonce: NONCE,
      status: 200,
      bodySha256Hex: 'c'.repeat(64),
    }
    expect(buildResponseSignRawV3(v3Input)).toBe(
      contractResponseSign.buildResponseSignRawV3(v3Input),
    )
    expect(RESPONSE_SIGN_EPOCH_MS).toBe(12 * 60 * 60 * 1000)
    expect(RESPONSE_SIGN_EPOCH_TOLERANCE).toBe(1)
  })
})

describe('resp-v2 raw / body hash / envelope / epoch', () => {
  it('buildResponseSignRaw：`resp-v2\\n<len>:<nonce>\\n<len>:<status>\\n<len>:<bodyHash>\\n`', () => {
    const bodyHash = sha256HexOfText(BODY_TEXT)
    expect(bodyHash).toBe(createHash('sha256').update(BODY_TEXT, 'utf8').digest('hex'))
    const raw = buildResponseSignRaw({ requestNonce: NONCE, status: 200, bodySha256Hex: bodyHash })
    expect(raw).toBe(`resp-v2\n32:${NONCE}\n3:200\n64:${bodyHash}\n`)
    // 非 ASCII nonce 用 UTF-8 字节长度（不是 UTF-16 长度）
    expect(buildResponseSignRaw({ requestNonce: '€', status: 200, bodySha256Hex: 'ab' })).toBe(
      'resp-v2\n3:€\n3:200\n2:ab\n',
    )
  })

  it('parseResponseSignHeader 接受 v2 / v3 并返回 version / epoch；非法拒绝', () => {
    expect(parseResponseSignHeader(`v2.${KID}.${'a'.repeat(64)}`)).toEqual({
      version: 'v2',
      kid: KID,
      epoch: EPOCH,
      hmac: 'a'.repeat(64),
    })
    expect(parseResponseSignHeader(`v3.${KID}.${'b'.repeat(64)}`)).toMatchObject({
      version: 'v3',
      kid: KID,
      epoch: EPOCH,
    })
    for (const bad of [
      undefined,
      '',
      `v1.e20452.${'a'.repeat(64)}`,
      `v4.${KID}.${'a'.repeat(64)}`,
      `v2.${KID}.${'A'.repeat(64)}`,
      `v2.${KID}.${'a'.repeat(63)}`,
      `v3.e-1.${'b'.repeat(64)}`,
    ]) {
      expect(parseResponseSignHeader(bad)).toBeNull()
    }
    expect(responseSignEpochForKid(KID)).toBe(EPOCH)
    expect(responseSignEpochForKid('sk1-xxx')).toBeNull()
    expect(responseSignEpoch(NOW)).toBe(EPOCH)
  })

  it('generateResponseSignNonce：32 位小写 hex 且每次不同', () => {
    const a = generateResponseSignNonce()
    const b = generateResponseSignNonce()
    expect(a).toMatch(/^[0-9a-f]{32}$/)
    expect(b).toMatch(/^[0-9a-f]{32}$/)
    expect(a).not.toBe(b)
  })
})

describe('kResp / kRespDevice 派生（与 Node hkdfSync 独立对拍）', () => {
  it('kResp：HKDF(SHA256(sessionKeyBytes), aesKey, "walnut-reqsign-v2:resp:<epoch>") 固定向量', () => {
    const expected = hexOf(
      nodeKey(
        `walnut-reqsign-v2:resp:${EPOCH}`,
        createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest(),
        AES_KEY,
      ),
    )
    expect(expected).toBe('fe086b85df5f8c32eb4eeba2681ccd2ffd30665b5525042e3db9ac657e5207f6')
    expect(hexOf(deriveSignV2ResponseKey(SESSION_KEY, AES_KEY, EPOCH))).toBe(expected)
    expect(deriveResponseSignKey).toBe(deriveSignV2ResponseKey)
    // 不同 epoch 域分离
    expect(hexOf(deriveSignV2ResponseKey(SESSION_KEY, AES_KEY, EPOCH + 1))).not.toBe(expected)
  })

  it('kRespDevice：HKDF(SHA256(UTF8(aesKey)), aesKey, "walnut-reqsign-v2:anon:resp:<epoch>") 固定向量', () => {
    const expected = hexOf(
      nodeKey(
        `walnut-reqsign-v2:anon:resp:${EPOCH}`,
        createHash('sha256').update(Buffer.from(AES_KEY, 'utf8')).digest(),
        AES_KEY,
      ),
    )
    expect(expected).toBe('1a1e9dd0ab98822e4208d397b39481ffd411d0bb999d35b8bdecc595606c1392')
    expect(hexOf(deriveResponseSignDeviceKey(AES_KEY, EPOCH))).toBe(expected)
    expect(hexOf(deriveResponseSignDeviceKey(AES_KEY, EPOCH))).not.toBe(
      hexOf(deriveSignV2ResponseKey(SESSION_KEY, AES_KEY, EPOCH)),
    )
  })

  it('参数防线：空 sessionKey / aesKey、非法 epoch 抛出', () => {
    expect(() => deriveSignV2ResponseKey('', AES_KEY, EPOCH)).toThrow()
    expect(() => deriveSignV2ResponseKey(SESSION_KEY, '', EPOCH)).toThrow()
    expect(() => deriveSignV2ResponseKey(SESSION_KEY, AES_KEY, -1)).toThrow()
    expect(() => deriveSignV2ResponseKey(SESSION_KEY, AES_KEY, 1.5)).toThrow()
    expect(() => deriveSignV2ResponseKey('!!!', AES_KEY, EPOCH)).toThrow()
    expect(() => deriveResponseSignDeviceKey('', EPOCH)).toThrow()
    expect(() => deriveResponseSignDeviceKey(AES_KEY, -1)).toThrow()
  })
})

describe('响应签 HMAC 计算 / 常数时间比对', () => {
  it('responseSignHmacHex 与 Node HMAC 独立向量一致；isResponseSignHmacHex 严格 64 位小写', () => {
    const key = deriveSignV2ResponseKey(SESSION_KEY, AES_KEY, EPOCH)
    const raw = buildResponseSignRaw({
      requestNonce: NONCE,
      status: 200,
      bodySha256Hex: sha256HexOfText(BODY_TEXT),
    })
    const expected = createHmac('sha256', key).update(raw, 'utf8').digest('hex')
    expect(responseSignHmacHex(raw, key)).toBe(expected)
    expect(isResponseSignHmacHex(expected)).toBe(true)
    expect(isResponseSignHmacHex(expected.toUpperCase())).toBe(false)
    expect(isResponseSignHmacHex(expected.slice(0, 63))).toBe(false)
  })

  it('responseSignHmacMatches：正确签名 true；篡改 raw / key / hex 形态 false（不抛错）', () => {
    const key = deriveSignV2ResponseKey(SESSION_KEY, AES_KEY, EPOCH)
    const raw = buildResponseSignRaw({
      requestNonce: NONCE,
      status: 200,
      bodySha256Hex: sha256HexOfText(BODY_TEXT),
    })
    const expected = responseSignHmacHex(raw, key)
    expect(responseSignHmacMatches(raw, key, expected)).toBe(true)
    expect(responseSignHmacMatches(`${raw}x`, key, expected)).toBe(false)
    expect(responseSignHmacMatches(raw, key, `${expected.slice(0, 63)}0`)).toBe(false)
    expect(responseSignHmacMatches(raw, key, expected.toUpperCase())).toBe(false)
    expect(responseSignHmacMatches(raw, key, 'short')).toBe(false)
    const otherKey = deriveSignV2ResponseKey(SESSION_KEY, AES_KEY, EPOCH + 1)
    expect(responseSignHmacMatches(raw, otherKey, expected)).toBe(false)
  })
})
