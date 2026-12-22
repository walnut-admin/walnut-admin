import { describe, expect, it } from 'vitest'
import { maskEmailAddress, maskPhoneNumber } from '../contact-mask'

describe('maskPhoneNumber：只读查看的手机号脱敏', () => {
  it('与 server maskIdentityValue 同口径：保留可选国家码 + 前 3 后 4', () => {
    expect(maskPhoneNumber('13812345678')).toBe('138****5678')
    expect(maskPhoneNumber('+8613812345678')).toBe('+86138****5678')
  })

  it('已脱敏的 maskedValue 原样返回（不二次打码）', () => {
    expect(maskPhoneNumber('138****5678')).toBe('138****5678')
    expect(maskPhoneNumber('+86138****5678')).toBe('+86138****5678')
  })

  it('空值 / 空白返回 null；过短或非标准号码不保留原文', () => {
    expect(maskPhoneNumber(undefined)).toBeNull()
    expect(maskPhoneNumber(null)).toBeNull()
    expect(maskPhoneNumber('   ')).toBeNull()
    expect(maskPhoneNumber('12345')).toBe('******')
    expect(maskPhoneNumber('12345')).not.toContain('12345')
  })

  it('普通手机号输出绝不包含完整原文', () => {
    const raw = '13912345678'
    const masked = maskPhoneNumber(raw)
    expect(masked).not.toBe(raw)
    expect(masked).not.toContain(raw)
    expect(masked).toContain('139')
    expect(masked).toContain('5678')
    expect(masked).not.toContain('1234')
  })
})

describe('maskEmailAddress：只读查看的邮箱脱敏', () => {
  it('与 server maskIdentityValue 同口径：本地部分首尾各留 1 位，域名保留', () => {
    expect(maskEmailAddress('zhangsan@example.com')).toBe('z******n@example.com')
    expect(maskEmailAddress('ab@example.com')).toBe('*@example.com')
    expect(maskEmailAddress('a@b.com')).toBe('*@b.com')
  })

  it('已脱敏的 maskedValue 原样返回', () => {
    expect(maskEmailAddress('z******n@example.com')).toBe('z******n@example.com')
  })

  it('空值返回 null；非邮箱格式 / 多 @ 之外的异常不保留原文', () => {
    expect(maskEmailAddress(undefined)).toBeNull()
    expect(maskEmailAddress(null)).toBeNull()
    expect(maskEmailAddress('   ')).toBeNull()
    expect(maskEmailAddress('not-an-email')).toBe('******')
    expect(maskEmailAddress('@example.com')).toBe('******')
    expect(maskEmailAddress('foo@')).toBe('******')
    expect(maskEmailAddress('foo@example.com')).not.toContain('foo@')
  })

  it('较长邮箱只保留首尾字符与域名，不泄露本地部分全文', () => {
    const masked = maskEmailAddress('verylonglocalpart@example.cn')
    expect(masked).toBe('v***************t@example.cn')
    expect(masked).not.toContain('verylonglocalpart')
  })
})
