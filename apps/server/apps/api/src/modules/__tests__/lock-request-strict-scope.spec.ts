import { WalnutAdminConstDecoratorEncryptMetadataKey } from '@walnut-server/const/decorator/encrypt'
import { describe, expect, it } from 'vitest'
import { SysUserDeviceController } from '../system/identity/user_device.controller'
import { SysUserLockController } from '../system/identity/user_lock.controller'

/**
 * R4 的端点 metadata 钉子（纯反射，不起 Nest）：
 * 锁屏口令的三处 `@WalnutAdminDecoratorDecryptRequest(['lockPwdHash'], { strict: true })`
 * 必须启用严格信封；`PATCH /system/user/lock` 的 body 只有 `lockRoute`，不得误挂严格解密。
 */

const REQ_DECRYPT = WalnutAdminConstDecoratorEncryptMetadataKey.REQ_DECRYPT
const REQ_DECRYPT_STRICT = WalnutAdminConstDecoratorEncryptMetadataKey.REQ_DECRYPT_STRICT

/** 取原型上的 handler 函数（避开 unbound-method：不把方法当值直接传） */
function handlerOf(prototype: object, name: string): object {
  const descriptor = Object.getOwnPropertyDescriptor(prototype, name)
  if (typeof descriptor?.value !== 'function') throw new TypeError(`${name} handler not found`)
  return descriptor.value as object
}

function metadataOf(target: object, key: string): unknown {
  return Reflect.getMetadata(key, target)
}

describe('锁屏口令三处 strict 严格请求信封', () => {
  const strictCases: Array<{ name: string; prototype: object; handler: string }> = [
    {
      name: '偏好写入（PATCH /system/user/lock/preference）',
      prototype: SysUserLockController.prototype,
      handler: 'updatePreference',
    },
    {
      name: '解锁（PATCH /system/user/lock/unlock）',
      prototype: SysUserLockController.prototype,
      handler: 'unlock',
    },
    {
      name: '设备解锁（PUT /system/user/device/unlock/:deviceId）',
      prototype: SysUserDeviceController.prototype,
      handler: 'unlockUserDevice',
    },
  ]

  for (const item of strictCases) {
    it(`${item.name}：lockPwdHash 解密切 strict=true`, () => {
      const target = handlerOf(item.prototype, item.handler)
      expect(metadataOf(target, REQ_DECRYPT)).toEqual(['lockPwdHash'])
      expect(metadataOf(target, REQ_DECRYPT_STRICT)).toBe(true)
    })
  }

  it('触发锁屏（PATCH /system/user/lock）body 只有 lockRoute：不挂 request decrypt / strict', () => {
    const target = handlerOf(SysUserLockController.prototype, 'lock')
    expect(metadataOf(target, REQ_DECRYPT)).toBeUndefined()
    expect(metadataOf(target, REQ_DECRYPT_STRICT)).toBeUndefined()
  })
})
