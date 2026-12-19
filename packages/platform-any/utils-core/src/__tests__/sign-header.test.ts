import { describe, expect, it } from 'vitest'
import {
  formatNativeSignHeaderValue,
  isNativeSignV1Value,
  NATIVE_SIGN_V1_PREFIX,
  parseNativeSignHeaderValue,
} from '../sign-header'

const HMAC = '0123456789abcdef'.repeat(4)
const SERVER_KID = 'a1b2c3d4e5f60718a1b2c3d4e5f60718'

describe('formatNativeSignHeaderValue：v1.<kid>.<hmac>', () => {
  it('服务端签发形态的 kid（32 hex）与 64 hex hmac 组成三段点分信封', () => {
    expect(NATIVE_SIGN_V1_PREFIX).toBe('v1.')
    expect(formatNativeSignHeaderValue({ kid: SERVER_KID, hmac: HMAC })).toBe(
      `v1.${SERVER_KID}.${HMAC}`,
    )
  })

  it('允许字母数字/_/- 构成的 kid；1 位与 64 位边界均可用', () => {
    expect(formatNativeSignHeaderValue({ kid: 'k', hmac: HMAC })).toBe(`v1.k.${HMAC}`)
    const kid64 = `${'A-z_0'.repeat(12)}abcd`
    expect(kid64).toHaveLength(64)
    expect(formatNativeSignHeaderValue({ kid: kid64, hmac: HMAC })).toBe(`v1.${kid64}.${HMAC}`)
  })

  it.each([
    ['空串', ''],
    ['包含点（会破坏分段）', 'kid.1'],
    ['包含空格', 'kid 1'],
    ['包含冒号', 'kid:1'],
    ['包含换行（头注入）', 'kid\r\nX-Evil: 1'],
    ['包含斜杠', 'kid/1'],
    ['包含中文', '密钥'],
    ['超过 64 位', 'a'.repeat(65)],
  ])('kid 非法（%s）→ RangeError，不产出头值', (_label, kid) => {
    expect(() => formatNativeSignHeaderValue({ kid, hmac: HMAC })).toThrow(RangeError)
  })

  it.each([
    ['长度不足', 'a'.repeat(63)],
    ['长度超出', 'a'.repeat(65)],
    ['非 hex', 'z'.repeat(64)],
    ['含点', `v1.${'a'.repeat(64)}`],
    ['空串', ''],
  ])('hmac 非法（%s）→ RangeError', (_label, hmac) => {
    expect(() => formatNativeSignHeaderValue({ kid: 'kid-1', hmac })).toThrow(RangeError)
  })

  it('错误信息不回显 hmac 原文', () => {
    const secret = 'f'.repeat(64)
    expect(() => formatNativeSignHeaderValue({ kid: 'kid-1', hmac: `${secret}x` })).toThrow(
      /invalid native sign hmac/,
    )
    try {
      formatNativeSignHeaderValue({ kid: 'kid-1', hmac: `${secret}x` })
    } catch (error) {
      expect(String(error)).not.toContain(secret)
    }
  })
})

describe('parseNativeSignHeaderValue：v1 与旧裸 hex 双解析', () => {
  it('v1：解析 kid + hmac，format/字段与构造输入逐字节一致', () => {
    const value = `v1.${SERVER_KID}.${HMAC}`
    expect(isNativeSignV1Value(value)).toBe(true)
    expect(parseNativeSignHeaderValue(value)).toEqual({
      format: 'v1',
      kid: SERVER_KID,
      hmac: HMAC,
    })
  })

  it('format → parse 往返（kid 含 - / _ 的最短与边界值）', () => {
    for (const kid of ['k', 'kid-1', 'Kid_2-A', 'a'.repeat(64)]) {
      const value = formatNativeSignHeaderValue({ kid, hmac: HMAC })
      expect(parseNativeSignHeaderValue(value)).toEqual({ format: 'v1', kid, hmac: HMAC })
    }
  })

  it('hmac 读取兼容大写 hex（规范发送为小写）', () => {
    const upper = HMAC.toUpperCase()
    expect(parseNativeSignHeaderValue(`v1.kid-1.${upper}`)).toEqual({
      format: 'v1',
      kid: 'kid-1',
      hmac: upper,
    })
  })

  it('旧格式：裸 64 位 hex → legacy（kid 由 X-Sign-Key-Id 头提供）', () => {
    expect(isNativeSignV1Value(HMAC)).toBe(false)
    expect(parseNativeSignHeaderValue(HMAC)).toEqual({ format: 'legacy', hmac: HMAC })
    expect(parseNativeSignHeaderValue(HMAC.toUpperCase())).toEqual({
      format: 'legacy',
      hmac: HMAC.toUpperCase(),
    })
  })

  it.each([
    ['缺少 hmac 段', 'v1.kid-1'],
    ['空 hmac 段', 'v1.kid-1.'],
    ['kid 为空', `v1..${HMAC}`],
    ['kid 含非法字符', `v1.kid 1.${HMAC}`],
    ['kid 超长', `v1.${'a'.repeat(65)}.${HMAC}`],
    ['kid 含点导致多段', `v1.kid.1.${HMAC}`],
    ['hmac 非 hex', `v1.kid-1.${'g'.repeat(64)}`],
    ['hmac 长度不足', `v1.kid-1.${'a'.repeat(63)}`],
    ['hmac 长度超出', `v1.kid-1.${'a'.repeat(65)}`],
  ])('v1 信封非法（%s）→ invalid，不返回 kid / hmac', (_label, value) => {
    const result = parseNativeSignHeaderValue(value)
    expect(result.format).toBe('invalid')
    expect(result).not.toHaveProperty('kid')
    expect(result).not.toHaveProperty('hmac')
  })

  it('不支持的版本前缀（v2.）不按 v1 解析，也不误认作旧裸 hex', () => {
    expect(parseNativeSignHeaderValue(`v2.kid-1.${HMAC}`)).toEqual({
      format: 'invalid',
      reason: 'invalid-legacy-signature',
    })
  })

  it.each([
    ['空串', ''],
    ['过短裸 hex', 'deadbeef'],
    ['非 hex', 'z'.repeat(64)],
    ['带额外段', `${HMAC}.kid-1`],
    ['带空白', ` ${HMAC}`],
  ])('旧格式非法（%s）→ invalid', (_label, value) => {
    expect(parseNativeSignHeaderValue(value)).toEqual({
      format: 'invalid',
      reason: 'invalid-legacy-signature',
    })
  })
})
