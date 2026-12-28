export const WalnutAdminConstDecoratorFreeResponseMetadataKey = {
  FREE_RESPONSE: 'WALNUT_ADMIN_CONST_DECORATOR_METADATAKEY_FREE_RESPONSE',
} as const

/**
 * 响应本身用于交付 / 重置「请求签名材料」的端点标记（设备注册、RSA 公钥、
 * sign challenge/initial/aes-key/reset 等）。客户端在收到并解包该响应之前无法持有验签材料，
 * 因此响应签名拦截器必须跳过这些端点；这不是路径/策略白名单，而是协议客观例外。
 */
export const WalnutAdminConstDecoratorResponseSignBootstrapMetadataKey = {
  RESPONSE_SIGN_BOOTSTRAP: 'WALNUT_ADMIN_CONST_DECORATOR_METADATAKEY_RESPONSE_SIGN_BOOTSTRAP',
} as const
