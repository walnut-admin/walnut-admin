export const WalnutAdminConstDecoratorEncryptMetadataKey = {
  RES_ENCRYPT: 'WALNUT_ADMIN_CONST_DECORATOR_METADATAKEY_RES_ENCRYPT',
  REQ_DECRYPT: 'WALNUT_ADMIN_CONST_DECORATOR_METADATAKEY_REQ_DECRYPT',
  /**
   * 请求解密严格模式（布尔）：声明字段只要「存在且非空」就必须是 AES-GCM 信封，否则 40011。
   * 缺省（未声明）= 非严格，保留旧行为（非信封原样透传）。
   */
  REQ_DECRYPT_STRICT: 'WALNUT_ADMIN_CONST_DECORATOR_METADATAKEY_REQ_DECRYPT_STRICT',
} as const
