import { SecuritySessionKeySettingService } from '@walnut-server/auth'
import { THROTTLE_SERVICE_KEY, WalnutAdminConstDecoratorMFAKey } from '@walnut-server/guards'
import { describe, expect, it } from 'vitest'
import { AuthSessionKeyController } from '../session-key.controller'

/**
 * V3R-07：类级 `@WalnutAdminDecoratorThrottle` 会误覆盖 status / revoke（与设置服务注释相反）。
 * 修复后 decorator 只在 challenge / register / rotate 三个方法上；status 只读、DELETE revoke 是
 * 救急自救动作，不挂 20/60s 桶（仍受全局 Throttler 约束）。
 */
describe('authSessionKeyController throttle 元数据（V3R-07）', () => {
  const proto = AuthSessionKeyController.prototype as unknown as Record<string, object>

  it('仅 challenge / register / rotate 挂 SecuritySessionKeySettingService 桶', () => {
    for (const name of ['challenge', 'register', 'rotate']) {
      expect(
        Reflect.getMetadata(THROTTLE_SERVICE_KEY, proto[name]!),
        `${name} 应挂生命周期限流桶`,
      ).toBe(SecuritySessionKeySettingService)
    }
  })

  it('status / revoke 不挂生命周期桶；类级也不挂（不能误伤紧急撤销）', () => {
    expect(Reflect.getMetadata(THROTTLE_SERVICE_KEY, AuthSessionKeyController)).toBeUndefined()
    for (const name of ['status', 'revoke']) {
      expect(
        Reflect.getMetadata(THROTTLE_SERVICE_KEY, proto[name]!),
        `${name} 不应挂 20/60s 生命周期桶`,
      ).toBeUndefined()
    }
  })
})

describe('authSessionKeyController MFA 元数据（v3-only：首绑 MFA 前也可登记 sk1；pending 仍由 isFreshLogin 拒）', () => {
  const proto = AuthSessionKeyController.prototype as unknown as Record<string, object>

  it('status / challenge / register 挂 MFAFree（只读 + fresh 会话登记；MFA-pending 由 isFreshLogin 拒）', () => {
    for (const name of ['status', 'challenge', 'register']) {
      expect(
        Reflect.getMetadata(WalnutAdminConstDecoratorMFAKey, proto[name]!),
        `${name} 应 MFAFree`,
      ).toBe(true)
    }
  })

  it('rotate / revoke 不挂 MFAFree（MFA-pending 不能轮换 / 撤销）', () => {
    for (const name of ['rotate', 'revoke']) {
      expect(
        Reflect.getMetadata(WalnutAdminConstDecoratorMFAKey, proto[name]!),
        `${name} 不应 MFAFree`,
      ).toBeUndefined()
    }
    expect(
      Reflect.getMetadata(WalnutAdminConstDecoratorMFAKey, AuthSessionKeyController),
    ).toBeUndefined()
  })
})
