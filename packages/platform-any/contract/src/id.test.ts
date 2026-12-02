import { describe, expect, it } from 'vitest'
import { isUuid, UUID_PATTERN } from './id'

describe('id wire form (C2)', () => {
  it('accepts uuid values from every legacy channel (v4 / v5 / v7), case-insensitive', () => {
    expect(isUuid('9f8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d')).toBe(true)
    expect(isUuid('A0B1C2D3-E4F5-5678-9ABC-DEF012345678')).toBe(true)
    expect(isUuid('01890a5d-bd1f-7c3a-9f1b-2c3d4e5f6a7b')).toBe(true)
  })

  it('rejects non-strings and malformed values', () => {
    expect(isUuid(undefined)).toBe(false)
    expect(isUuid(null)).toBe(false)
    expect(isUuid(123)).toBe(false)
    expect(isUuid('')).toBe(false)
    expect(isUuid('a'.repeat(64))).toBe(false)
    expect(isUuid('9f8b7c6d5e4f4a3b8c2d1e0f9a8b7c6d')).toBe(false)
    expect(isUuid('9f8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d ')).toBe(false)
    expect(isUuid('{9f8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d}')).toBe(false)
  })

  it('pattern has no global/sticky flag (regression guard: .test() must stay stateless)', () => {
    expect(UUID_PATTERN.global).toBe(false)
    expect(UUID_PATTERN.sticky).toBe(false)
  })
})
