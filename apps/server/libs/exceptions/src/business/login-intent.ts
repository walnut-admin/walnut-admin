import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { WalnutAdminExceptionBadRequest } from '../base.exception'

/**
 * 扫码登录 / 本机桌面端一键登录（login intent）的 400 家族异常。
 *
 * QR 与 device 两类票共用状态机与 40050–40066（40058 / 40059 预留：step-up 复用 40119）。
 * 全部继承 `WalnutAdminExceptionBadRequest`，不带 `meta`：未知票据收敛到 40050 / 40060，
 * 只有持有匹配 `DEVICE_ID`（QR）或 verifier（device）的发起端才看得到过期 / 冲突细分。
 */

/** 40050：QR 票据不存在 / 格式错 / 未知（不区分原因） */
export class WalnutAdminExceptionQrTicketInvalid extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.QR_TICKET_INVALID })
  }
}

/** 40051：QR 票据明确过期（仅绑定设备可见） */
export class WalnutAdminExceptionQrTicketExpired extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.QR_TICKET_EXPIRED })
  }
}

/** 40052：QR 票据状态不允许（已消费 / 已拒绝 / 已取消） */
export class WalnutAdminExceptionQrTicketStateConflict extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.QR_TICKET_STATE_CONFLICT })
  }
}

/** 40053：QR 票据已被其它确认端绑定 */
export class WalnutAdminExceptionQrTicketAlreadyScanned extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.QR_TICKET_ALREADY_SCANNED })
  }
}

/** 40054：QR 确认端用户 / 设备 / 会话与绑定不一致 */
export class WalnutAdminExceptionQrTicketScannerMismatch extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.QR_TICKET_SCANNER_MISMATCH })
  }
}

/** 40055：QR 兑换凭据无效 / 已用（独立 exchange code 场景） */
export class WalnutAdminExceptionQrExchangeInvalid extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.QR_EXCHANGE_INVALID })
  }
}

/** 40056：QR 兑换设备不是创建票据的 Web */
export class WalnutAdminExceptionQrExchangeDeviceMismatch extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.QR_EXCHANGE_DEVICE_MISMATCH })
  }
}

/** 40057：QR 活跃票据或尝试次数超限 */
export class WalnutAdminExceptionQrTicketLimit extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.QR_TICKET_LIMIT })
  }
}

/** 40060：device intent 不存在 / verifier 不匹配（统一，不区分原因） */
export class WalnutAdminExceptionDeviceIntentInvalid extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID })
  }
}

/** 40061：device intent 明确过期（仅持有 verifier 的发起端可见） */
export class WalnutAdminExceptionDeviceIntentExpired extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.DEVICE_INTENT_EXPIRED })
  }
}

/** 40062：device intent 状态不允许 / 已被领取 */
export class WalnutAdminExceptionDeviceIntentStateConflict extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.DEVICE_INTENT_STATE_CONFLICT })
  }
}

/** 40063：device intent 已被其它桌面端绑定 */
export class WalnutAdminExceptionDeviceIntentAlreadyAttached extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.DEVICE_INTENT_ALREADY_ATTACHED })
  }
}

/** 40064：设备签名缺失 / 不匹配 / `issuedAt` 越窗 */
export class WalnutAdminExceptionDeviceSignatureInvalid extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.DEVICE_SIGNATURE_INVALID })
  }
}

/** 40065：设备公钥未注册 / 已吊销 / 算法不支持 */
export class WalnutAdminExceptionDeviceKeyInvalid extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID })
  }
}

/** 40066：同一设备已有 active key（走轮换） */
export class WalnutAdminExceptionDeviceKeyConflict extends WalnutAdminExceptionBadRequest {
  constructor() {
    super({ errCode: WalnutAdminConstAppResponseCode.DEVICE_KEY_CONFLICT })
  }
}
