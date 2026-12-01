import { describe, expect, it } from 'vitest'

import { getOperationStrategy } from '../sensitive.config'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
  WalnutAdminConstVerifyMethod,
} from '../sensitive.const'

/**
 * C10-1（D8）+ P2-1 微修复：`EMAIL_STATUS_TOGGLE` 的策略覆盖必须含 mfa。
 *
 * 背景：`sensitive.config.ts` 曾把该 operation 覆盖成 `[email]`（mfa 校验未实现时期的
 * 旧现状）；C10-1 落地 `verifyMfaCode` 后扩成 `[email, mfa]`。这里钉住策略事实 ——
 * 只改 service / guard 而不改配置、或回退覆盖时，这条会红。
 */
describe('email_status_toggle 策略（account_critical）：email + mfa，无 sms（C10-1 / P2-1）', () => {
  it('getOperationStrategy 返回 [email, mfa]（email 仍为首项，mfa 作为强因子可选项）', () => {
    const strategy = getOperationStrategy(
      WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
      WalnutAdminConstSecuritySensitiveType.EMAIL_STATUS_TOGGLE,
    )

    expect(strategy.supportedMethods).toEqual([
      WalnutAdminConstVerifyMethod.EMAIL,
      WalnutAdminConstVerifyMethod.MFA,
    ])
    expect(strategy.supportedMethods).toContain(WalnutAdminConstVerifyMethod.EMAIL)
    expect(strategy.supportedMethods).toContain(WalnutAdminConstVerifyMethod.MFA)
    expect(strategy.supportedMethods).not.toContain(WalnutAdminConstVerifyMethod.SMS)
    expect(strategy.supportedMethods).not.toContain(WalnutAdminConstVerifyMethod.PASSWORD)
  })
})
