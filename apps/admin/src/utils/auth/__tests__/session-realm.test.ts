import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import {
  decodeAccessTokenPayload,
  decodeAccessTokenRealm,
  shouldInitAdminSessionCapabilities,
} from '../session-realm'

function makeToken(payload: Record<string, unknown>): string {
  const encode = (value: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')

  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(payload)}.sig`
}

describe('admin session realm helper', () => {
  it('decodes realm / payload claims from admin/app access tokens', () => {
    expect(decodeAccessTokenRealm(makeToken({ userId: 'u1', realm: 'admin' }))).toBe('admin')
    expect(decodeAccessTokenRealm(makeToken({ userId: 'u2', realm: 'app' }))).toBe('app')
    expect(decodeAccessTokenPayload(makeToken({ userId: 'u3', userName: '用户' }))).toMatchObject({
      userId: 'u3',
      userName: '用户',
    })
    expect(decodeAccessTokenRealm(makeToken({ userId: 'u3', userName: '用户' }))).toBeNull()
  })

  it('returns null for missing/malformed tokens and unknown realm', () => {
    expect(decodeAccessTokenPayload(null)).toBeNull()
    expect(decodeAccessTokenPayload('')).toBeNull()
    expect(decodeAccessTokenPayload('not-a-jwt')).toBeNull()
    expect(decodeAccessTokenPayload('a.!!!.c')).toBeNull()
    expect(decodeAccessTokenRealm(makeToken({ realm: 'other' }))).toBeNull()
    expect(decodeAccessTokenRealm(makeToken({}))).toBeNull()
  })

  it('skips admin-only client capabilities only for app realm', () => {
    expect(shouldInitAdminSessionCapabilities('admin')).toBe(true)
    expect(shouldInitAdminSessionCapabilities(null)).toBe(true)
    expect(shouldInitAdminSessionCapabilities('app')).toBe(false)
  })
})
