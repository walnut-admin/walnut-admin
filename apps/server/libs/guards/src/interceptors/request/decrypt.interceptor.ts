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
 * 请求体信封解密。客户端把字段值替换为 `base64(JSON{enc,key,iv,ct,tag})`：
 * `key = RSA-OAEP-SHA256(serverRsaPubKey, aesKey)`，iv 12B、tag 16B；服务端用 RSA
 * 私钥解出 AES key 再 AES-GCM 解明文，与 `SecurityRsaService` 逐字节互逆。
 * 明文必须真的替换 `request.body`（`@Body`、ValidationPipe、Sign 之后的读腿都看它），
 * 同时写 `request._decryptedBody` 兼容 `@WalnutAdminDecoratorBody`。
 * 兼容：只解信封，非信封值原样透传（灰度期 / E2E / 存量 api-spec）；字段级严格模式留作
 * 后续硬化 —— 服务端单方面强制会让未启用的客户端拿到 40011 且无法自愈。
 * 错误路径：信封可识别但解不开 ⇒ 40011，admin 侧清缓存公钥 → 重新拉取 → 重放。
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
  ): Promise<T> {
    // 噪声过滤，**不是安全边界** —— isPostman 已被 isDev 门住（生产恒 false），权威说明见 apps/api/src/middleware/src/user-agent.middleware.ts 的 isPostmanRuntimeRequest。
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
    this.logger.log(`Decrypting request fields: ${fieldsArray.join(', ')}`)

    // 用 unknown 取值再逐字段收窄 —— Recordable 的索引是 any，会带出 no-unsafe-assignment
    const source = data as Record<string, unknown>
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

    this.logger.debug(
      // 只打 path（不含 query）：URL 的 query 可能带一次性凭据 / 验证码原文。
      `Request decryption interceptor triggered for ${request.method} ${request.path}`,
    )

    try {
      const decryptedBody = await this.decryptRequest<Recordable>(
        request,
        request.body as Recordable,
        decryptFields ?? [],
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
