import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { WalnutAdminExceptionNotFound } from '../base.exception'

export class WalnutAdminExceptionDataNotFound extends WalnutAdminExceptionNotFound {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND,
    })
  }
}

// 40402 的 ErrorMap 映射在 C4 补齐：错误演练端点（`GET /app/error/:code`）会抛它，
// 不再是没有执行点的死异常。
export class WalnutAdminExceptionRouteNotFound extends WalnutAdminExceptionNotFound {
  constructor() {
    super({
      errCode: WalnutAdminConstAppResponseCode.NOT_FOUND_ROUTE_NOT_FOUND,
    })
  }
}
