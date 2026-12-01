import { validateSync } from 'class-validator'
import { describe, expect, it } from 'vitest'

import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
  WalnutAdminConstVerifyMethod,
} from '../sensitive.const'
import { SecuritySensitiveVerifyRequestDTO } from '../sensitive.dto'

/**
 * P3-4（C10-1 微修复）：`credential` 的 mfa 条件长度校验（6..20）。
 *
 * 服务端校验核心本身 fail-closed（错码 / 超长一律 40000），这里钉的是**管道层**的
 * 防御纵深：method=mfa 时 credential 必须是 6..20 字符（TOTP 6 位 / 备用码最长 20，
 * 与登录链 `SysUserMfaDeviceVerifyTotpDTO` 同一组 contract 常量）；其余 method
 * （email / sms）不受该长度约束，既有通道行为不变。
 */

const BASE = {
  level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
  method: WalnutAdminConstVerifyMethod.MFA,
  credential: '123456',
  operationType: WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE,
}

function buildDTO(partial: Partial<SecuritySensitiveVerifyRequestDTO>) {
  return Object.assign(new SecuritySensitiveVerifyRequestDTO(), BASE, partial)
}

function credentialErrors(partial: Partial<SecuritySensitiveVerifyRequestDTO>) {
  return validateSync(buildDTO(partial)).filter((error) => error.property === 'credential')
}

describe('p3-4：敏感 verify 的 credential 长度随 method 条件生效', () => {
  it('mfa + 6 位 TOTP ⇒ 通过', () => {
    expect(credentialErrors({ credential: '123456' })).toHaveLength(0)
  })

  it('mfa + 备用码（20 字符上限 / 脏格式带分隔符）⇒ 通过', () => {
    expect(credentialErrors({ credential: 'a'.repeat(20) })).toHaveLength(0)
    expect(credentialErrors({ credential: 'abcd efgh ijkl' })).toHaveLength(0)
  })

  it('mfa + 5 字符 ⇒ 拒绝（短于 TOTP 长度）', () => {
    const errors = credentialErrors({ credential: '12345' })

    expect(errors).toHaveLength(1)
    expect(errors[0]?.constraints).toHaveProperty('sensitiveCredentialMfaLength')
  })

  it('mfa + 21 字符 ⇒ 拒绝（超出备用码上限）', () => {
    const errors = credentialErrors({ credential: 'a'.repeat(21) })

    expect(errors).toHaveLength(1)
    expect(errors[0]?.constraints).toHaveProperty('sensitiveCredentialMfaLength')
  })

  it('email + 超长 credential ⇒ 通过（长度约束只挂在 mfa 通道）', () => {
    expect(
      credentialErrors({
        method: WalnutAdminConstVerifyMethod.EMAIL,
        credential: 'a'.repeat(64),
      }),
    ).toHaveLength(0)
  })

  it('sms + 短 credential ⇒ 通过（长度约束只挂在 mfa 通道）', () => {
    expect(
      credentialErrors({
        method: WalnutAdminConstVerifyMethod.SMS,
        credential: '1',
      }),
    ).toHaveLength(0)
  })

  it('空 credential 仍被既有 IsNotEmpty 拦下（条件校验不削弱基础校验）', () => {
    const errors = credentialErrors({ credential: '' })

    expect(errors.length).toBeGreaterThan(0)
  })
})
