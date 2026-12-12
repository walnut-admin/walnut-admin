/**
 * 准入元数据的 metadata key（K1 先落 key，装饰器在 K2 落）。
 *
 * 放在中立的 `@walnut-server/const`：`libs/auth` 的 AuthPolicyService 与
 * `libs/guards` 的 RealmGuard 都能 import，同时避免 auth → guards 反向依赖
 * （auth-kernel-refactor-plan §1.1）。K1 没有任何 handler 声明这些 key，因此
 * RealmGuard 对所有请求只记 `metadata_missing`，零行为变化。
 */
export const WalnutAdminConstDecoratorAuthMetadataKey = {
  /**
   * 匿名端点声明（`@Public({ reason, auth })`，K2）。
   *
   * 只承载「为什么允许匿名 + 是否可选认证」，**不替代** JwtFree / JwtOptional 的
   * metadata key（`@Public` 内部组合它们）：JWT guard 继续读原 key，覆盖门禁读本 key
   * 的 reason。重复声明无害（同一 handler 既有类级 JwtFree 又有方法级 @Public）。
   */
  PUBLIC: Symbol('WALNUT_ADMIN_CONST_DECORATOR_METADATAKEY_PUBLIC'),
  /** 端点允许的账号域列表（`@RequireRealm`） */
  REALM: Symbol('WALNUT_ADMIN_CONST_DECORATOR_METADATAKEY_REALM'),
  /** 端点允许的客户端形态列表（`@RequireClientType`） */
  CLIENT_TYPE: Symbol('WALNUT_ADMIN_CONST_DECORATOR_METADATAKEY_CLIENT_TYPE'),
  /** 端点只允许已认证主体（`@AuthenticatedOnly`） */
  AUTHENTICATED_ONLY: Symbol('WALNUT_ADMIN_CONST_DECORATOR_METADATAKEY_AUTHENTICATED_ONLY'),
  /** 匿名入口唯一标记（`@AuthFlow('login'|'refresh')`，K2） */
  AUTH_FLOW: Symbol('WALNUT_ADMIN_CONST_DECORATOR_METADATAKEY_AUTH_FLOW'),
  /** native 预认证端点（`@NativePreAuth`，K3） */
  NATIVE_PREAUTH: Symbol('WALNUT_ADMIN_CONST_DECORATOR_METADATAKEY_NATIVE_PREAUTH'),
  /** 动态授权声明（`@DynamicAuthorization`，K5） */
  DYNAMIC_AUTHORIZATION: Symbol('WALNUT_ADMIN_CONST_DECORATOR_METADATAKEY_DYNAMIC_AUTHORIZATION'),
} as const

/** `@AuthFlow` 的受控取值（K2 装饰器复用） */
export type IWalnutAdminConstDecoratorAuthFlow = 'login' | 'refresh'

/**
 * `@Public` 的声明形状（K2）：`reason` 必填（覆盖门禁的 owner/reason 判据），
 * `auth='optional'` 表示「可带 AT 也可匿名」（组合 JwtOptional），默认 `none`。
 */
export interface IWalnutAdminConstDecoratorPublicOptions {
  reason: string
  auth?: 'none' | 'optional'
}

/**
 * `@DynamicAuthorization` 的声明形状（K5）：按参数 / 运行时事实决定权限的路由。
 * 全局 Authorization 看到本元数据时**不套用静态 `PERMISSION`**（由显式动态 guard
 * 例如 `AppKeyCurrentGuard` 判定）；owner/reason/expiresAt 与覆盖豁免表同口径。
 */
export interface IWalnutAdminConstDecoratorDynamicAuthorizationOptions {
  owner: string
  reason: string
  expiresAt: string
}
