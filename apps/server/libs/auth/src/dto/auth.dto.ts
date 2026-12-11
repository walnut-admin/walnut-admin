import { IntersectionType } from '@nestjs/swagger'
import {
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldObject,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'

import type { IWalnutAdminClientType } from '@walnut/contract'
// meta 基座类随 menu 的 schema/ 并入改名 SysMenuMetaDTOBase。
// 这里是 IntersectionType/RealPickType 的**值**用法（mixin 工厂需要带装饰器的类），
// 纯类型形走 @walnut/contract 的 IWalnutAdminMenuMeta，装饰器类只能从 menu.dto 引
import { SysMenuDTOSafe, SysMenuDTOTree, SysMenuMetaDTOBase } from '@walnut-server/system'
import { RealPickType } from '@walnut-server/utils/dto'
import { ClientType } from '@walnut/contract'
import { Transform } from 'class-transformer'
// Note: Menu types (IMenuTreeItem, IVueRouteItem, ILayoutTabsItem, IIframeListItem) are now global

/**
 * 登录 / 轮换的**响应** DTO（只作出参，不经全局 ValidationPipe 校验，也不被客户端回传）。
 * 响应 DTO 例外（与 AGENTS「字段不写 `?`」的关系）：`refreshToken` / `clientType`
 * 是按端类型**条件出现**的字段 —— 浏览器端由构造方整体省略 `refreshToken`，服务端
 * 没有「缺省校验」这一维，也不存在「类型 ? vs 校验 required」的双真源。因此这里保留
 * `?` 表达「可能不出现在响应体里」；请求 DTO 仍必须用 `validateOptions.optional` /
 * `default` 表达可选性（见 `AuthSessionRevokeAllPayloadDTO` / `OtpVerifyDTO`）。
 */
export class AuthSuccessDTO {
  constructor(partial: Partial<AuthSuccessDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  accessToken: string

  @WalnutAdminDecoratorFieldString({})
  sessionKey: string

  /**
   * 非浏览器端（miniapp / mobile-app）的 RT 交付通道。
   * Web / 桌面壳继续只拿 HttpOnly `RT_JTI` cookie，响应体不出现本键；原生端
   * 拿 jti 后自行安全存储，刷新时放 `X-Refresh-Token` header（或 body.refreshToken）。
   * 判据是 **RT 行的 `client_type`**（服务端签发值），不是请求自报的 `x-client-type`。
   */
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      required: false,
      title: 'refresh token jti (non-browser clients only)',
      description:
        'Only returned when the RT row client_type is a non-browser client (admin-web / admin-desktop never get it, even if they declare another type). Send it back via X-Refresh-Token header or body.refreshToken on /auth/refresh and /auth/signout.',
    },
  })
  // 字符串字段装饰器的 booleanString Transform 会把 nil 物化成 null（落成自有属性），
  // 浏览器端「构造方省略 refreshToken」会因此在 wire 上变成 `refreshToken: null`。
  // 放在字段装饰器**下方**执行（class-transformer 按源码自上而下应用）：把「本就没有」还原成 undefined（JSON 序列化时消失），非浏览器端的字符串 jti 原样保留。
  @Transform(({ value }: { value: unknown }) => (value === null ? undefined : value), {
    toPlainOnly: true,
  })
  refreshToken?: string

  /** 本次签发所属的客户端形态（便于端侧断言自己拿到的是正确的端令牌） */
  @WalnutAdminDecoratorFieldEnum(() => ClientType, {
    swaggerOptions: { required: false, title: 'client type' },
  })
  clientType?: IWalnutAdminClientType
}

class VueRouteMetaDTO extends IntersectionType(
  SysMenuMetaDTOBase,
  RealPickType(SysMenuDTOSafe, ['type', 'title', 'icon'] as const),
) {}

// route tree dto
class AuthPermissionRouteTreeDTO extends RealPickType(SysMenuDTOSafe, [
  'name',
  'path',
  'component',
]) {
  @WalnutAdminDecoratorFieldObject(VueRouteMetaDTO, {})
  meta: VueRouteMetaDTO

  @WalnutAdminDecoratorFieldObject(AuthPermissionRouteTreeDTO, {
    isArray: true,
    swaggerOptions: {
      title: 'children routes',
    },
  })
  children: AuthPermissionRouteTreeDTO[]
}

// layout affixed tab items
class AuthPermissionAffixedTabsDTO extends RealPickType(SysMenuDTOSafe, ['name', 'path']) {
  @WalnutAdminDecoratorFieldObject(VueRouteMetaDTO, {})
  meta: VueRouteMetaDTO
}

// internal iframe list dto
class AuthPermissionInternalIframeDTO extends IntersectionType(
  RealPickType(SysMenuDTOSafe, ['name'] as const),
  RealPickType(SysMenuMetaDTOBase, ['url', 'cache'] as const),
) {
  constructor(partial: Partial<AuthPermissionInternalIframeDTO>) {
    super()
    Object.assign(this, partial)
  }
}

export class AuthCorePermissionsDTO {
  constructor(partial: Partial<AuthCorePermissionsDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldObject(SysMenuDTOTree, {
    isArray: true,
    swaggerOptions: {
      title: 'permission menu tree current user has',
    },
  })
  permissionMenuTree: IMenuTreeItem[]

  @WalnutAdminDecoratorFieldObject(AuthPermissionRouteTreeDTO, {
    isArray: true,
    swaggerOptions: {
      title: 'permission route tree current user has',
    },
  })
  permissionRouteTree: IVueRouteItem[]

  @WalnutAdminDecoratorFieldString({
    isArray: true,
    arrayOptions: { unique: true },
    swaggerOptions: {
      title: 'all the permission strings current user has',
    },
  })
  permissionStrings: string[]

  @WalnutAdminDecoratorFieldString({
    isArray: true,
    arrayOptions: { unique: true },
    swaggerOptions: {
      title: 'keep alive menu names list',
    },
  })
  keepAliveNames: string[]

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'index menu name, for page initial',
    },
  })
  indexMenuName: string

  @WalnutAdminDecoratorFieldObject(AuthPermissionAffixedTabsDTO, {
    isArray: true,
    swaggerOptions: {
      title: 'affixed tabs current user has',
    },
  })
  affixedTabs: ILayoutTabsItem[]

  @WalnutAdminDecoratorFieldObject(AuthPermissionInternalIframeDTO, {
    isArray: true,
    swaggerOptions: {
      title: 'internal iframe list current user has',
    },
  })
  internalIframeList: IIframeListItem[]
}

/**
 * `GET /auth/keys` 响应 —— 当前仅百度 AK 一个字段。`B` 经
 * `@WalnutAdminDecoratorEncryptResponse('B')` 替换为**握手 RSA 信封字符串**
 * （客户端私钥解密还原 vendor.baidu 明文）。仅文档化，wire 不变。
 */
export class AuthSecretKeysResponseDTO {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'Baidu AK',
      description:
        'RSA envelope payload string (decrypt with the client private key from the sign handshake)',
    },
  })
  B: string
}
