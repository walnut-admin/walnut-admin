import { LoginIntentState } from '@walnut-server/auth'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldObject,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { WalnutAdminDesktopIntentDecision } from '@walnut/contract'

/**
 * 本机桌面端一键登录（device intent）的 wire DTO。
 *
 * create 返回一次 `intentId + challenge + verifier + expiresAt + matchCode + pollAfterMs`
 * （reused=true 时 intentId / verifier 为 null）；summary 是服务端签名摘要（只给主进程）；
 * detail / attach / approve / deny 响应没有任何 token；claim 是 `PENDING` 轮询或
 * `CLAIMED`（AT + sessionKey，RT 走 HttpOnly cookie）。`intentId` / `challenge` 是公开值，
 * `verifier` 是 Web 秘密且只在 create 出现。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

const INTENT_ID_VALIDATE = { minLen: 1, maxLen: 128 } as const
const CHALLENGE_VALIDATE = { minLen: 1, maxLen: 128 } as const
const VERIFIER_VALIDATE = { minLen: 1, maxLen: 512 } as const
const KEY_ID_VALIDATE = { minLen: 1, maxLen: 128 } as const
const SIGNATURE_VALIDATE = { minLen: 1, maxLen: 128 } as const

/** claim 的签发端类型（票内 `web.clientType` 只可能是这两个浏览器 / 桌面壳端） */
export const DeviceClaimIssuedClientType = {
  ADMIN_WEB: 'admin-web',
  ADMIN_DESKTOP: 'admin-desktop',
} as const

/** claim 响应状态（`PENDING` / `ATTACHED` 是轮询中间态；`CLAIMED` 才是签发成功） */
export const DeviceClaimState = {
  PENDING: 'PENDING',
  ATTACHED: 'ATTACHED',
  CLAIMED: 'CLAIMED',
} as const

export type IDeviceClaimState = (typeof DeviceClaimState)[keyof typeof DeviceClaimState]

// ── 请求 DTO ──────────────────────────────────────────────────────────────────

export class DeviceIntentCreateRequestDTO {
  /** 同一 Web 设备已有活跃票时先取消旧票再建新票（Q0 的 replace 语义） */
  @WalnutAdminDecoratorFieldBoolean({
    validateOptions: { optional: true },
    swaggerOptions: { title: 'replace active ticket for this web device' },
  })
  replace?: boolean
}

export class DeviceIntentStatusRequestDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: INTENT_ID_VALIDATE,
    swaggerOptions: { title: 'device intent id' },
  })
  intentId: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: VERIFIER_VALIDATE,
    swaggerOptions: { title: 'web-held verifier (server stores only sha256)' },
  })
  verifier: string
}

export class DeviceIntentSummaryRequestDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: INTENT_ID_VALIDATE,
    swaggerOptions: { title: 'device intent id' },
  })
  intentId: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: CHALLENGE_VALIDATE,
    swaggerOptions: { title: 'challenge delivered by loopback / deep link' },
  })
  challenge: string
}

export class DeviceIntentDetailRequestDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: INTENT_ID_VALIDATE,
    swaggerOptions: { title: 'device intent id' },
  })
  intentId: string
}

export class DeviceIntentAttachRequestDTO extends DeviceIntentDetailRequestDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: CHALLENGE_VALIDATE,
    swaggerOptions: { title: 'challenge delivered by loopback / deep link' },
  })
  challenge: string
}

export class DeviceIntentDecisionRequestDTO extends DeviceIntentAttachRequestDTO {
  @WalnutAdminDecoratorFieldEnum(() => WalnutAdminDesktopIntentDecision, {
    validateOptions: {},
    swaggerOptions: { title: 'explicit decision (approve / deny)' },
  })
  decision: (typeof WalnutAdminDesktopIntentDecision)[keyof typeof WalnutAdminDesktopIntentDecision]

  @WalnutAdminDecoratorFieldString({
    validateOptions: KEY_ID_VALIDATE,
    swaggerOptions: { title: 'device key id (base64url sha256 prefix, active key of AT.deviceId)' },
  })
  keyId: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: SIGNATURE_VALIDATE,
    swaggerOptions: { title: 'base64url Ed25519 signature over the approve text' },
  })
  signature: string

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { min: 1 },
    swaggerOptions: { title: 'signature issuedAt (epoch ms, ±60s)' },
  })
  issuedAt: number
}

export class DeviceIntentClaimRequestDTO extends DeviceIntentStatusRequestDTO {}

// ── 响应 DTO ─────────────────────────────────────────────────────────────────

export class DeviceIntentResponseDTO {
  constructor(partial: Partial<DeviceIntentResponseDTO>) {
    Object.assign(this, partial)
  }

  /** 新建 / replace 时为 intentId；命中同设备活跃票（reused=true）时为 null */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: { nullable: true, title: 'intent id (null when reused=true)' },
  })
  intentId: string | null

  /** 唤醒通道（loopback / 深链）携带的公开随机值；参与设备签名 */
  @WalnutAdminDecoratorFieldString({})
  challenge: string

  /** 只在新建 / replace 时返回一次；服务端只存 sha256(verifier) */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: {
      nullable: true,
      title: 'web-held verifier (one-time; null when reused=true)',
    },
  })
  verifier: string | null

  @WalnutAdminDecoratorFieldNumber({})
  expiresAt: number

  @WalnutAdminDecoratorFieldString({})
  matchCode: string

  @WalnutAdminDecoratorFieldNumber({})
  pollAfterMs: number

  @WalnutAdminDecoratorFieldBoolean({})
  reused: boolean

  @WalnutAdminDecoratorFieldNumber({})
  version: number
}

export class DeviceIntentStatusResponseDTO {
  constructor(partial: Partial<DeviceIntentStatusResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldEnum(() => LoginIntentState, {
    swaggerOptions: { title: 'login intent state' },
  })
  state: (typeof LoginIntentState)[keyof typeof LoginIntentState]

  @WalnutAdminDecoratorFieldNumber({})
  version: number

  @WalnutAdminDecoratorFieldNumber({})
  expiresAt: number

  /** APPROVED 后出现（approve.at，epoch ms） */
  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { optional: true },
    swaggerOptions: { nullable: true, title: 'approved at (epoch ms)' },
  })
  approvedAt?: number | null
}

export class DeviceIntentSummaryConfirmerDTO {
  constructor(partial: Partial<DeviceIntentSummaryConfirmerDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  userNameMasked: string
}

export class DeviceIntentSummaryResponseDTO {
  constructor(partial: Partial<DeviceIntentSummaryResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldNumber({})
  v: number

  @WalnutAdminDecoratorFieldString({})
  intentId: string

  @WalnutAdminDecoratorFieldString({})
  challenge: string

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'web origin' } })
  origin: string

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'sanitized browser/system label' } })
  uaLabel: string

  @WalnutAdminDecoratorFieldString({})
  region: string

  @WalnutAdminDecoratorFieldString({})
  matchCode: string

  @WalnutAdminDecoratorFieldNumber({})
  createdAt: number

  @WalnutAdminDecoratorFieldNumber({})
  expiresAt: number

  /** 只在票已 ATTACHED 时出现；只含掩码，不含 userId / 原文 */
  @WalnutAdminDecoratorFieldObject(DeviceIntentSummaryConfirmerDTO, {
    validateOptions: { required: false },
    swaggerOptions: { required: false, nullable: true },
  })
  confirmer?: DeviceIntentSummaryConfirmerDTO

  /** base64url(Ed25519(DESKTOP_SUMMARY_SIGN_CONTEXT + '\n' + canonicalJson(payload))) */
  @WalnutAdminDecoratorFieldString({})
  sig: string
}

export class DeviceIntentDetailWebDTO {
  constructor(partial: Partial<DeviceIntentDetailWebDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'web origin' } })
  origin: string

  @WalnutAdminDecoratorFieldString({})
  uaLabel: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: { nullable: true },
  })
  region: string | null
}

export class DeviceIntentDetailAccountDTO {
  constructor(partial: Partial<DeviceIntentDetailAccountDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  userNameMasked: string
}

export class DeviceIntentDetailResponseDTO {
  constructor(partial: Partial<DeviceIntentDetailResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  intentId: string

  @WalnutAdminDecoratorFieldEnum(() => LoginIntentState, {
    swaggerOptions: { title: 'login intent state' },
  })
  state: (typeof LoginIntentState)[keyof typeof LoginIntentState]

  @WalnutAdminDecoratorFieldNumber({})
  version: number

  @WalnutAdminDecoratorFieldNumber({})
  expiresAt: number

  @WalnutAdminDecoratorFieldString({})
  matchCode: string

  @WalnutAdminDecoratorFieldObject(DeviceIntentDetailWebDTO, {})
  web: DeviceIntentDetailWebDTO

  @WalnutAdminDecoratorFieldObject(DeviceIntentDetailAccountDTO, {})
  account: DeviceIntentDetailAccountDTO
}

export class DeviceIntentAttachResponseDTO {
  constructor(partial: Partial<DeviceIntentAttachResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldEnum(() => LoginIntentState, {
    swaggerOptions: { title: 'login intent state' },
  })
  state: (typeof LoginIntentState)[keyof typeof LoginIntentState]

  @WalnutAdminDecoratorFieldNumber({})
  version: number

  @WalnutAdminDecoratorFieldNumber({})
  expiresAt: number
}

export class DeviceIntentDecisionResponseDTO {
  constructor(partial: Partial<DeviceIntentDecisionResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldEnum(() => LoginIntentState, {
    swaggerOptions: { title: 'login intent state' },
  })
  state: (typeof LoginIntentState)[keyof typeof LoginIntentState]

  @WalnutAdminDecoratorFieldNumber({})
  version: number
}

export class DeviceIntentClaimResponseDTO {
  constructor(partial: Partial<DeviceIntentClaimResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldEnum(() => DeviceClaimState, {
    swaggerOptions: { title: 'claim state: PENDING / ATTACHED (poll) or CLAIMED (session issued)' },
  })
  state: IDeviceClaimState

  /** 仅轮询中间态出现：建议的下一次轮询间隔 */
  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { optional: true },
    swaggerOptions: { required: false },
  })
  pollAfterMs?: number

  /** 仅轮询中间态出现：票的硬过期时间 */
  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { optional: true },
    swaggerOptions: { required: false },
  })
  expiresAt?: number

  /** 仅 CLAIMED 出现；AT 只在内存，RT 只走 HttpOnly cookie */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: { required: false },
  })
  accessToken?: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: { required: false },
  })
  sessionKey?: string

  @WalnutAdminDecoratorFieldEnum(() => DeviceClaimIssuedClientType, {
    validateOptions: { optional: true },
    swaggerOptions: { required: false, title: 'issued client type (ticket web.clientType)' },
  })
  clientType?: string
}
