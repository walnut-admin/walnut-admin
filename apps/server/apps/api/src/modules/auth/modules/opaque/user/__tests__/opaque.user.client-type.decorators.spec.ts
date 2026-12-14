import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { ClientType } from '@walnut/contract'
import { describe, expect, it } from 'vitest'

import { AuthOpaqueUserController } from '../opaque.user.controller'

/**
 * OPAQUE 登录链端点的 clientType 白名单必须与真实可达链路一致：
 * - 登录 start / finish 与登录错误上报只服务 admin realm 的浏览器 / 桌面壳；
 * - K7c 起 miniapp / mobile-app 的管理员走 OTP + MFA，不使用 OPAQUE（另立批次）；
 * - 口令找回同样只服务 Web / 桌面。
 */
const proto = AuthOpaqueUserController.prototype

function handlerOf(name: keyof typeof proto): () => unknown {
  const descriptor = Object.getOwnPropertyDescriptor(proto, name)
  if (descriptor === undefined) {
    throw new Error(`missing handler: ${String(name)}`)
  }
  return descriptor.value as () => unknown
}

function clientTypesOf(name: keyof typeof proto): readonly string[] {
  const metadata = Reflect.getMetadata(
    WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE,
    handlerOf(name),
  ) as readonly string[] | undefined

  return metadata ?? []
}

const OPAQUE_CLIENT_TYPES = [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const

describe('opaque login chain：admin realm 端白名单与链路可达性一致', () => {
  it.each(['startLogin', 'finishLogin', 'reportClientError'] as const)(
    '%s 的白名单是 admin-web / admin-desktop',
    (name) => {
      expect(clientTypesOf(name)).toEqual([...OPAQUE_CLIENT_TYPES])
    },
  )

  it.each(['passwordForgetSend', 'passwordForgetStart', 'passwordForgetFinish'] as const)(
    '%s 不含原生端（找回只走 Web / 桌面）',
    (name) => {
      expect(clientTypesOf(name)).toEqual([...OPAQUE_CLIENT_TYPES])
    },
  )

  it('白名单不混入原生端（miniapp / mobile-app 走 OTP + MFA 或 app 通道）', () => {
    for (const name of [
      'startLogin',
      'finishLogin',
      'reportClientError',
      'passwordForgetSend',
      'passwordForgetStart',
      'passwordForgetFinish',
    ] as const) {
      expect(clientTypesOf(name)).not.toContain(ClientType.MINIAPP)
      expect(clientTypesOf(name)).not.toContain(ClientType.MOBILE_APP)
    }
  })
})
