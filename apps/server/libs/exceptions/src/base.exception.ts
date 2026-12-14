import {
  BadRequestException,
  ForbiddenException,
  GatewayTimeoutException,
  HttpException,
  HttpStatus,
  HttpVersionNotSupportedException,
  InternalServerErrorException,
  NotFoundException,
  RequestTimeoutException,
  UnauthorizedException,
} from '@nestjs/common'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'

export class WalnutAdminExceptionBadRequest extends BadRequestException {
  constructor(payload?: IWalnutAdminExceptionConstructor) {
    const {
      errCode = WalnutAdminConstAppResponseCode.BAD_REQUEST,
      errMsg = `response.${errCode}`,
      // L1：承载业务附加信息（如锁屏退避的 retryAfterSec），与 Unauthorized 同口径
      meta,
      _devMsg,
    } = payload || {}
    super({ errType: BadRequestException.name, errCode, errMsg, meta, _devMsg })
  }
}

export class WalnutAdminExceptionUnauthorized extends UnauthorizedException {
  constructor(payload?: IWalnutAdminExceptionConstructor) {
    const {
      errCode = WalnutAdminConstAppResponseCode.UNAUTHORIZED,
      errMsg = `response.${errCode}`,
      meta,
    } = payload || {}
    super({ errType: UnauthorizedException.name, errCode, errMsg, meta })
  }
}

export class WalnutAdminExceptionForbidden extends ForbiddenException {
  constructor(payload?: IWalnutAdminExceptionConstructor) {
    const { errCode = WalnutAdminConstAppResponseCode.FORBIDDEN, errMsg = `response.${errCode}` } =
      payload || {}
    super({ errType: ForbiddenException.name, errCode, errMsg })
  }
}

export class WalnutAdminExceptionNotFound extends NotFoundException {
  constructor(payload?: IWalnutAdminExceptionConstructor) {
    const { errCode = WalnutAdminConstAppResponseCode.NOT_FOUND, errMsg = `response.${errCode}` } =
      payload || {}
    super({ errType: NotFoundException.name, errCode, errMsg })
  }
}

export class WalnutAdminExceptionRequestTimeout extends RequestTimeoutException {
  constructor(payload?: IWalnutAdminExceptionConstructor) {
    const {
      errCode = WalnutAdminConstAppResponseCode.REQUEST_TIMEOUT,
      errMsg = `response.${errCode}`,
    } = payload || {}
    super({ errType: RequestTimeoutException.name, errCode, errMsg })
  }
}

export class WalnutAdminExceptionInternalServerError extends InternalServerErrorException {
  constructor(payload?: IWalnutAdminExceptionConstructor) {
    const {
      errCode = WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR,
      errMsg = `response.${errCode}`,
    } = payload || {}
    super({ errType: InternalServerErrorException.name, errCode, errMsg })
  }
}

/** 缓存层错误（50002）—— 500 家族的子码，供错误演练端点点播覆盖。 */
export class WalnutAdminExceptionCacheError extends WalnutAdminExceptionInternalServerError {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR_CACHE })
    this.name = 'WalnutAdminExceptionCacheError'
  }
}

/** 消息队列错误（50003）—— 500 家族的子码，供错误演练端点点播覆盖。 */
export class WalnutAdminExceptionMQError extends WalnutAdminExceptionInternalServerError {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR_MQ })
    this.name = 'WalnutAdminExceptionMQError'
  }
}

/**
 * 请求过于频繁（42900）。
 *
 * Nest 内置没有 429 的具名异常类（throttler 自带 `ThrottlerException`，但 exceptions
 * 包不依赖 @nestjs/throttler）；用 `HttpException` + 自定义响应壳，handler 认 `errCode`
 * 后原样透出，覆盖 `pnpm walnut` 里「错误演练」对 429 家族的枚举。
 */
export class WalnutAdminExceptionTooManyRequests extends HttpException {
  constructor(payload?: IWalnutAdminExceptionConstructor) {
    const {
      errCode = WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS,
      errMsg = `response.${errCode}`,
      meta,
    } = payload || {}
    super(
      { errType: HttpException.name, errCode, errMsg, ...(meta === undefined ? {} : { meta }) },
      HttpStatus.TOO_MANY_REQUESTS,
    )
  }
}

/** 接口限流（42901）—— 与 42900 分开：前者是频率，后者是配额 / 限流策略命中。 */
export class WalnutAdminExceptionTooManyRequestsRateLimited extends WalnutAdminExceptionTooManyRequests {
  constructor(payload?: Pick<IWalnutAdminExceptionConstructor, 'meta'>) {
    super({
      errCode: WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED,
      meta: payload?.meta,
    })
  }
}

export class WalnutAdminExceptionGatewayTimeout extends GatewayTimeoutException {
  constructor(payload?: IWalnutAdminExceptionConstructor) {
    const {
      errCode = WalnutAdminConstAppResponseCode.GATEWAY_TIMEOUT,
      errMsg = `response.${errCode}`,
    } = payload || {}
    super({ errType: GatewayTimeoutException.name, errCode, errMsg })
  }
}

export class WalnutAdminExceptionHttpVersionNotSupported extends HttpVersionNotSupportedException {
  constructor(payload?: IWalnutAdminExceptionConstructor) {
    const {
      errCode = WalnutAdminConstAppResponseCode.HTTP_VERSION_NOT_SUPPORTED,
      errMsg = `response.${errCode}`,
    } = payload || {}
    super({ errType: HttpVersionNotSupportedException.name, errCode, errMsg })
  }
}
