import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { ClientType } from '@walnut/contract'
import { describe, expect, it } from 'vitest'

import { AuthOpaqueUserController } from '../opaque.user.controller'

/**
 * OPAQUE 登录链端点的 clientType 白名单必须与真实可达链路一致：
 * - 登录 start / finish 与登录错误上报服务 admin realm 的浏览器 / 桌面壳 / 管理员 APP；
 * - 口令找回只服务 Web / 桌面 —— admin-mobile 未提供找回 UI / OPAQUE 重置链路，且该端
 *   没有 cap.js 通道。只加白名单而不补 NativePreAuth / CAP override 只会在 handler 前 40117。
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

const LOGIN_ADMIN_CLIENT_TYPES = [
  ClientType.ADMIN_WEB,
  ClientType.ADMIN_DESKTOP,
  ClientType.ADMIN_MOBILE,
] as const

describe('opaque login chain：admin realm 端白名单与链路可达性一致', () => {
  it.each(['startLogin', 'finishLogin', 'reportClientError'] as const)(
    '%s 的白名单包含 admin-web / admin-desktop / admin-mobile',
    (name) => {
      expect(clientTypesOf(name)).toEqual(expect.arrayContaining([...LOGIN_ADMIN_CLIENT_TYPES]))
    },
  )

  it.each(['passwordForgetSend', 'passwordForgetStart', 'passwordForgetFinish'] as const)(
    '%s 不含 admin-mobile（找回只走 Web / 桌面）',
    (name) => {
      expect(clientTypesOf(name)).toEqual([ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP])
    },
  )

  it('reportClientError 标 @NativePreAuth（admin-mobile 无 cookie / CAP 通道）', () => {
    expect(
      Reflect.getMetadata(
        WalnutAdminConstDecoratorAuthMetadataKey.NATIVE_PREAUTH,
        handlerOf('reportClientError'),
      ),
    ).toBe(true)
  })

  it('白名单不混入 app realm 端（miniapp / mobile-app 走 app 账号域）', () => {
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
