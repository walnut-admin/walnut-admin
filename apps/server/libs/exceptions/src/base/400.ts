import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { WalnutAdminExceptionBadRequest } from '../base.exception'

export class WalnutAdminExceptionDataExists extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_EXISTS,
    })
  }
}

export class WalnutAdminExceptionInvalidID extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.BAD_REQUEST_INVALID_ID,
    })
  }
}

export class WalnutAdminExceptionRequestDataError extends WalnutAdminExceptionBadRequest {
  constructor(msg?: string) {
    super({
      errCode: WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
      _devMsg: msg,
    })
  }
}

/**
 * 数据已过期（40003）：乐观锁版本不一致 / 并发写冲突。
 * 与 40000 区分 —— 客户端应提示「配置已被他人修改，刷新后重试」。
 */
export class WalnutAdminExceptionDataStale extends WalnutAdminExceptionBadRequest {
  constructor(msg?: string) {
    super({
      errCode: WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_STALE,
      _devMsg: msg,
    })
  }
}
