import {
  WalnutAdminConstDecoratorJwtFreeKey,
  WalnutAdminConstDecoratorJwtOptionalKey,
} from '@walnut-server/auth/modules/jwt/jwt-access.guard'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { ClientType, Realm } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  AuthenticatedOnly,
  AuthFlow,
  Public,
  RequireClientType,
  RequireRealm,
} from '../auth.decorator'

/**
 * K2 准入元数据装饰器：只写 key，不挂 guard。
 *
 * 判据：`@Public` 组合 JwtFree/JwtOptional + reason；空数组 / 非法值在定义期 fail-closed；
 * `@AuthFlow` 只接受 login / refresh。这些元数据由 RealmGuard（entry）与 K3.5 覆盖门禁消费。
 */

class ProbeController {
  @Public({ reason: 'probe public' })
  publicHandler() {}

  @Public({ reason: 'probe optional', auth: 'optional' })
  optionalHandler() {}

  @RequireRealm(Realm.ADMIN, Realm.APP)
  realmHandler() {}

  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  clientHandler() {}

  @AuthenticatedOnly()
  authenticatedHandler() {}

  @AuthFlow('login')
  loginHandler() {}

  @AuthFlow('refresh')
  refreshHandler() {}
}

function methodMetadata(propertyKey: keyof ProbeController, key: symbol): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(ProbeController.prototype, propertyKey)
  const target = descriptor?.value as object
  return Reflect.getMetadata(key, target)
}

describe('@Public：组合 JwtFree / JwtOptional + reason', () => {
  it('默认组合 JwtFree，并写入 reason', () => {
    expect(methodMetadata('publicHandler', WalnutAdminConstDecoratorJwtFreeKey)).toBe(true)
    expect(methodMetadata('publicHandler', WalnutAdminConstDecoratorJwtOptionalKey)).toBeUndefined()
    expect(
      methodMetadata('publicHandler', WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC),
    ).toEqual({
      reason: 'probe public',
      auth: 'none',
    })
  })

  it("auth='optional' 组合 JwtOptional（可选认证），不写 JwtFree", () => {
    expect(methodMetadata('optionalHandler', WalnutAdminConstDecoratorJwtOptionalKey)).toBe(true)
    expect(methodMetadata('optionalHandler', WalnutAdminConstDecoratorJwtFreeKey)).toBeUndefined()
    expect(
      methodMetadata('optionalHandler', WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC),
    ).toEqual({ reason: 'probe optional', auth: 'optional' })
  })

  it('reason 缺失 / 空串在定义期抛错', () => {
    expect(() => Public({ reason: '' })).toThrow(/reason/)
    expect(() => Public({ reason: '   ' })).toThrow(/reason/)
    // @ts-expect-error reason 必填
    expect(() => Public({})).toThrow(/reason/)
  })
})

describe('@RequireRealm / @RequireClientType：空数组与非法值 fail-closed', () => {
  it('写入数组元数据', () => {
    expect(methodMetadata('realmHandler', WalnutAdminConstDecoratorAuthMetadataKey.REALM)).toEqual([
      Realm.ADMIN,
      Realm.APP,
    ])
    expect(
      methodMetadata('clientHandler', WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE),
    ).toEqual([ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP])
  })

  it('空数组在定义期抛错', () => {
    expect(() => RequireRealm()).toThrow(/至少需要一个取值/)
    expect(() => RequireClientType()).toThrow(/至少需要一个取值/)
  })

  it('非法值在定义期抛错', () => {
    // @ts-expect-error 非法 realm
    expect(() => RequireRealm('tenant')).toThrow(/非法 realm/)
    // @ts-expect-error 非法 clientType
    expect(() => RequireClientType('browser')).toThrow(/非法 clientType/)
  })
})

describe('@AuthenticatedOnly / @AuthFlow', () => {
  it('authenticatedOnly 写受控 key', () => {
    expect(
      methodMetadata(
        'authenticatedHandler',
        WalnutAdminConstDecoratorAuthMetadataKey.AUTHENTICATED_ONLY,
      ),
    ).toBe(true)
  })

  it('authFlow 只接受 login / refresh，并写受控 key', () => {
    expect(methodMetadata('loginHandler', WalnutAdminConstDecoratorAuthMetadataKey.AUTH_FLOW)).toBe(
      'login',
    )
    expect(
      methodMetadata('refreshHandler', WalnutAdminConstDecoratorAuthMetadataKey.AUTH_FLOW),
    ).toBe('refresh')

    expect(() => AuthFlow('signup' as never)).toThrow(/login.*refresh/)
  })
})
