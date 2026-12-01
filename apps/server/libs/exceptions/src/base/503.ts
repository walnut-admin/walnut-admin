import { ServiceUnavailableException } from '@nestjs/common'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'

export class WalnutAdminExceptionServiceUnavailable extends ServiceUnavailableException {
  constructor(payload?: IWalnutAdminExceptionConstructor) {
    const {
      errCode = WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE,
      errMsg = `response.${errCode}`,
    } = payload || {}
    super({ errType: ServiceUnavailableException.name, errCode, errMsg })
  }
}

export class WalnutAdminExceptionServiceUnavailableDependencyDown extends WalnutAdminExceptionServiceUnavailable {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_DEPENDENCY_DOWN,
    })
  }
}

/** 维护中（50303）—— 503 家族子码，供错误演练端点点播覆盖。 */
export class WalnutAdminExceptionServiceUnavailableMaintenance extends WalnutAdminExceptionServiceUnavailable {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_MAINTENANCE,
    })
  }
}
