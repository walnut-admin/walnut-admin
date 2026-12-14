import type { IWalnutAdminConstDecoratorDynamicAuthorizationOptions } from '@walnut-server/const/decorator/auth'

import { SetMetadata } from '@nestjs/common'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'

/**
 * K5 · 动态权限豁免（只写 metadata，不挂 guard）。
 * 全局 Authorization 读到本标记就跳过静态 `PERMISSION`（适用面仅限按参数决定权限
 * 的路由，例如 AppKeyCurrent 的 AES_KEY_URL）；路由仍必须有显式动态 guard，且
 * owner/reason/expiresAt 与覆盖豁免表逐条一致。
 */
export function DynamicAuthorization(
  options: IWalnutAdminConstDecoratorDynamicAuthorizationOptions,
) {
  const owner = options?.owner?.trim() ?? ''
  const reason = options?.reason?.trim() ?? ''
  const expiresAt = options?.expiresAt?.trim() ?? ''

  if (owner === '' || reason === '') {
    throw new TypeError('[dynamic-authorization] @DynamicAuthorization 必须带非空 owner / reason')
  }

  if (Number.isNaN(new Date(expiresAt).getTime())) {
    throw new TypeError('[dynamic-authorization] @DynamicAuthorization 的 expiresAt 必须是合法日期')
  }

  return SetMetadata(WalnutAdminConstDecoratorAuthMetadataKey.DYNAMIC_AUTHORIZATION, {
    owner,
    reason,
    expiresAt,
  } satisfies IWalnutAdminConstDecoratorDynamicAuthorizationOptions)
}
