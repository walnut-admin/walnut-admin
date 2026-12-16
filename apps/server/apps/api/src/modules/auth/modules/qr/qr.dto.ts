import type { IWalnutAdminRealm } from '@walnut/contract'
import { LoginIntentState } from '@walnut-server/auth'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldObject,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { Realm } from '@walnut/contract'

/**
 * QR 登录的 wire DTO（Q1）。
 *
 * 形状按计划 §3.1 / §3.2：
 * - ticket 响应：`ticket + expiresAt + matchCode + qrPayload`（payload 固定
 *   `walnut-admin://auth/qr#t=<ticket>`）；
 * - status：只有 `state / version / approved.userNameMasked`；
 * - scan：确认页需要的服务端数据（站点 / 浏览器 / 地区 / 时间 / 短码 / 掩码账号）；
 * - scan / confirm 响应**没有**任何 token 字段。
 */

/** 确认端 decision（显式，不做「缺省即批准」） */
export const QrLoginConfirmDecision = {
  APPROVE: 'approve',
  DENY: 'deny',
} as const

export type IQrLoginConfirmDecision =
  (typeof QrLoginConfirmDecision)[keyof typeof QrLoginConfirmDecision]

const TICKET_VALIDATE = { minLen: 1, maxLen: 512 } as const

export class QrTicketRequestDTO {
  /** 同一 Web 设备已有活跃票时先取消旧票再建新票（Q0 的 replace 语义） */
  @WalnutAdminDecoratorFieldBoolean({
    validateOptions: { optional: true },
    swaggerOptions: { title: 'replace active ticket for this web device' },
  })
  replace?: boolean

  /** 可选目标账号域；缺省为中立票（确认端 realm 须落在 allowedRealms） */
  @WalnutAdminDecoratorFieldEnum(() => Realm, {
    validateOptions: { optional: true },
    swaggerOptions: {
      nullable: true,
      title: 'target account realm (admin / app); omitted = neutral ticket',
    },
  })
  targetRealm?: IWalnutAdminRealm | null
}

export class QrTicketRefRequestDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: TICKET_VALIDATE,
    swaggerOptions: { title: 'qr ticket' },
  })
  ticket: string
}

export class QrScanRequestDTO extends QrTicketRefRequestDTO {}

export class QrConfirmRequestDTO extends QrTicketRefRequestDTO {
  @WalnutAdminDecoratorFieldEnum(() => QrLoginConfirmDecision, {
    validateOptions: {},
    swaggerOptions: { title: 'explicit decision (approve / deny)' },
  })
  decision: IQrLoginConfirmDecision
}

export class QrExchangeRequestDTO extends QrTicketRefRequestDTO {}

export class QrTicketResponseDTO {
  constructor(partial: Partial<QrTicketResponseDTO>) {
    Object.assign(this, partial)
  }

  /** 新建 / replace 时为 ticket 原文；命中同设备活跃票（reused=true）时为 null */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: { nullable: true, title: 'ticket (one-time; null when reused=true)' },
  })
  ticket: string | null

  @WalnutAdminDecoratorFieldNumber({})
  expiresAt: number

  @WalnutAdminDecoratorFieldString({})
  matchCode: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: {
      nullable: true,
      title: 'walnut-admin://auth/qr#t=<ticket>',
      description: 'ticket lives in the fragment only; never put it in query/path/Referrer',
    },
  })
  qrPayload: string | null

  @WalnutAdminDecoratorFieldBoolean({})
  reused: boolean

  @WalnutAdminDecoratorFieldNumber({})
  version: number

  @WalnutAdminDecoratorFieldEnum(() => Realm, {
    validateOptions: { optional: true },
    swaggerOptions: { nullable: true, title: 'target account realm (null = neutral)' },
  })
  targetRealm: IWalnutAdminRealm | null
}

export class QrStatusApprovedDTO {
  constructor(partial: Partial<QrStatusApprovedDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  userNameMasked: string
}

export class QrStatusResponseDTO {
  constructor(partial: Partial<QrStatusResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldEnum(() => LoginIntentState, {
    swaggerOptions: { title: 'login intent state' },
  })
  state: (typeof LoginIntentState)[keyof typeof LoginIntentState]

  @WalnutAdminDecoratorFieldNumber({})
  version: number

  @WalnutAdminDecoratorFieldEnum(() => Realm, {
    validateOptions: { optional: true },
    swaggerOptions: { nullable: true, title: 'target account realm (null = neutral)' },
  })
  targetRealm: IWalnutAdminRealm | null

  /** APPROVED 后出现；只含掩码账号，不含 userId / 原始用户名 / token */
  @WalnutAdminDecoratorFieldObject(QrStatusApprovedDTO, {
    validateOptions: { required: false },
    swaggerOptions: { required: false, nullable: true },
  })
  approved?: QrStatusApprovedDTO | null
}

export class QrScanAccountDTO {
  constructor(partial: Partial<QrScanAccountDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  userNameMasked: string
}

export class QrScanResponseDTO {
  constructor(partial: Partial<QrScanResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldEnum(() => LoginIntentState, {
    swaggerOptions: { title: 'login intent state' },
  })
  state: (typeof LoginIntentState)[keyof typeof LoginIntentState]

  @WalnutAdminDecoratorFieldNumber({})
  version: number

  @WalnutAdminDecoratorFieldString({})
  matchCode: string

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'web origin' } })
  origin: string

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'sanitized browser/system label' } })
  uaLabel: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: { nullable: true, title: 'coarse region (optional)' },
  })
  region: string | null

  @WalnutAdminDecoratorFieldNumber({})
  createdAt: number

  @WalnutAdminDecoratorFieldNumber({})
  expiresAt: number

  @WalnutAdminDecoratorFieldEnum(() => Realm, {
    validateOptions: { optional: true },
    swaggerOptions: { nullable: true, title: 'target account realm (null = neutral)' },
  })
  targetRealm: IWalnutAdminRealm | null

  @WalnutAdminDecoratorFieldObject(QrScanAccountDTO, {})
  account: QrScanAccountDTO
}

export class QrConfirmResponseDTO {
  constructor(partial: Partial<QrConfirmResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldEnum(() => LoginIntentState, {
    swaggerOptions: { title: 'login intent state' },
  })
  state: (typeof LoginIntentState)[keyof typeof LoginIntentState]

  @WalnutAdminDecoratorFieldNumber({})
  version: number
}

export class QrCancelResponseDTO extends QrConfirmResponseDTO {}
