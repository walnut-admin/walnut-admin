import { describe, expect, it } from 'vitest'
import {
  hasTotpChannel,
  MFA_BACKUP_CODE_LENGTH,
  MFA_TOTP_CODE_LENGTH,
  normalizeMfaCode,
  validateMfaCode,
} from './mfa-flow'

describe('二次验证输入归一化 / 校验', () => {
  it('totp：去空白后必须是 6 位数字', () => {
    expect(MFA_TOTP_CODE_LENGTH).toBe(6)
    expect(normalizeMfaCode(' 123 456 ', 'totp')).toBe('123456')
    expect(validateMfaCode(' 123 456 ', 'totp')).toEqual({ ok: true, code: '123456' })
    expect(validateMfaCode('12345', 'totp')).toEqual({ ok: false, reason: 'invalid' })
    expect(validateMfaCode('1234567', 'totp')).toEqual({ ok: false, reason: 'invalid' })
    expect(validateMfaCode('abcdef', 'totp')).toEqual({ ok: false, reason: 'invalid' })
  })

  it('备用码：去分隔符并大写，标准 12 位字母数字', () => {
    expect(MFA_BACKUP_CODE_LENGTH).toBe(12)
    expect(normalizeMfaCode('abcd-efgh-jklm', 'backup')).toBe('ABCDEFGHJKLM')
    expect(normalizeMfaCode(' abcd efgh jklm ', 'backup')).toBe('ABCDEFGHJKLM')
    expect(validateMfaCode('abcd-efgh-jklm', 'backup')).toEqual({
      ok: true,
      code: 'ABCDEFGHJKLM',
    })
    expect(validateMfaCode('abcd-efgh', 'backup')).toEqual({ ok: false, reason: 'invalid' })
    expect(validateMfaCode('abcd-efgh-jklmn', 'backup')).toEqual({ ok: false, reason: 'invalid' })
  })

  it('空输入单独给 empty（页面提示「请输入」而不是「格式不对」）', () => {
    expect(validateMfaCode('   ', 'totp')).toEqual({ ok: false, reason: 'empty' })
    expect(validateMfaCode('', 'backup')).toEqual({ ok: false, reason: 'empty' })
  })

  it('只有 totp && enabled 才算可用通道（webauthn 不在小程序实现范围）', () => {
    expect(hasTotpChannel([{ type: 'totp', enabled: true }])).toBe(true)
    expect(hasTotpChannel([{ type: 'totp', enabled: false }])).toBe(false)
    expect(hasTotpChannel([{ type: 'webauthn', enabled: true }])).toBe(false)
    expect(hasTotpChannel([])).toBe(false)
  })
})
