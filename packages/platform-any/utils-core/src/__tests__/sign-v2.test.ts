import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import {
  buildSignV2Info,
  buildSignV2Raw,
  formatSignV2Envelope,
  normalizeSignV2ContentType,
  parseSignV2Envelope,
  SIGN_V2_EPOCH_MS,
  signV2EpochForKid,
  signV2EpochForTimestamp,
  signV2EpochsForVerification,
  signV2KidForEpoch,
  utf8ByteLength,
} from '../sign-raw'

const sha256Hex = (value: string | Uint8Array): string =>
  createHash('sha256').update(value).digest('hex')

const TIMESTAMP = 1797744000000
const NONCE = '0123456789abcdef0123456789abcdef'
const EPOCH = Math.floor(TIMESTAMP / SIGN_V2_EPOCH_MS)
const KID = `e${EPOCH}`

/** 在测试里按协议文字独立拼一遍，避免「用实现验证实现」。 */
function expectedRaw(fields: readonly string[]): string {
  return `v2\n${fields.map((field) => `${Buffer.byteLength(field, 'utf8')}:${field}\n`).join('')}`
}

describe('canonical v2（长度前缀字段序列）', () => {
  it('空 body / 无 query / 无票：字段顺序与长度前缀逐字节固定', () => {
    const emptyHash = sha256Hex('')
    const raw = buildSignV2Raw({
      method: 'get',
      path: '/system/user/me',
      bodySha256Hex: emptyHash,
      timestamp: TIMESTAMP,
      nonce: NONCE,
      kid: KID,
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36',
    })

    expect(raw).toBe(
      expectedRaw([
        'GET',
        '/system/user/me',
        '',
        '',
        emptyHash,
        String(TIMESTAMP),
        NONCE,
        KID,
        '',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36',
      ]),
    )
    expect(raw.startsWith('v2\n')).toBe(true)
    expect(raw.endsWith('\n')).toBe(true)
    expect(raw.split('\n').slice(1, -1)).toHaveLength(10)
  })

  it('jSON body：只以实际 wire 字节的 SHA-256 出现（不扁平化、不重排/重序列化）', () => {
    const wire1 = '{"a.b":1}'
    const wire2 = '{"a":{"b":1}}'
    const raw1 = buildSignV2Raw({
      method: 'POST',
      path: '/system/demo',
      contentType: 'Application/JSON; charset=utf-8',
      bodySha256Hex: sha256Hex(wire1),
      timestamp: TIMESTAMP,
      nonce: NONCE,
      kid: KID,
      ua: 'ua',
    })
    const raw2 = buildSignV2Raw({
      method: 'POST',
      path: '/system/demo',
      contentType: 'application/json',
      bodySha256Hex: sha256Hex(wire2),
      timestamp: TIMESTAMP,
      nonce: NONCE,
      kid: KID,
      ua: 'ua',
    })

    // 扁平碰撞反例：v1 扁平化会撞的两份 body，在 v2 下 hash / canonical 都不同。
    expect(sha256Hex(wire1)).not.toBe(sha256Hex(wire2))
    expect(raw1).not.toBe(raw2)
    // content-type 归一后相同（参数 / 大小写不进 canonical）。
    expect(raw1.split('\n')[4]).toBe('16:application/json')
    expect(raw2.split('\n')[4]).toBe('16:application/json')
    // 键序 / 空白不同的同一 JSON 也得到不同 body hash（签实际 wire）。
    expect(sha256Hex('{"a":1,"b":2}')).not.toBe(sha256Hex('{"b":2,"a":1}'))
    expect(sha256Hex('{"a":1}')).not.toBe(sha256Hex('{ "a": 1 }'))
  })

  it('body 原文含换行 / 冒号 / 中文：长度前缀按 UTF-8 字节，字段边界不可伪造', () => {
    const raw = buildSignV2Raw({
      method: 'POST',
      path: '/system/upload',
      contentType: 'application/json',
      bodySha256Hex: sha256Hex('{"note":"a:b\\nc 中文"}'),
      timestamp: TIMESTAMP,
      nonce: NONCE,
      kid: KID,
      ticketId: 'st_abc.def',
      ua: 'ua-中文',
    })
    // 中文：`ua-` 3 字节 + 中文 6 字节 = 9；ticketId `st_abc.def` 10 字节。
    expect(raw).toContain('\n9:ua-中文\n')
    expect(raw).toContain('\n10:st_abc.def\n')
  })

  it('ticketId 参与 canonical：无票 vs 有票不同', () => {
    const base = {
      method: 'POST',
      path: '/system/sensitive',
      bodySha256Hex: sha256Hex('{}'),
      timestamp: TIMESTAMP,
      nonce: NONCE,
      kid: KID,
      ua: 'ua',
    }
    const without = buildSignV2Raw(base)
    const withTicket = buildSignV2Raw({ ...base, ticketId: 'st_abcdef' })
    expect(without).not.toBe(withTicket)
    expect(withTicket).toContain('\n9:st_abcdef\n')
    expect(without).toContain('\n0:\n2:ua\n')
  })

  it('非法 bodySha256Hex 直接抛错（不静默签空 hash）', () => {
    expect(() =>
      buildSignV2Raw({
        method: 'GET',
        path: '/',
        bodySha256Hex: '',
        timestamp: TIMESTAMP,
        nonce: NONCE,
        kid: KID,
        ua: 'ua',
      }),
    ).toThrow(/bodySha256Hex/)
  })
})

describe('content-type 归一', () => {
  it('小写媒体类型 / 去参数 / 去空白 / 缺省空串', () => {
    expect(normalizeSignV2ContentType('application/json')).toBe('application/json')
    expect(normalizeSignV2ContentType('Application/JSON; charset=UTF-8')).toBe('application/json')
    expect(normalizeSignV2ContentType('  application/json ;boundary=x ')).toBe('application/json')
    expect(normalizeSignV2ContentType(undefined)).toBe('')
    expect(normalizeSignV2ContentType('')).toBe('')
  })
})

describe('epoch / kid', () => {
  it('epoch = floor(timestamp / 12h)，kid = e<epoch>', () => {
    expect(SIGN_V2_EPOCH_MS).toBe(12 * 60 * 60 * 1000)
    expect(signV2EpochForTimestamp(TIMESTAMP)).toBe(EPOCH)
    expect(signV2KidForEpoch(EPOCH)).toBe(KID)
    expect(signV2EpochForKid(KID)).toBe(EPOCH)
    expect(signV2EpochForKid(`e${EPOCH}`)).toBe(EPOCH)
    expect(signV2KidForEpoch(signV2EpochForTimestamp(0))).toBe('e0')
  })

  it('严格 kid 形态：非 e<十进制> / 前导零 / 注入一律 null', () => {
    for (const bad of [
      '',
      'e',
      'e-1',
      'e01',
      'e1.5',
      'e1a',
      'E1',
      'e1 ',
      'v1.e1',
      'e9999999999999999',
    ]) {
      expect(signV2EpochForKid(bad), bad).toBeNull()
    }
  })

  it('服务端可接受 epoch：current + previous + 已通过时间窗的 timestamp epoch', () => {
    const now = TIMESTAMP
    // 正常请求：只接受 current 与 previous。
    expect(signV2EpochsForVerification(now, now)).toEqual([EPOCH - 1, EPOCH])
    // 刚跨进新 epoch 120s 内：旧 timestamp（上一 epoch）仍被接受（previous）。
    expect(signV2EpochsForVerification(now, now - 60_000)).toEqual([EPOCH - 1, EPOCH])
    // epoch 末尾 60s 内、客户端时间戳已进入下一 epoch：接受下一相邻 epoch。
    const nearBoundary = EPOCH * SIGN_V2_EPOCH_MS + SIGN_V2_EPOCH_MS - 10_000
    expect(signV2EpochsForVerification(nearBoundary, nearBoundary + 30_000)).toEqual([
      EPOCH - 1,
      EPOCH,
      EPOCH + 1,
    ])
    // 更早 epoch（错 kid）不在集合里。
    expect(signV2EpochsForVerification(now, now)).not.toContain(EPOCH - 2)
    expect(signV2EpochsForVerification(now, now)).not.toContain(EPOCH + 1)
  })
})

describe('x-Sign v2 信封', () => {
  it('format / parse 往返；v1 裸 hex / v1.* / 畸形均不匹配', () => {
    const hmac = 'a'.repeat(64)
    const envelope = formatSignV2Envelope(KID, hmac)
    expect(envelope).toBe(`v2.${KID}.${hmac}`)
    expect(parseSignV2Envelope(envelope)).toEqual({ kid: KID, epoch: EPOCH, hmac })
    expect(parseSignV2Envelope(hmac)).toBeNull()
    expect(parseSignV2Envelope(`v1.${KID}.${hmac}`)).toBeNull()
    expect(parseSignV2Envelope(`v2.${KID}.${'A'.repeat(64)}`)).toBeNull()
    expect(parseSignV2Envelope(`v2.${KID}.${hmac}.extra`)).toBeNull()
    expect(parseSignV2Envelope(`v2.${KID}.${'a'.repeat(63)}`)).toBeNull()
    expect(parseSignV2Envelope(`v2.e01.${hmac}`)).toBeNull()
  })
})

describe('hKDF purpose info', () => {
  it('请求 / 匿名请求 / 响应 / ticket 四域互不相同', () => {
    const values = [
      buildSignV2Info('request', 1),
      buildSignV2Info('anonymous-request', 1),
      buildSignV2Info('response', 1),
      buildSignV2Info('ticket', 1),
    ]
    expect(new Set(values).size).toBe(4)
    expect(values).toEqual([
      'walnut-reqsign-v2:req:1',
      'walnut-reqsign-v2:anon:req:1',
      'walnut-reqsign-v2:resp:1',
      'walnut-reqsign-v2:ticket:1',
    ])
  })
})

describe('utf8ByteLength', () => {
  it('aSCII / 2 字节 / 3 字节 / 4 字节（emoji 代理对）与 Buffer.byteLength 一致', () => {
    for (const sample of ['', 'abc', '中文', 'aé', '😀', 'a😀b中文']) {
      expect(utf8ByteLength(sample), sample).toBe(Buffer.byteLength(sample, 'utf8'))
    }
  })
})
