import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { decodeAccessTokenPayload } from '../access-token-payload'

function makeToken(payload: Record<string, unknown>): string {
  const encode = (value: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')

  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(payload)}.sig`
}

describe('admin access token payload decoder', () => {
  it('decodes access token claims without verifying the signature', () => {
    expect(decodeAccessTokenPayload(makeToken({ userId: 'u3', userName: '用户' }))).toMatchObject({
      userId: 'u3',
      userName: '用户',
    })
  })

  it('returns null for missing/malformed tokens or non-object payloads', () => {
    expect(decodeAccessTokenPayload(null)).toBeNull()
    expect(decodeAccessTokenPayload(undefined)).toBeNull()
    expect(decodeAccessTokenPayload('')).toBeNull()
    expect(decodeAccessTokenPayload('not-a-jwt')).toBeNull()
    expect(decodeAccessTokenPayload('a.!!!.c')).toBeNull()
    expect(decodeAccessTokenPayload(makeToken({}))).toEqual({})
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
    expect(decodeAccessTokenPayload(`x.${encode([])}.sig`)).toBeNull()
    expect(decodeAccessTokenPayload(`x.${encode(null)}.sig`)).toBeNull()
  })
})
