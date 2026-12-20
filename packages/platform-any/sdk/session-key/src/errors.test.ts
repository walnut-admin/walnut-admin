import { describe, expect, it } from 'vitest'
import {
  isSessionKeyError,
  sanitizeSessionKeyReason,
  SessionKeyError,
  sessionKeyErrorFromUnknown,
} from './errors'

describe('sessionKeyError / 错误归一（不认业务策略，只做分类与保留 serverCode）', () => {
  it('基本形状：code / operation / serverCode / reason / retryable；toJSON 不含 cause 与原文', () => {
    const cause = new Error('Bearer secret-token at https://example.test/?sig=deadbeef')
    const error = new SessionKeyError('register-rejected', '[session-key] rejected', {
      operation: 'ensure',
      serverCode: 40127,
      reason: 'register_not_fresh',
      retryable: false,
      cause,
    })
    expect(error).toBeInstanceOf(Error)
    expect(isSessionKeyError(error)).toBe(true)
    expect(error.name).toBe('SessionKeyError')
    expect(error.code).toBe('register-rejected')
    expect(error.operation).toBe('ensure')
    expect(error.serverCode).toBe(40127)
    expect(error.reason).toBe('register_not_fresh')
    expect(error.retryable).toBe(false)
    expect(error.message).not.toContain('secret-token')
    const json = error.toJSON()
    expect(json).toEqual({
      name: 'SessionKeyError',
      code: 'register-rejected',
      operation: 'ensure',
      serverCode: 40127,
      reason: 'register_not_fresh',
      retryable: false,
    })
    expect(JSON.stringify(json)).not.toContain('secret-token')
    expect(JSON.stringify(json)).not.toContain('cause')
  })

  it('reason 只接受短 token；含空格 / 换行 / 过长的服务端文案被丢弃', () => {
    expect(sanitizeSessionKeyReason('challenge_used')).toBe('challenge_used')
    expect(sanitizeSessionKeyReason(' bad reason with spaces ')).toBeUndefined()
    expect(sanitizeSessionKeyReason('line\nbreak')).toBeUndefined()
    expect(sanitizeSessionKeyReason('a'.repeat(65))).toBeUndefined()
    expect(sanitizeSessionKeyReason(undefined)).toBeUndefined()
    const error = new SessionKeyError('server-error', 'x', { reason: 'bad reason with spaces' })
    expect(error.reason).toBeUndefined()
  })

  it('axios 风格 { response: { status, data: { code, meta } } } → 正确分类 + 保留 reason', () => {
    const challenge = sessionKeyErrorFromUnknown(
      { response: { status: 401, data: { code: 40128, meta: { reason: 'challenge_used' } } } },
      'ensure',
    )
    expect(challenge).toMatchObject({
      code: 'challenge-rejected',
      serverCode: 40128,
      reason: 'challenge_used',
      operation: 'ensure',
      retryable: true,
    })

    const register = sessionKeyErrorFromUnknown(
      { response: { status: 401, data: { code: 40127, meta: { reason: 'register_not_fresh' } } } },
      'ensure',
    )
    expect(register).toMatchObject({
      code: 'register-rejected',
      serverCode: 40127,
      retryable: false,
    })

    const rotate = sessionKeyErrorFromUnknown(
      { code: 40127, meta: { reason: 'rotation_in_progress' } },
      'rotate',
    )
    expect(rotate).toMatchObject({
      code: 'rotation-in-progress',
      serverCode: 40127,
      reason: 'rotation_in_progress',
      retryable: true,
    })
    // 40127 内部必须区分：rotation_in_progress 可重试；key_state_revoked / already_registered 等终态。
    for (const reason of ['key_state_revoked', 'rotation_old_key_mismatch']) {
      expect(sessionKeyErrorFromUnknown({ code: 40127, meta: { reason } }, 'rotate')).toMatchObject(
        { code: 'rotate-rejected', retryable: false, reason },
      )
    }
    expect(
      sessionKeyErrorFromUnknown({ code: 40127, meta: { reason: 'already_registered' } }, 'ensure'),
    ).toMatchObject({ code: 'register-rejected', retryable: false })
    expect(
      sessionKeyErrorFromUnknown({ code: 40127, meta: { reason: 'register_not_fresh' } }, 'ensure'),
    ).toMatchObject({ code: 'register-rejected', retryable: false })
    const revoke = sessionKeyErrorFromUnknown({ code: 40127 }, 'revoke')
    expect(revoke.code).toBe('revoke-rejected')

    const unsupported = sessionKeyErrorFromUnknown({ data: { code: 40129 } }, 'rotate')
    expect(unsupported).toMatchObject({ code: 'sign-version-unsupported', retryable: false })
    const required = sessionKeyErrorFromUnknown({ code: 40125 }, 'rotate')
    expect(required).toMatchObject({ code: 'session-key-required', retryable: true })
    const invalid = sessionKeyErrorFromUnknown({ response: { data: { code: 40126 } } }, 'rotate')
    expect(invalid.code).toBe('request-signature-invalid')
    for (const code of [40101, 40102, 40123, 40124]) {
      expect(sessionKeyErrorFromUnknown({ code }, 'sign').code).toBe('session-invalid')
    }
  })

  it('普通网络错误 / 5xx / 429 → server-error；retryable 提示；不携带底层 message', () => {
    const offline = sessionKeyErrorFromUnknown(
      new Error('connect ECONNREFUSED https://x?token=abc'),
      'rotate',
    )
    expect(offline).toMatchObject({ code: 'server-error', retryable: true, operation: 'rotate' })
    expect(offline.message).not.toContain('ECONNREFUSED')
    expect(offline.message).not.toContain('token')
    expect(JSON.stringify(offline.toJSON())).not.toContain('token')

    const unavailable = sessionKeyErrorFromUnknown(
      { response: { status: 503, data: { code: 50000 } } },
      'status',
    )
    expect(unavailable).toMatchObject({ code: 'server-error', serverCode: 50000, retryable: true })

    const rateLimited = sessionKeyErrorFromUnknown({ response: { status: 429 } }, 'register')
    expect(rateLimited).toMatchObject({ code: 'server-error', retryable: true })

    const badRequest = sessionKeyErrorFromUnknown(
      { response: { status: 400, data: { code: 40099 } } },
      'register',
    )
    expect(badRequest).toMatchObject({ code: 'server-error', serverCode: 40099, retryable: false })
  })

  it('已是 SessionKeyError 时原样返回；未知 reason 被清洗', () => {
    const original = new SessionKeyError('no-key', 'no key', { operation: 'sign' })
    expect(sessionKeyErrorFromUnknown(original, 'sign')).toBe(original)
    const dirty = sessionKeyErrorFromUnknown(
      { code: 40127, meta: { reason: 'a very long reason with spaces and info' } },
      'ensure',
    )
    expect(dirty.reason).toBeUndefined()
    expect(dirty.code).toBe('register-rejected')
  })
})
