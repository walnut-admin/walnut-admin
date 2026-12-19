import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { ClientType } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { SecurityRsaController } from '../rsa/rsa.controller'
import { SecuritySignMiniAppController } from '../sign/miniapp-sign.controller'
import { SecuritySignController } from '../sign/sign.controller'

/**
 * Round6（方案 A，撤销 R1 收窄）：设备 RSA 握手 / 公钥端点四端统一开放。
 * admin-web / admin-desktop 匿名 PoP + 签名 cookie；miniapp / mobile-app 登录后 AT 绑定
 * 的 header 走同一套 PoP / aes-key / browser-style HMAC 签名。
 * 旧 `/security/sign/miniapp/key` 仍只登记 native 两端（端点退役，返回明确升级错误 40122）。
 */
const CLIENT_TYPE = WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE
const WEB_DESKTOP = [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const
const NATIVE = [ClientType.MINIAPP, ClientType.MOBILE_APP] as const
const ALL_FOUR = [
  ClientType.ADMIN_WEB,
  ClientType.ADMIN_DESKTOP,
  ClientType.MINIAPP,
  ClientType.MOBILE_APP,
] as const

function clientTypesOf(target: object): readonly string[] | undefined {
  return Reflect.getMetadata(CLIENT_TYPE, target) as readonly string[] | undefined
}

/** 取原型上的 handler 函数（避免 unbound-method：不把方法当值直接传递）。 */
function handlerOf(prototype: object, name: string): object {
  const descriptor = Object.getOwnPropertyDescriptor(prototype, name)
  if (typeof descriptor?.value !== 'function') throw new TypeError(`${name} handler not found`)
  return descriptor.value as object
}

describe('rsa 端点 clientType 范围：四端统一开放', () => {
  it('security/sign 控制器（challenge / initial / aes-key）允许四端', () => {
    expect(clientTypesOf(SecuritySignController)).toEqual([...ALL_FOUR])
    // 类级 metadata 同时覆盖三个 handler（RealmGuard 的 getAllAndOverride 语义）。
    expect(clientTypesOf(handlerOf(SecuritySignController.prototype, 'initial'))).toBeUndefined()
    expect(clientTypesOf(handlerOf(SecuritySignController.prototype, 'getAesKey'))).toBeUndefined()
    expect(
      clientTypesOf(handlerOf(SecuritySignController.prototype, 'getChallenge')),
    ).toBeUndefined()
  })

  it('security/rsa getPublicKey（GET /security/rsa/public-key）允许四端', () => {
    expect(clientTypesOf(handlerOf(SecurityRsaController.prototype, 'getPublicKey'))).toEqual([
      ...ALL_FOUR,
    ])
  })

  it('已退役的 native signKey 签发端点仍只登记 miniapp + mobile-app（不会被 Web 端点误入）', () => {
    expect(clientTypesOf(SecuritySignMiniAppController)).toEqual([...NATIVE])
  })

  it('白名单常量自检：Web/Desktop 与 native 两端并集恰为四端', () => {
    expect([...WEB_DESKTOP, ...NATIVE].sort()).toEqual([...ALL_FOUR].sort())
  })
})
