import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { ClientType } from '@walnut/contract'
import { describe, expect, it } from 'vitest'

import { AuthOpaqueUserController } from '../opaque.user.controller'

/**
 * OPAQUE 登录链端点的 clientType 白名单必须与真实可达链路一致：
 * - 旧 `/auth/opaque/user/login/*` 保留为 admin-web / admin-desktop 过渡兼容别名；
 * - 自服务（register / change-password / reauth / forget / status）双域可用，开放
 *   四端（admin-web / admin-desktop / miniapp / mobile-app）—— miniapp 经 WXWebAssembly
 *   适配具备 OPAQUE 客户端能力（opaqueClient:true）。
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

const LEGACY_ADMIN_CLIENT_TYPES = [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const
const DUAL_REALM_CLIENT_TYPES = [
  ClientType.ADMIN_WEB,
  ClientType.ADMIN_DESKTOP,
  ClientType.MINIAPP,
  ClientType.MOBILE_APP,
] as const

describe('opaque login chain：端白名单与链路可达性一致', () => {
  it.each(['startLogin', 'finishLogin', 'reportClientError'] as const)(
    '%s（旧兼容别名）的白名单是 admin-web / admin-desktop',
    (name) => {
      expect(clientTypesOf(name)).toEqual([...LEGACY_ADMIN_CLIENT_TYPES])
    },
  )

  it.each([
    'passwordForgetSend',
    'passwordForgetStart',
    'passwordForgetFinish',
    'startRegister',
    'finishRegister',
    'changePasswordStart',
    'changePasswordFinish',
    'reauthStart',
    'reauthFinish',
    'reauthOtpSend',
    'reauthOtpVerify',
    'getPasswordStatus',
  ] as const)('%s 双域自助白名单 = admin-web / admin-desktop / miniapp / mobile-app', (name) => {
    expect(clientTypesOf(name)).toEqual([...DUAL_REALM_CLIENT_TYPES])
  })

  it('自服务端点全部开放 miniapp；旧登录兼容别名仍保持 admin-only', () => {
    for (const name of [
      'passwordForgetSend',
      'passwordForgetStart',
      'passwordForgetFinish',
      'startRegister',
      'finishRegister',
      'changePasswordStart',
      'changePasswordFinish',
      'reauthStart',
      'reauthFinish',
      'reauthOtpSend',
      'reauthOtpVerify',
      'getPasswordStatus',
    ] as const) {
      expect(clientTypesOf(name), name).toContain(ClientType.MINIAPP)
    }

    for (const name of ['startLogin', 'finishLogin', 'reportClientError'] as const) {
      expect(clientTypesOf(name), name).not.toContain(ClientType.MINIAPP)
    }
  })
})
