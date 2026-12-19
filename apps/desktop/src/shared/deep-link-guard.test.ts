import { describe, expect, it } from 'vitest'
import {
  DEEP_LINK_MAX_INTENT_LENGTH,
  DEEP_LINK_MAX_TICKET_LENGTH,
  isValidDeepLinkParameter,
  sanitizeDesktopDeepLinkEvent,
} from './deep-link-guard'

const REF = '0123456789abcdef'
const TICKET = 'ticket_CANARY_do_not_leak'
const INTENT = 'intent_abc-123'
const CHALLENGE = 'challenge_xyz-789'

describe('isValidDeepLinkParameter', () => {
  it('只接受非空 base64url 文本且不超过上限', () => {
    expect(isValidDeepLinkParameter('abc_DEF-123', 16)).toBe(true)
    expect(isValidDeepLinkParameter('', 16)).toBe(false)
    expect(isValidDeepLinkParameter('a'.repeat(17), 16)).toBe(false)
    for (const bad of ['a b', 'a+b', 'a/b', 'a=b', '中文', 'a\nb']) {
      expect(isValidDeepLinkParameter(bad, 128)).toBe(false)
    }
  })
})

describe('sanitizeDesktopDeepLinkEvent', () => {
  it('重建 auth/device / auth/qr / qr/confirm 并丢弃未知字段', () => {
    expect(
      sanitizeDesktopDeepLinkEvent({
        route: 'auth/device',
        intent: INTENT,
        challenge: CHALLENGE,
        ref: REF,
        extra: 'ignored',
      }),
    ).toEqual({ route: 'auth/device', intent: INTENT, challenge: CHALLENGE, ref: REF })

    expect(
      sanitizeDesktopDeepLinkEvent({
        route: 'auth/qr',
        ticket: TICKET,
        ref: REF,
        url: 'walnut-admin://auth/qr#t=evil',
      }),
    ).toEqual({ route: 'auth/qr', ticket: TICKET, ref: REF })

    expect(sanitizeDesktopDeepLinkEvent({ route: 'qr/confirm', ticket: TICKET, ref: REF })).toEqual(
      {
        route: 'qr/confirm',
        ticket: TICKET,
        ref: REF,
      },
    )
  })

  it('非对象 / 未知路由 / 非法摘要拒绝', () => {
    for (const bad of [null, undefined, 'walnut-admin://auth/qr#t=x', [], 123]) {
      expect(sanitizeDesktopDeepLinkEvent(bad)).toBeNull()
    }
    expect(sanitizeDesktopDeepLinkEvent({ route: 'evil', ticket: TICKET, ref: REF })).toBeNull()
    expect(
      sanitizeDesktopDeepLinkEvent({ route: 'auth/qr', ticket: TICKET, ref: 'short' }),
    ).toBeNull()
    expect(
      sanitizeDesktopDeepLinkEvent({ route: 'auth/qr', ticket: TICKET, ref: '0123456789ABCDEF' }),
    ).toBeNull()
  })

  it('ticket 缺失 / 非法字符 / 超长 / query 样式拒绝', () => {
    for (const ticket of [
      undefined,
      '',
      'bad value',
      'bad%20value',
      'a+b',
      'a/b',
      'x'.repeat(DEEP_LINK_MAX_TICKET_LENGTH + 1),
    ]) {
      expect(sanitizeDesktopDeepLinkEvent({ route: 'auth/qr', ticket, ref: REF })).toBeNull()
    }
  })

  it('auth/device 缺参 / 超长拒绝', () => {
    expect(
      sanitizeDesktopDeepLinkEvent({ route: 'auth/device', intent: INTENT, ref: REF }),
    ).toBeNull()
    expect(
      sanitizeDesktopDeepLinkEvent({
        route: 'auth/device',
        intent: 'a'.repeat(DEEP_LINK_MAX_INTENT_LENGTH + 1),
        challenge: CHALLENGE,
        ref: REF,
      }),
    ).toBeNull()
  })
})
