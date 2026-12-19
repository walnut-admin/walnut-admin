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
 * 令牌轮换的**响应** DTO（refresh / MFA / TOTP / WebAuthn 共用）。
 *
 * 与登录 `AuthSuccessDTO` 的差异：**没有 `sessionKey`**（会话签名根密钥只在登录时回来
 * 一次；轮换不会重新下发）。旧实现复用登录 DTO，schema 把 `sessionKey` 标成 required。
 *
 * `refreshToken` / `clientType` 保留 `?`：它们是按端条件出现的响应字段（响应 DTO 不经
 * ValidationPipe，不存在「类型 ? vs 校验 required」的双真源）；请求 DTO 的可选性仍走
 * `validateOptions.optional` / `default`。
 */
export class AuthTokenRotationDTO {
  constructor(partial: Partial<AuthTokenRotationDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  accessToken: string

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

/**
 * 登录成功的**响应** DTO（OPAQUE / OTP / Google 等全部登录方式）。
 *
 * `sessionKey` 是会话签名派生根密钥（Redis 只存哈希、原文只在登录回传一次）；轮换响应
 * （`AuthTokenRotationDTO`）不含 `sessionKey` / `sessionExportKey`。
 * `sessionExportKey` 是**会话加密用途**的 per-session key（与 `sessionKey` 用途分离，不得用于签名）：
 * 所有登录方式统一由服务端生成独立随机 32B（base64url）返回；**服务端可见**，不是对服务端的 E2E 密钥；
 * OPAQUE 的 client-only `exportKey` 不参与本字段（保留未来真 E2E 扩展）。只在登录响应出现，
 * refresh / MFA / TOTP / WebAuthn 轮换不重发。
 */
export class AuthSuccessDTO extends AuthTokenRotationDTO {
  constructor(partial: Partial<AuthSuccessDTO>) {
    super(partial)
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  sessionKey: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: {
      required: false,
      title: 'per-session export key for client-side encryption',
      description:
        'Independent 32-byte base64url per-session encryption key, separate from the signing sessionKey. Returned at login for every login method (OPAQUE, OTP, Google, GitHub/Gitee, WeChat, QR, device claim); server-visible (not end-to-end to the server). Never reissued on refresh/MFA/rotate.',
    },
  })
  // 与 refreshToken 同口径：缺省时 class-transformer 的 booleanString Transform
  // 会把 undefined 物化成 null 落成自有属性；放在字段装饰器下方把它还原成 undefined（JSON 消失）。
  @Transform(({ value }: { value: unknown }) => (value === null ? undefined : value), {
    toPlainOnly: true,
  })
  sessionExportKey?: string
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
 * `POST /auth/refresh` 的请求体（只文档化，不绑 `@Body()` 校验）。
 *
 * 三通道优先级：cookie → `x-refresh-token` header → `body.refreshToken`。
 * 非浏览器端没有 cookie jar，刷新时必须把 jti 放 header 或 body；`clientType` 是
 * 端声明（与 `x-client-type` 同源，header 优先）。
 */
export class AuthRefreshDTO {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      required: false,
      title: 'refresh token jti (non-browser clients only)',
      description:
        'Alternative to the RT_JTI cookie / X-Refresh-Token header. Only needed by clients without a cookie jar.',
    },
  })
  refreshToken?: string

  @WalnutAdminDecoratorFieldEnum(() => ClientType, {
    validateOptions: { optional: true },
    swaggerOptions: { required: false, title: 'client type declaration' },
  })
  clientType?: IWalnutAdminClientType
}

/**
 * `POST /auth/google` 的请求体（Google FedCM）。
 *
 * `credential` 是 Google Identity Services 回调里的 `credential`（id_token）；passport-local
 * 策略用同名 usernameField 读取。`clientType` 与 header `x-client-type` 同源，
 * 入口白名单只允许 admin-web / admin-desktop。
 */
export class AuthGoogleLoginDTO {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'Google FedCM id_token (credential)',
      description: 'The `credential` value returned by Google Identity Services (GIS) callback.',
    },
  })
  credential: string

  @WalnutAdminDecoratorFieldEnum(() => ClientType, {
    validateOptions: { optional: true },
    swaggerOptions: { required: false, title: 'client type declaration' },
  })
  clientType?: IWalnutAdminClientType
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
