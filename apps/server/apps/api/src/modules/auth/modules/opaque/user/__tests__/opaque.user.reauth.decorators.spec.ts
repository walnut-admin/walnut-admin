import { AuthOpaqueReauthSettingService } from '@walnut-server/auth'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstDecoratorFunctionalMetadataKey } from '@walnut-server/const/decorator/functional'
import { THROTTLE_SERVICE_KEY } from '@walnut-server/guards'
import { describe, expect, it } from 'vitest'

import { AuthOpaqueUserController } from '../opaque.user.controller'

/**
 * P1（安全复审）：再认证端点必须与 register/change 同口径挂功能开关 + 限流。
 *
 * 判据（装饰器元数据，零 Nest 启动）：
 * - `reauth/start` / `reauth/finish` / `reauth/otp/send` / `reauth/otp/verify` 都挂
 *   `APP_AUTH_OPAQUE` 的 `authEnable`（OPAQUE 总开关关闭时四端点一起 50301）；
 * - 口令两腿（start / finish）额外挂 `AuthOpaqueReauthSettingService` 的动态限流
 *   （复用全局 WalnutAdminGuardThrottler，不新增限流框架）；
 * - OTP 两腿的动态限流由 OtpDecoratorThrottle 负责，不在本断言范围。
 */
const functionalMainKey = WalnutAdminConstDecoratorFunctionalMetadataKey.MAIN_KEY
const functionalDetailKey = WalnutAdminConstDecoratorFunctionalMetadataKey.DETAIL_KEY

const proto = AuthOpaqueUserController.prototype

function handlerOf(name: keyof typeof proto) {
  const descriptor = Object.getOwnPropertyDescriptor(proto, name)
  if (descriptor === undefined) {
    throw new Error(`missing handler: ${String(name)}`)
  }
  return descriptor.value as () => unknown
}

describe('opaque reauth：功能开关 + 限流装饰器接线（P1）', () => {
  it.each(['reauthStart', 'reauthFinish', 'reauthOtpSend', 'reauthOtpVerify'] as const)(
    '%s 挂 APP_AUTH_OPAQUE.authEnable（与 register/change 同口径）',
    (name) => {
      const handler = handlerOf(name)
      expect(Reflect.getMetadata(functionalMainKey, handler)).toBe(
        WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
      )
      expect(Reflect.getMetadata(functionalDetailKey, handler)).toBe('authEnable')
    },
  )

  it.each(['reauthStart', 'reauthFinish'] as const)(
    '%s 挂动态限流（AuthOpaqueReauthSettingService）',
    (name) => {
      const handler = handlerOf(name)
      expect(Reflect.getMetadata(THROTTLE_SERVICE_KEY, handler)).toBe(
        AuthOpaqueReauthSettingService,
      )
    },
  )

  it('限流配置与设备端点同档（4 次 / 60s）', async () => {
    const service = new AuthOpaqueReauthSettingService()
    await expect(service.getThrottleLimit()).resolves.toBe(4)
    await expect(service.getThrottleTtl()).resolves.toBe(60)
  })
})
