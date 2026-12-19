import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common'
import { Reflector } from '@nestjs/core'

import { WalnutAdminConstDecoratorEncryptMetadataKey } from '@walnut-server/const/decorator/encrypt'
import { SecurityRsaService } from '@walnut-server/rsa'
import { Recordable } from 'easy-fns-ts'
import isNil from 'lodash/isNil.js'
import omit from 'lodash/omit.js'
import { from, Observable } from 'rxjs'
import { switchMap, tap } from 'rxjs/operators'
import { resolveSignDeviceSource } from '../../guards/sign-device-source'

@Injectable()
export class WalnutAdminInterceptorResponseEncrypt implements NestInterceptor {
  private readonly logger = new Logger(WalnutAdminInterceptorResponseEncrypt.name)

  constructor(
    private readonly reflector: Reflector,
    private readonly securityRsaService: SecurityRsaService,
  ) {}

  private async cryptoResponse<T>(
    request: IWalnutAdminExpressRequest,
    data: T extends Recordable ? T : any,
    fields: keyof T | (keyof T)[],
  ) {
    // 噪声过滤，**不是安全边界** —— isPostman 已被 isDev 门住（生产恒 false），权威说明见 apps/api/src/middleware/src/user-agent.middleware.ts 的 isPostmanRuntimeRequest。
    if (request.isPostman) {
      this.logger.debug(`Skipping encryption for Postman request`)
      return data
    }

    if (isNil(fields) || (Array.isArray(fields) && fields.length === 0)) {
      this.logger.debug(`No encrypt fields specified, skipping encryption`)
      return data
    }

    // Round6：deviceId 来源与 SignGuard / 握手同一判定（admin/desktop 签名 cookie；native 用
    // AT 绑定的 x-device-id header；/aes-key 可选 JWT 已写入 req.user/auth.subject）。解析失败
    // 用空 deviceId 走缓存查询 → 40012（不吞、不发明文）。
    const deviceResolution = resolveSignDeviceSource(request)
    const deviceId = deviceResolution.ok ? deviceResolution.deviceId : ''

    if (!deviceResolution.ok) {
      this.logger.warn(
        `Cannot resolve device for response encryption: reason=${deviceResolution.reason}, ` +
          `client=${deviceResolution.profile.clientType}, native=${deviceResolution.profile.native}`,
      )
    }

    const fieldsArray = Array.isArray(fields) ? fields : [fields]

    this.logger.log(
      `Encrypting response fields: ${fieldsArray.join(', ')} for device: ${deviceId?.substring(0, 8)}...`,
    )

    try {
      if (Array.isArray(fields)) {
        const cryptedEntries = await Promise.all(
          fields.map(async (k) => {
            const encrypted = await this.securityRsaService.encryptResponseValueWithClientRsaPubKey(
              deviceId,
              data[k],
            )
            this.logger.debug(`Encrypted field: ${String(k)}`)
            return [k, encrypted]
          }),
        )

        const cryptedObject = Object.fromEntries(cryptedEntries) as T
        this.logger.log(`Successfully encrypted ${fields.length} fields`)
        return Object.assign(omit(data, fields), cryptedObject)
      }

      const cryptedValue = await this.securityRsaService.encryptResponseValueWithClientRsaPubKey(
        deviceId,
        data[fields],
      )
      this.logger.log(`Successfully encrypted field: ${String(fields)}`)
      return Object.assign(omit(data, fields), { [fields as string]: cryptedValue })
    } catch (error) {
      this.logger.error(`Failed to encrypt response fields`, error)
      throw error
    }
  }

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<Recordable>> {
    const ctx = context.switchToHttp()
    const request = ctx.getRequest<IWalnutAdminExpressRequest>()

    const encryptFields: string[] = this.reflector.getAllAndOverride(
      WalnutAdminConstDecoratorEncryptMetadataKey.RES_ENCRYPT,
      [context.getHandler(), context.getClass()],
    )

    this.logger.debug(
      // 只打 path（不含 query）：URL 的 query 可能带一次性凭据 / 验证码原文。
      `Response encryption interceptor triggered for ${request.method} ${request.path}`,
    )

    return next.handle().pipe(
      switchMap((data: Recordable) => {
        this.logger.debug(`Processing response data for encryption`)
        return from(this.cryptoResponse(request, data, encryptFields))
      }),
      tap(() => {
        this.logger.debug(`Response encryption completed`)
      }),
    )
  }
}
