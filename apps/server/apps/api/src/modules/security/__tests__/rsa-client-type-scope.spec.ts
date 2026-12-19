import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { ClientType } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { SecurityRsaController } from '../rsa/rsa.controller'
import { SecuritySignMiniAppController } from '../sign/miniapp-sign.controller'
import { SecuritySignController } from '../sign/sign.controller'

/**
 * R1：设备 RSA 握手 / 公钥端点只服务 Web / Desktop 的浏览器签名与字段加密；
 * miniapp / mobile-app 没有客户端 RSA 公钥、不取 aesKey，走 `/security/sign/miniapp/key`
 * 的 native per-session signKey 通道（保持原端白名单）。
 */
const CLIENT_TYPE = WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE
const WEB_DESKTOP = [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const
const NATIVE = [ClientType.MINIAPP, ClientType.MOBILE_APP] as const

function clientTypesOf(target: object): readonly string[] | undefined {
  return Reflect.getMetadata(CLIENT_TYPE, target) as readonly string[] | undefined
}

/** 取原型上的 handler 函数（避免 unbound-method：不把方法当值直接传递）。 */
function handlerOf(prototype: object, name: string): object {
  const descriptor = Object.getOwnPropertyDescriptor(prototype, name)
  if (typeof descriptor?.value !== 'function') throw new TypeError(`${name} handler not found`)
  return descriptor.value as object
}

describe('rsa 端点 clientType 范围：只允许 Web / Desktop', () => {
  it('security/sign 控制器（/security/sign/initial、/security/sign/aes-key）只允许 Web / Desktop', () => {
    expect(clientTypesOf(SecuritySignController)).toEqual([...WEB_DESKTOP])
    // 类级 metadata 同时覆盖两个 handler（RealmGuard 的 getAllAndOverride 语义）。
    expect(clientTypesOf(handlerOf(SecuritySignController.prototype, 'initial'))).toBeUndefined()
    expect(clientTypesOf(handlerOf(SecuritySignController.prototype, 'getAesKey'))).toBeUndefined()
  })

  it('security/rsa getPublicKey（GET /security/rsa/public-key）只允许 Web / Desktop', () => {
    expect(clientTypesOf(handlerOf(SecurityRsaController.prototype, 'getPublicKey'))).toEqual([
      ...WEB_DESKTOP,
    ])
  })

  it('native signKey 签发端点保持 miniapp + mobile-app（不被收窄误伤）', () => {
    expect(clientTypesOf(SecuritySignMiniAppController)).toEqual([...NATIVE])
  })
})
