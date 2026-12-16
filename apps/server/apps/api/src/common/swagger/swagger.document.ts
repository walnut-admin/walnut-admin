import type { INestApplication, Type } from '@nestjs/common'
import type { OpenAPIObject } from '@nestjs/swagger'

import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core'
import { ApiBearerAuth, ApiExtension, ApiSecurity, SwaggerModule } from '@nestjs/swagger'
import {
  WalnutAdminConstDecoratorJwtFreeKey,
  WalnutAdminConstDecoratorJwtOptionalKey,
} from '@walnut-server/auth'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'
import { WalnutAdminConstDecoratorRoleMetadataKey } from '@walnut-server/const/decorator/role'
import {
  WalnutAdminConstDecoratorCapFreeKey,
  WalnutAdminConstDecoratorDeviceFreeKey,
  WalnutAdminConstDecoratorLockKey,
  WalnutAdminConstDecoratorMFAKey,
  WalnutAdminConstDecoratorSignFreeKey,
} from '@walnut-server/guards'

import { buildSwaggerDocumentOptions } from './swagger.options'

/**
 * OpenAPI 文档的**唯一组装点**：bearer 注入 + `x-walnut-*` 授权/守卫扩展 + createDocument。
 *
 * 注入必须在 `app.init()` 之后：类级 `JwtFree` / `HasRole` 元数据此时才齐（方法装饰器里
 * 读不到类级元数据）。判据与运行期 guard 用同一个 `Reflector.getAllAndOverride`，文档
 * 不会与运行时漂移；幂等标记让 Scalar 的反复 createDocument 保持空转。
 *
 * 扩展与三档 security 的完整裁决（Q4-a / Optional / 匿名为什么不写 security）见：
 * // LINK: apps/docs/src/zh-CN/content/backend/permissions/authorization.md
 */

/** 幂等标记：同一 handler 只注入一次（createDocument 可能被反复调用，如 Scalar 每次请求重建文档） */
const WALNUT_ADMIN_SWAGGER_BEARER_INJECTED = Symbol('WALNUT_ADMIN_SWAGGER_BEARER_INJECTED')

interface IWalnutAdminGuardExtension {
  jwt: 'free' | 'optional' | 'required'
  device: 'free' | 'required'
  sign: 'free' | 'required'
  cap: 'free' | 'required'
  mfa: 'free' | 'required'
  lock: 'free' | 'required'
}

function freeOrRequired(isFree: boolean | undefined): 'free' | 'required' {
  return isFree === true ? 'free' : 'required'
}

/**
 * 给所有 handler 注入 bearer 声明 + 授权/守卫扩展，返回本次注入的 operation 数。
 * 判据与全局 guard 链一致（同一个 Reflector key、方法级覆盖类级）；须在 app.init() 之后调用。
 */
export function applySwaggerBearerAuth(app: INestApplication): number {
  const reflector = app.get(Reflector)
  const discoveryService = app.get(DiscoveryService)
  const metadataScanner = app.get(MetadataScanner)

  let injected = 0

  for (const wrapper of discoveryService.getControllers()) {
    const metatype = wrapper.metatype as Type | null | undefined
    if (typeof metatype !== 'function' || metatype.prototype === undefined) continue

    const prototype = metatype.prototype as Record<string, unknown>

    for (const methodKey of metadataScanner.getAllMethodNames(prototype)) {
      const handler = prototype[methodKey]
      if (typeof handler !== 'function') continue

      if (Reflect.getMetadata(WALNUT_ADMIN_SWAGGER_BEARER_INJECTED, handler) === true) continue

      const descriptor = Object.getOwnPropertyDescriptor(prototype, methodKey)
      // 类方法恒为 data property（descriptor.value 即 handler）；拿不到描述符时跳过而不是
      // 直接调 ApiBearerAuth() —— 它会退化成写到 **原型** 上（openapi 读的是 handler 函数本体）。
      if (!descriptor || typeof descriptor.value !== 'function') continue

      const metadataTargets = [handler as (...args: unknown[]) => unknown, metatype] as const

      const isAnonymous =
        reflector.getAllAndOverride<boolean>(WalnutAdminConstDecoratorJwtFreeKey, [
          ...metadataTargets,
        ]) === true

      const isOptional =
        reflector.getAllAndOverride<boolean>(WalnutAdminConstDecoratorJwtOptionalKey, [
          ...metadataTargets,
        ]) === true

      if (!isAnonymous) {
        ApiBearerAuth()(prototype, methodKey, descriptor)

        // JwtOptional：追加空要求 {} = 「不带凭据也可以」。ApiSecurity 的 metadata 是
        // concat 语义（extendMetadata），所以这一步得到 [{ bearer: [] }, {}] 而不是覆盖。
        if (isOptional) ApiSecurity({})(prototype, methodKey, descriptor)
      }

      const permission = reflector.getAllAndOverride<string | string[]>(
        WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION,
        [...metadataTargets],
      )
      if (permission !== undefined) {
        ApiExtension('x-walnut-permission', permission)(prototype, methodKey, descriptor)
      }

      const role = reflector.getAllAndOverride<string | string[]>(
        WalnutAdminConstDecoratorRoleMetadataKey.ROLE,
        [...metadataTargets],
      )
      if (role !== undefined) {
        ApiExtension('x-walnut-role', role)(prototype, methodKey, descriptor)
      }

      const roleMode = reflector.getAllAndOverride<string>(
        WalnutAdminConstDecoratorRoleMetadataKey.ROLE_MODE,
        [...metadataTargets],
      )
      if (role !== undefined && roleMode !== undefined) {
        ApiExtension('x-walnut-role-mode', roleMode)(prototype, methodKey, descriptor)
      }

      const capFree = reflector.getAllAndOverride<boolean | 'native'>(
        WalnutAdminConstDecoratorCapFreeKey,
        [...metadataTargets],
      )

      const guards: IWalnutAdminGuardExtension = {
        jwt: isAnonymous ? 'free' : isOptional ? 'optional' : 'required',
        device: freeOrRequired(
          reflector.getAllAndOverride<boolean>(WalnutAdminConstDecoratorDeviceFreeKey, [
            ...metadataTargets,
          ]),
        ),
        sign: freeOrRequired(
          reflector.getAllAndOverride<boolean>(WalnutAdminConstDecoratorSignFreeKey, [
            ...metadataTargets,
          ]),
        ),
        // `'native'` 只豁免原生声明端：OpenAPI 的默认（浏览器）口径仍是 required。
        cap: freeOrRequired(capFree === true),
        mfa: freeOrRequired(
          reflector.getAllAndOverride<boolean>(WalnutAdminConstDecoratorMFAKey, [
            ...metadataTargets,
          ]),
        ),
        lock: freeOrRequired(
          reflector.getAllAndOverride<boolean>(WalnutAdminConstDecoratorLockKey, [
            ...metadataTargets,
          ]),
        ),
      }
      ApiExtension('x-walnut-guards', guards)(prototype, methodKey, descriptor)

      Reflect.defineMetadata(WALNUT_ADMIN_SWAGGER_BEARER_INJECTED, true, handler)

      injected += 1
    }
  }

  return injected
}

/** 组装 OpenAPI 文档：先注入 bearer 声明与授权扩展，再 createDocument（main.ts 与离线导出共用） */
export function createSwaggerDocument(app: INestApplication): OpenAPIObject {
  applySwaggerBearerAuth(app)

  return SwaggerModule.createDocument(app, buildSwaggerDocumentOptions())
}
