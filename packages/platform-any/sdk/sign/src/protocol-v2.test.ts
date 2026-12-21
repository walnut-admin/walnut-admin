import * as utilsSignRaw from '@walnut/utils/sign-raw'
import { describe, expect, it } from 'vitest'
import {
  buildSignV2Info,
  buildSignV2Raw,
  formatSignV2Envelope,
  MINIAPP_SIGN_UA,
  normalizeRequestTarget,
  normalizeSignV2ContentType,
  parseSignV2Envelope,
  readSignHeader,
  resolveSignV2WireBody,
  SIGN_V2_EPOCH_MS,
  SIGN_V2_VERSION,
  signV2EpochForKid,
  signV2EpochForTimestamp,
  signV2KidForEpoch,
  utf8ByteLength,
} from './protocol'

const TIMESTAMP = 1_760_000_000_000
const NONCE = 'a'.repeat(32)
const EPOCH = signV2EpochForTimestamp(TIMESTAMP)

/**
 * v2 canonical / epoch / envelope 的**单真源**断言：`@walnut/sign-sdk/protocol` 只 re-export
 * `@walnut/utils/sign-raw`（不复制第二份实现），v3 / server 消费同一份函数。
 */
describe('v2 协议 helper：protocol re-export 与 @walnut/utils/sign-raw 同一真源', () => {
  it('零逻辑转发到 @walnut/utils/sign-raw（输出逐字节一致，不是复制实现）', () => {
    const parts = {
      method: 'POST',
      path: '/x',
      query: 'b=2&a=1',
      contentType: 'application/json',
      bodySha256Hex: 'a'.repeat(64),
      timestamp: TIMESTAMP,
      nonce: NONCE,
      kid: `e${EPOCH}`,
      ticketId: 'st_unit',
      ua: MINIAPP_SIGN_UA,
    }
    expect(buildSignV2Raw(parts)).toBe(utilsSignRaw.buildSignV2Raw(parts))
    expect(buildSignV2Info('request', EPOCH)).toBe(utilsSignRaw.buildSignV2Info('request', EPOCH))
    expect(formatSignV2Envelope(`e${EPOCH}`, 'b'.repeat(64))).toBe(
      utilsSignRaw.formatSignV2Envelope(`e${EPOCH}`, 'b'.repeat(64)),
    )
    expect(parseSignV2Envelope(`v2.e${EPOCH}.${'b'.repeat(64)}`)).toEqual(
      utilsSignRaw.parseSignV2Envelope(`v2.e${EPOCH}.${'b'.repeat(64)}`),
    )
    expect(normalizeSignV2ContentType(' APPLICATION/JSON ; charset=utf-8 ')).toBe(
      utilsSignRaw.normalizeSignV2ContentType(' APPLICATION/JSON ; charset=utf-8 '),
    )
    expect(resolveSignV2WireBody({ a: 1 }, 'application/json')).toEqual(
      utilsSignRaw.resolveSignV2WireBody({ a: 1 }, 'application/json'),
    )
    expect(signV2EpochForTimestamp(TIMESTAMP)).toBe(utilsSignRaw.signV2EpochForTimestamp(TIMESTAMP))
    expect(signV2KidForEpoch(EPOCH)).toBe(utilsSignRaw.signV2KidForEpoch(EPOCH))
    expect(signV2EpochForKid(`e${EPOCH}`)).toBe(utilsSignRaw.signV2EpochForKid(`e${EPOCH}`))
    expect(MINIAPP_SIGN_UA).toBe(utilsSignRaw.MINIAPP_SIGN_UA)
    expect(SIGN_V2_VERSION).toBe(utilsSignRaw.SIGN_V2_VERSION)
    expect(SIGN_V2_EPOCH_MS).toBe(utilsSignRaw.SIGN_V2_EPOCH_MS)
  })

  it('buildSignV2Raw canonical：10 字段长度前缀 + 尾随 LF（与 utils 输出一致）', () => {
    const raw = buildSignV2Raw({
      method: 'post',
      path: '/system/user/me',
      query: 'b=2&a=1',
      contentType: 'application/json',
      bodySha256Hex: 'a'.repeat(64),
      timestamp: TIMESTAMP,
      nonce: NONCE,
      kid: `e${EPOCH}`,
      ticketId: 'st_unit',
      ua: MINIAPP_SIGN_UA,
    })
    expect(raw.startsWith('v2\n')).toBe(true)
    expect(raw.endsWith('\n')).toBe(true)
    expect(raw).toBe(
      utilsSignRaw.buildSignV2Raw({
        method: 'POST',
        path: '/system/user/me',
        query: 'b=2&a=1',
        contentType: 'application/json',
        bodySha256Hex: 'a'.repeat(64),
        timestamp: TIMESTAMP,
        nonce: NONCE,
        kid: `e${EPOCH}`,
        ticketId: 'st_unit',
        ua: MINIAPP_SIGN_UA,
      }),
    )
    expect(raw).toContain('\n4:POST\n')
    expect(raw).toContain('\n7:st_unit\n')
  })

  it('epoch / kid / info / envelope 往返（与 server 同公式）', () => {
    expect(signV2EpochForTimestamp(TIMESTAMP)).toBe(Math.floor(TIMESTAMP / SIGN_V2_EPOCH_MS))
    expect(signV2KidForEpoch(EPOCH)).toBe(`e${EPOCH}`)
    expect(signV2EpochForKid(`e${EPOCH}`)).toBe(EPOCH)
    expect(signV2EpochForKid('sk1-xxx')).toBeNull()
    expect(buildSignV2Info('request', EPOCH)).toBe(`walnut-reqsign-v2:req:${EPOCH}`)
    expect(buildSignV2Info('anonymous-request', EPOCH)).toBe(`walnut-reqsign-v2:anon:req:${EPOCH}`)
    expect(buildSignV2Info('response', EPOCH)).toBe(`walnut-reqsign-v2:resp:${EPOCH}`)
    const envelope = formatSignV2Envelope(`e${EPOCH}`, 'b'.repeat(64))
    expect(envelope).toBe(`v2.e${EPOCH}.${'b'.repeat(64)}`)
    expect(parseSignV2Envelope(envelope)).toEqual({
      kid: `e${EPOCH}`,
      epoch: EPOCH,
      hmac: 'b'.repeat(64),
    })
    expect(parseSignV2Envelope(`v1.e1.${'b'.repeat(64)}`)).toBeNull()
  })
})

describe('normalizeRequestTarget / content-type / wire body / utf8 长度', () => {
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

  it('content-type 归一 / wire body 解析 / UTF-8 长度', () => {
    expect(normalizeSignV2ContentType('application/json; charset=utf-8')).toBe('application/json')
    expect(normalizeSignV2ContentType(undefined)).toBe('')
    const resolved = resolveSignV2WireBody({ a: 1 }, 'application/json')
    expect(resolved).toEqual({
      ok: true,
      body: { text: '{"a":1}', contentType: 'application/json' },
    })
    expect(resolveSignV2WireBody('plain', undefined)).toMatchObject({ ok: false })
    expect(utf8ByteLength('中文🌰')).toBe(10)
  })

  it('readSignHeader 大小写不敏感 + 容忍 string[] 重复头', () => {
    expect(readSignHeader({ 'Content-Type': 'application/json' }, 'content-type')).toBe(
      'application/json',
    )
    expect(readSignHeader({ 'x-sign-ticket': ['st_1', 'st_2'] }, 'X-Sign-Ticket')).toBe('st_1')
    expect(readSignHeader(undefined, 'x-sign')).toBeUndefined()
  })
})
