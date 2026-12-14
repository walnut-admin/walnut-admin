import { describe, expect, it } from 'vitest'
import { describeQrPayloadFailure, parseQrLoginPayload, QR_LOGIN_PAYLOAD_PREFIX } from './payload'

const TICKET = 'a'.repeat(43)

describe('parseQrLoginPayload', () => {
  it('接受固定形状 walnut-admin://auth/qr#t=<ticket>', () => {
    expect(parseQrLoginPayload(`${QR_LOGIN_PAYLOAD_PREFIX}${TICKET}`)).toEqual({
      ok: true,
      ticket: TICKET,
    })
  })

  it('首尾空白不影响解析（部分扫码器会带换行）', () => {
    expect(parseQrLoginPayload(`  \n${QR_LOGIN_PAYLOAD_PREFIX}${TICKET}\t `)).toEqual({
      ok: true,
      ticket: TICKET,
    })
  })

  it('空内容 / 非字符串按 empty 处理', () => {
    expect(parseQrLoginPayload('')).toEqual({ ok: false, reason: 'empty' })
    expect(parseQrLoginPayload('   ')).toEqual({ ok: false, reason: 'empty' })
    expect(parseQrLoginPayload(null)).toEqual({ ok: false, reason: 'empty' })
    expect(parseQrLoginPayload(undefined)).toEqual({ ok: false, reason: 'empty' })
  })

  it('其它协议 / 非本系统二维码 → unsupported', () => {
    expect(parseQrLoginPayload('https://admin.example/login')).toEqual({
      ok: false,
      reason: 'unsupported',
    })
    expect(parseQrLoginPayload(`walnut-admin://auth/device#t=${TICKET}`)).toEqual({
      ok: false,
      reason: 'unsupported',
    })
  })

  it('协议大小写敏感：WALNUT-ADMIN:// 不认', () => {
    expect(parseQrLoginPayload(`WALNUT-ADMIN://auth/qr#t=${TICKET}`)).toEqual({
      ok: false,
      reason: 'unsupported',
    })
    expect(parseQrLoginPayload(`Walnut-Admin://auth/qr#t=${TICKET}`)).toEqual({
      ok: false,
      reason: 'unsupported',
    })
  })

  it('ticket 放进 query / path 或为空 → missing-ticket', () => {
    expect(parseQrLoginPayload(`walnut-admin://auth/qr?t=${TICKET}`)).toEqual({
      ok: false,
      reason: 'missing-ticket',
    })
    expect(parseQrLoginPayload('walnut-admin://auth/qr')).toEqual({
      ok: false,
      reason: 'missing-ticket',
    })
    expect(parseQrLoginPayload(`${QR_LOGIN_PAYLOAD_PREFIX}`)).toEqual({
      ok: false,
      reason: 'missing-ticket',
    })
  })

  it('ticket 夹带额外参数 / 非 base64url 字符 / 超长 → malformed', () => {
    expect(parseQrLoginPayload(`${QR_LOGIN_PAYLOAD_PREFIX}${TICKET}&x=1`)).toEqual({
      ok: false,
      reason: 'malformed',
    })
    expect(parseQrLoginPayload(`${QR_LOGIN_PAYLOAD_PREFIX}${TICKET}#extra`)).toEqual({
      ok: false,
      reason: 'malformed',
    })
    expect(parseQrLoginPayload(`${QR_LOGIN_PAYLOAD_PREFIX}ticket+with/slash=`)).toEqual({
      ok: false,
      reason: 'malformed',
    })
    expect(parseQrLoginPayload(`${QR_LOGIN_PAYLOAD_PREFIX}${'a'.repeat(513)}`)).toEqual({
      ok: false,
      reason: 'malformed',
    })
  })

  it('失败原因有对应中文文案', () => {
    for (const reason of ['empty', 'missing-ticket', 'malformed', 'unsupported'] as const) {
      expect(describeQrPayloadFailure(reason)).not.toBe('')
    }
    expect(describeQrPayloadFailure('unsupported')).toContain('不是')
  })
})
