import type { ExecutionContext } from '@nestjs/common'
import { applyDecorators, createParamDecorator, SetMetadata, UseInterceptors } from '@nestjs/common'
import { WalnutAdminConstDecoratorEncryptMetadataKey } from '@walnut-server/const/decorator/encrypt'
import { WalnutAdminInterceptorRequestDecrypt } from '../interceptors/request/decrypt.interceptor'
import { WalnutAdminInterceptorResponseEncrypt } from '../interceptors/response/encrypt.interceptor'

/**
 * @description AES encrypt response data
 */
export function WalnutAdminDecoratorEncryptResponse<T>(fields?: keyof T | (keyof T)[]) {
  return applyDecorators(
    SetMetadata(WalnutAdminConstDecoratorEncryptMetadataKey.RES_ENCRYPT, fields),
    UseInterceptors(WalnutAdminInterceptorResponseEncrypt),
  )
}

export interface IWalnutAdminDecryptRequestOptions {
  /**
   * 严格信封模式（R4）：声明字段只要「存在且非空」就必须是 `base64(JSON{enc,key,iv,ct,tag})`
   * 信封；缺省 / `null` / `''` 视为未提交（允许，例如非 security 模式的锁屏解锁不带密码）。
   * 非空但非信封（含坏信封、非字符串）→ 40011（`WalnutAdminExceptionRsaDecryptFailed`），
   * 与「信封解不开」同一自愈语义。缺省 false：保留非信封原样透传的旧行为。
   */
  strict?: boolean
}

/**
 * @description AES decrypt request data
 */
export function WalnutAdminDecoratorDecryptRequest<T>(
  fields?: keyof T | (keyof T)[],
  options: IWalnutAdminDecryptRequestOptions = {},
) {
  return applyDecorators(
    SetMetadata(WalnutAdminConstDecoratorEncryptMetadataKey.REQ_DECRYPT, fields),
    SetMetadata(
      WalnutAdminConstDecoratorEncryptMetadataKey.REQ_DECRYPT_STRICT,
      options.strict === true,
    ),
    UseInterceptors(WalnutAdminInterceptorRequestDecrypt),
  )
}

/**
 * @description Decrypted aes request body
 */
export const WalnutAdminDecoratorBody = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): any => {
    const request = ctx.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
    return request._decryptedBody
  },
)
