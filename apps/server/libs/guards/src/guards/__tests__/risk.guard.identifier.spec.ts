import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { extractRiskIdentifier } from '../risk.guard'

/**
 * BE-16：RiskGuard 标识提取收口（替代 TODO）—— 登录/找回 DTO 字段按固定优先级提取；
 * Google credential 只取 id_token payload 的 sub，原始 credential 永不作为 identifier。
 */
function fakeIdToken(payload: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
  return `${encode({ alg: 'RS256' })}.${encode(payload)}.signature`
}

describe('extractRiskIdentifier：各登录 / 找回 DTO 字段', () => {
  it('userName（OPAQUE / Google 等 DTO）', () => {
    expect(extractRiskIdentifier({ userName: 'alice' })).toBe('alice')
  })

  it('emailAddress / phoneNumber（身份绑定 DTO）', () => {
    expect(extractRiskIdentifier({ emailAddress: 'a@b.c' })).toBe('a@b.c')
    expect(extractRiskIdentifier({ phoneNumber: '13800138000' })).toBe('13800138000')
  })

  it('identifier（OTP / app-password 登录 DTO）', () => {
    expect(extractRiskIdentifier({ type: 'email', identifier: ' a@b.c ' })).toBe('a@b.c')
  })

  it('固定优先级：userName > emailAddress > phoneNumber > identifier', () => {
    expect(
      extractRiskIdentifier({
        identifier: 'id',
        phoneNumber: '13800138000',
        emailAddress: 'a@b.c',
        userName: 'alice',
      }),
    ).toBe('alice')
  })

  it('空串 / 非字符串 / 非对象 → undefined', () => {
    expect(extractRiskIdentifier({ userName: '   ', identifier: '' })).toBeUndefined()
    expect(extractRiskIdentifier({ userName: 123 })).toBeUndefined()
    expect(extractRiskIdentifier(null)).toBeUndefined()
    expect(extractRiskIdentifier('identifier=alice')).toBeUndefined()
  })
})

describe('extractRiskIdentifier：Google credential', () => {
  it('从 id_token payload 提取 sub 作为稳定标识（不返回原始 credential）', () => {
    const credential = fakeIdToken({ sub: 'google-sub-123', email: 'g@example.com' })

    const identifier = extractRiskIdentifier({ credential })

    expect(identifier).toBe('google:google-sub-123')
    expect(identifier).not.toContain(credential)
    expect(identifier).not.toContain('g@example.com')
  })

  it('无 sub / 畸形 credential → undefined（绝不回落原始 credential）', () => {
    expect(extractRiskIdentifier({ credential: 'not-a-jwt' })).toBeUndefined()
    expect(
      extractRiskIdentifier({ credential: fakeIdToken({ email: 'g@example.com' }) }),
    ).toBeUndefined()
    expect(extractRiskIdentifier({ credential: '' })).toBeUndefined()
    expect(extractRiskIdentifier({ credential: 42 })).toBeUndefined()
  })

  it('有显式标识字段时优先于 credential', () => {
    const credential = fakeIdToken({ sub: 'google-sub-123' })

    expect(extractRiskIdentifier({ userName: 'alice', credential })).toBe('alice')
  })
})
