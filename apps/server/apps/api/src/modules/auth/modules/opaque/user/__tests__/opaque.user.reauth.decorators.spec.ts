import { GUARDS_METADATA } from '@nestjs/common/constants'
import {
  AuthOpaqueReauthSettingService,
  OtpFunctionalGuard,
  OtpSendFunctionalGuard,
} from '@walnut-server/auth'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstDecoratorFunctionalMetadataKey } from '@walnut-server/const/decorator/functional'
import { THROTTLE_SERVICE_KEY } from '@walnut-server/guards'
import { describe, expect, it } from 'vitest'

import { AuthOpaqueUserController } from '../opaque.user.controller'

/**
 * 再认证端点功能开关 + 限流。
 * - 口令两腿（start / finish）挂 `APP_AUTH_OPAQUE.authEnable` + 4/60s 动态限流；
 * - OTP 两腿改挂 OTP 通道自己的开关（`OtpSendFunctionalGuard` / `OtpFunctionalGuard`），
 *   **不再**受 OPAQUE 总开关影响 —— 否则 OPAQUE 关闭 + OTP-only 登录时 MFA 首绑死锁。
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

function guardMetadataOf(name: keyof typeof proto): unknown[] {
  return (Reflect.getMetadata(GUARDS_METADATA, handlerOf(name)) as unknown[] | undefined) ?? []
}

describe('opaque reauth：功能开关 + 限流装饰器接线', () => {
  it.each(['reauthStart', 'reauthFinish'] as const)(
    '%s 挂 APP_AUTH_OPAQUE.authEnable（口令腿）',
    (name) => {
      const handler = handlerOf(name)
      expect(Reflect.getMetadata(functionalMainKey, handler)).toBe(
        WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
      )
      expect(Reflect.getMetadata(functionalDetailKey, handler)).toBe('authEnable')
    },
  )

  it.each(['reauthOtpSend', 'reauthOtpVerify'] as const)(
    '%s 不再挂 APP_AUTH_OPAQUE.authEnable（OPAQUE 关闭也要能取票）',
    (name) => {
      expect(Reflect.getMetadata(functionalMainKey, handlerOf(name))).toBeUndefined()
    },
  )

  it('reauthOtpSend 挂 OTP send 开关（OtpSendFunctionalGuard）', () => {
    expect(guardMetadataOf('reauthOtpSend')).toContain(OtpSendFunctionalGuard)
  })

  it('reauthOtpVerify 挂 OTP auth 开关（OtpFunctionalGuard）', () => {
    expect(guardMetadataOf('reauthOtpVerify')).toContain(OtpFunctionalGuard)
  })

  it.each(['reauthStart', 'reauthFinish'] as const)(
    '%s 挂动态限流（AuthOpaqueReauthSettingService）',
    (name) => {
      expect(Reflect.getMetadata(THROTTLE_SERVICE_KEY, handlerOf(name))).toBe(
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
