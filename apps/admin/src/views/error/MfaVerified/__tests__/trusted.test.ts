import { describe, expect, it } from 'vitest'
import {
  isBackupCodeInput,
  resolveEffectiveTrusted,
  resolveEffectiveTrustedForMethod,
} from '../trusted'

describe('mfaVerified trusted 选项与备用码输入', () => {
  it('6 位纯数字 TOTP / 空输入不视为备用码', () => {
    expect(isBackupCodeInput('')).toBe(false)
    expect(isBackupCodeInput('123456')).toBe(false)
    expect(isBackupCodeInput(' 123456 ')).toBe(false)
  })

  it('带分隔符 / 含字母 / 超过 6 位的输入视为备用码', () => {
    expect(isBackupCodeInput('ABCD-EFGH-IJKL')).toBe(true)
    expect(isBackupCodeInput('abcdefghijkl')).toBe(true)
    expect(isBackupCodeInput('123456789012')).toBe(true)
    expect(isBackupCodeInput('1234567')).toBe(true)
  })

  it('resolveEffectiveTrusted 仅对非备用码输入保留 trusted 语义', () => {
    expect(resolveEffectiveTrusted(true, '123456')).toBe(true)
    expect(resolveEffectiveTrusted(false, '123456')).toBe(false)
    expect(resolveEffectiveTrusted(true, 'ABCD-EFGH-IJKL')).toBe(false)
    expect(resolveEffectiveTrusted(true, '123456789012')).toBe(false)
  })

  it('按验证方式收口 trusted：TOTP 受备用码输入约束，WebAuthn 原样透传', () => {
    expect(resolveEffectiveTrustedForMethod('totp', true, '123456')).toBe(true)
    expect(resolveEffectiveTrustedForMethod('totp', false, '123456')).toBe(false)
    expect(resolveEffectiveTrustedForMethod('totp', true, 'ABCD-EFGH-IJKL')).toBe(false)
    expect(resolveEffectiveTrustedForMethod('totp', true, '123456789012')).toBe(false)

    expect(resolveEffectiveTrustedForMethod('webauthn', true)).toBe(true)
    expect(resolveEffectiveTrustedForMethod('webauthn', false)).toBe(false)
    // 即使残留备用码形态的输入，WebAuthn 仍按用户勾选值提交 trusted
    expect(resolveEffectiveTrustedForMethod('webauthn', true, 'ABCD-EFGH-IJKL')).toBe(true)
    expect(resolveEffectiveTrustedForMethod('webauthn', false, '123456789012')).toBe(false)
  })
})
