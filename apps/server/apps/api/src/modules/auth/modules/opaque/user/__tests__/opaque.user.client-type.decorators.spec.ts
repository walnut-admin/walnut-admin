import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { ClientType } from '@walnut/contract'
import { describe, expect, it } from 'vitest'

import { AuthOpaqueUserController } from '../opaque.user.controller'

/**
 * OPAQUE 登录链端点的 clientType 白名单必须与 `startLogin` / `finishLogin` 同口径：
 * 登录、登录错误上报、忘记口令都服务 admin realm 的浏览器 / 桌面壳 / 管理员 APP。
 * `reportClientError` 与 `passwordForgetSend/Start/Finish` 曾被收窄成
 * `admin-web + admin-desktop`，会让 admin-mobile 登录失败上报变 40122、口令找回不可用。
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

const ADMIN_CLIENT_TYPES = [
  ClientType.ADMIN_WEB,
  ClientType.ADMIN_DESKTOP,
  ClientType.ADMIN_MOBILE,
] as const

describe('opaque login chain：admin realm 三个 clientType 都允许', () => {
  it.each([
    'startLogin',
    'finishLogin',
    'reportClientError',
    'passwordForgetSend',
    'passwordForgetStart',
    'passwordForgetFinish',
  ] as const)('%s 的白名单包含 admin-web / admin-desktop / admin-mobile', (name) => {
    expect(clientTypesOf(name)).toEqual(expect.arrayContaining([...ADMIN_CLIENT_TYPES]))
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
