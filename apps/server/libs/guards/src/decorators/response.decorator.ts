import { SetMetadata } from '@nestjs/common'

import {
  WalnutAdminConstDecoratorFreeResponseMetadataKey,
  WalnutAdminConstDecoratorResponseSignBootstrapMetadataKey,
} from '@walnut-server/const/decorator/response'

export function WalnutAdminDecoratorFreeResponse() {
  return SetMetadata(WalnutAdminConstDecoratorFreeResponseMetadataKey.FREE_RESPONSE, true)
}

/**
 * 标记「响应用于交付 / 重置请求签名材料」的引导端点（设备注册、RSA 公钥、sign 握手族）：
 * 客户端在验证该响应前尚不持有对应材料（例如 `aesKey` 正在响应体中下发、或刚被重置），
 * 服务端跳过响应签。端点自身仍走正常信封 / 加密 / 请求签 / 准入；它不是响应签白名单。
 */
export function WalnutAdminDecoratorResponseSignBootstrap() {
  return SetMetadata(
    WalnutAdminConstDecoratorResponseSignBootstrapMetadataKey.RESPONSE_SIGN_BOOTSTRAP,
    true,
  )
}
