import { describe, expect, it } from 'vitest'
import { DEVICE_ID_PATTERN, isValidDeviceId, WALNUT_DEVICE_ID_PREFIX } from './device'

/**
 * Device ID 形态判据（ADR 0056 上提后的跨端唯一真源）：
 * 接受 `d1_` + 32 位小写 hex；拒绝旧 64 hex / 大写 / 缺前缀 / 超长 / 非字符串。
 */
describe('device id form predicate', () => {
  const valid = `${WALNUT_DEVICE_ID_PREFIX}${'0123456789abcdef'.repeat(2)}`

  it('accepts the server-issued d1_ + 32 lowercase hex form', () => {
    expect(WALNUT_DEVICE_ID_PREFIX).toBe('d1_')
    expect(DEVICE_ID_PATTERN.test(valid)).toBe(true)
    expect(isValidDeviceId(valid)).toBe(true)
  })

  it('rejects legacy 64 hex and wrong prefix / case', () => {
    expect(isValidDeviceId('0123456789abcdef'.repeat(4))).toBe(false)
    expect(isValidDeviceId(`d2_${'a'.repeat(32)}`)).toBe(false)
    expect(isValidDeviceId(`d1_${'A'.repeat(32)}`)).toBe(false)
    expect(isValidDeviceId(`x${valid}`)).toBe(false)
    expect(isValidDeviceId(`${valid}x`)).toBe(false)
  })

  it('rejects wrong lengths and non-strings', () => {
    expect(isValidDeviceId(`d1_${'a'.repeat(31)}`)).toBe(false)
    expect(isValidDeviceId(`d1_${'a'.repeat(33)}`)).toBe(false)
    expect(isValidDeviceId('d1_')).toBe(false)
    expect(isValidDeviceId('')).toBe(false)
    expect(isValidDeviceId(null)).toBe(false)
    expect(isValidDeviceId(undefined)).toBe(false)
    expect(isValidDeviceId(123)).toBe(false)
    expect(isValidDeviceId({})).toBe(false)
  })

  it('device id pattern is anchored (no substring acceptance)', () => {
    expect(DEVICE_ID_PATTERN.test(` ${valid} `)).toBe(false)
    expect(DEVICE_ID_PATTERN.test(`prefix-${valid}`)).toBe(false)
  })
})
