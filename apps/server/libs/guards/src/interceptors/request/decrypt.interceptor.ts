import { Buffer } from 'node:buffer'
import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { WalnutAdminConstDecoratorEncryptMetadataKey } from '@walnut-server/const/decorator/encrypt'

import { WalnutAdminExceptionRsaDecryptFailed } from '@walnut-server/exceptions/business/rsa'
import { SecurityRsaService } from '@walnut-server/rsa'
import { Recordable } from 'easy-fns-ts'
import isNil from 'lodash/isNil.js'
import { Observable, throwError } from 'rxjs'
import { catchError, tap } from 'rxjs/operators'

/**
 * 请求体信封解密：`base64(JSON{enc,key,iv,ct,tag})`，`key = RSA-OAEP-SHA256(serverRsaPubKey, aesKey)`；
 * RSA 私钥解出 AES key 再 AES-GCM 还原，明文替换 `request.body`（`@Body` / ValidationPipe / Sign 都看它）
 * 并写 `_decryptedBody`。默认非严格（非信封透传，兼容灰度）；`{ strict: true }` 时声明字段
 * 非空且非信封 ⇒ 40011（与信封解不开同一自愈语义），缺省 / `null` / `''` 放行，先整体校验再解密。
 * `isPostman` 跳过保留：dev 噪声过滤、**不是安全边界**（生产恒 false）。信封解不开 ⇒ 40011。
 */
@Injectable()
export class WalnutAdminInterceptorRequestDecrypt implements NestInterceptor {
  private readonly logger = new Logger(WalnutAdminInterceptorRequestDecrypt.name)

  constructor(
    private readonly reflector: Reflector,
    private readonly securityRsaService: SecurityRsaService,
  ) {}

  /**
   * 值是否是 admin `encryptRequestValue` 产出的 AES-GCM 信封（形状判定，不做解密）。
   * 公开 static 方便单测与其它消费者复用同一判据。
   */
  static isCipherEnvelope(value: unknown): value is string {
    if (typeof value !== 'string' || value.length === 0) {
      return false
    }

    try {
      const payload = JSON.parse(Buffer.from(value, 'base64').toString('utf8')) as Recordable | null
      return (
        payload !== null &&
        typeof payload === 'object' &&
        payload.enc === 'AES_256_GCM' &&
        typeof payload.key === 'string' &&
        payload.key.length > 0 &&
        typeof payload.iv === 'string' &&
        payload.iv.length > 0 &&
        typeof payload.ct === 'string' &&
        typeof payload.tag === 'string' &&
        payload.tag.length > 0
      )
    } catch {
      return false
    }
  }

  private async decryptRequest<T>(
    request: IWalnutAdminExpressRequest,
    data: T extends Recordable ? T : any,
    fields: keyof T | (keyof T)[],
    strict = false,
  ): Promise<T> {
    // 噪声过滤，**不是安全边界** —— isPostman 已被 isDev 门住（生产恒 false），权威说明见 apps/api/src/middleware/src/user-agent.middleware.ts 的 isPostmanRuntimeRequest。
    // R4：严格模式下同样保留该 dev 例外（生产恒 false；E2E 用真实加密，不走它）。
    if (request.isPostman) {
      this.logger.debug(`Skipping decryption for Postman request`)
      return data
    }

    if (isNil(fields) || (Array.isArray(fields) && fields.length === 0)) {
      this.logger.debug(`No decrypt fields specified, skipping decryption`)
      return data
    }

    if (isNil(data) || typeof data !== 'object') {
      this.logger.debug(`Request body is empty / not an object, skipping decryption`)
      return data
    }

    const fieldsArray = (Array.isArray(fields) ? fields : [fields]) as string[]
    this.logger.log(
      `Decrypting request fields: ${fieldsArray.join(', ')}${strict ? ' (strict envelopes)' : ''}`,
    )

    // 用 unknown 取值再逐字段收窄 —— Recordable 的索引是 any，会带出 no-unsafe-assignment
    const source = data as Record<string, unknown>

    // R4 严格模式：先整体校验「非空字段必须是信封」，再解密 —— 避免部分字段已解后才拒绝。
    // 缺省 / null / '' 是「未提交」的同一语义（锁屏密码在非 security 模式可缺省），放行。
    if (strict) {
      for (const key of fieldsArray) {
        const raw = source[key]
        if (raw === undefined || raw === null || raw === '') {
          continue
        }
        if (!WalnutAdminInterceptorRequestDecrypt.isCipherEnvelope(raw)) {
          // 不记录字段值 / 长度等可能是明文的细节；只记录字段名。
          this.logger.warn(
            `Strict request envelope required: field ${key} is present but not a cipher envelope`,
          )
          throw new WalnutAdminExceptionRsaDecryptFailed()
        }
      }
    }

    const decryptedBody: Record<string, unknown> = { ...source }
    let decryptedCount = 0

    try {
      for (const key of fieldsArray) {
        const raw = source[key]

        // 非信封值原样保留（兼容未启用信封的客户端，见文件头）
        if (!WalnutAdminInterceptorRequestDecrypt.isCipherEnvelope(raw)) {
          this.logger.debug(`Field ${key} is not a cipher envelope, passed through`)
          continue
        }

        decryptedBody[key] =
          await this.securityRsaService.decryptRequestValueWIthServerRsaPrivKey(raw)
        decryptedCount += 1
        this.logger.debug(`Decrypted field: ${key}`)
      }

      this.logger.log(`Successfully decrypted ${decryptedCount}/${fieldsArray.length} fields`)
      return decryptedBody as T
    } catch (error) {
      this.logger.error(`Failed to decrypt request fields`, error)

      // 所有信封解密失败都收敛到 40011（客户端可自愈），不把底层原因（明文 / 栈）回给客户端
      if (error instanceof WalnutAdminExceptionRsaDecryptFailed) {
        throw error
      }

      throw new WalnutAdminExceptionRsaDecryptFailed()
    }
  }

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<string>> {
    const ctx = context.switchToHttp()
    const request = ctx.getRequest<IWalnutAdminExpressRequest>()

    const decryptFields = this.reflector.getAllAndOverride<string | string[] | undefined>(
      WalnutAdminConstDecoratorEncryptMetadataKey.REQ_DECRYPT,
      [context.getHandler(), context.getClass()],
    )
    const strict =
      this.reflector.getAllAndOverride<boolean>(
        WalnutAdminConstDecoratorEncryptMetadataKey.REQ_DECRYPT_STRICT,
        [context.getHandler(), context.getClass()],
      ) === true

    this.logger.debug(
      // 只打 path（不含 query）：URL 的 query 可能带一次性凭据 / 验证码原文。
      `Request decryption interceptor triggered for ${request.method} ${request.path}`,
    )

    try {
      const decryptedBody = await this.decryptRequest<Recordable>(
        request,
        request.body as Recordable,
        decryptFields ?? [],
        strict,
      )

      // 真的换掉 body：@Body + ValidationPipe 从这里取（旧实现只写 _decryptedBody，
      // 校验拿到的仍是密文 —— 这就是「信封最后一公里」断在哪里的原因）
      request.body = decryptedBody
      request._decryptedBody = decryptedBody

      this.logger.debug(`Request body decryption completed`)
    } catch (error) {
      this.logger.error(`Request decryption failed, terminating request`, error)
      throw error
    }

    // request keep going
    return next.handle().pipe(
      tap(() => {
        this.logger.debug(`Request processing completed`)
      }),
      catchError((error) => {
        this.logger.error(`Error occurred after decryption: ${error}`, error)
        return throwError(() => error as Error)
      }),
    )
  }
}
