import type {
  IWalnutAdminClientType,
  IWalnutAdminConstAppResponseCode,
  IWalnutAdminRealm,
} from '@walnut/contract'
import { createHash } from 'node:crypto'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'

/**
 * Login intent（扫码 / 本机一键登录）共享原语，计划 §2。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 * 本模块只交付纯状态机：类型、值形状、时间窗口、键族与失败语义；HTTP / 限流 / 审计 / 签发不在内。
 * 键只含 `sha256(handle)`，值不含 ticket / verifier 原文；未知票据 40050 / 40060，
 * 只有匹配 Web DEVICE_ID 或 verifier 才看得到 40051 / 40052 / 40061 的细分。
 */

/** 两类票共用同一状态机，`kind` 只决定载体、确认端绑定方式与错误码族 */
export const LoginIntentKind = {
  QR: 'qr',
  DEVICE: 'device',
} as const

export type ILoginIntentKind = (typeof LoginIntentKind)[keyof typeof LoginIntentKind]

/**
 * 状态集合（计划 §2.2 机械表）：PENDING→ATTACHED|CANCELLED|EXPIRED；
 * ATTACHED→APPROVED|DENIED|CANCELLED|EXPIRED；APPROVED→CONSUMING|CANCELLED|EXPIRED；
 * CONSUMING→CONSUMED|APPROVED（仅同 owner 且租约内）；CONSUMING 租约过期→CONSUMED（fail-closed）；
 * CONSUMED / DENIED / CANCELLED / EXPIRED 为终态。
 */
export const LoginIntentState = {
  PENDING: 'PENDING',
  ATTACHED: 'ATTACHED',
  APPROVED: 'APPROVED',
  CONSUMING: 'CONSUMING',
  CONSUMED: 'CONSUMED',
  DENIED: 'DENIED',
  CANCELLED: 'CANCELLED',
  EXPIRED: 'EXPIRED',
} as const

export type ILoginIntentState = (typeof LoginIntentState)[keyof typeof LoginIntentState]

const LOGIN_INTENT_STATE_VALUES: ReadonlySet<string> = new Set(Object.values(LoginIntentState))

/** 运行期状态值守卫（Lua / JSON 边界用） */
export function isLoginIntentState(value: unknown): value is ILoginIntentState {
  return typeof value === 'string' && LOGIN_INTENT_STATE_VALUES.has(value)
}

const TERMINAL_STATES: ReadonlySet<ILoginIntentState> = new Set([
  LoginIntentState.CONSUMED,
  LoginIntentState.DENIED,
  LoginIntentState.CANCELLED,
  LoginIntentState.EXPIRED,
])

/** 终态不可再迁移（cancel 的幂等读取除外） */
export function isTerminalLoginIntentState(state: ILoginIntentState): boolean {
  return TERMINAL_STATES.has(state)
}

// ── 时间窗口（常量；端点批若需可注入，但仍以本文件为真源）────────────────────

/** 创建后可扫码 / attach 的窗口：创建 + 120s（§2.3） */
export const LOGIN_INTENT_ATTACH_WINDOW_MS = 120_000
/** 批准后可兑换的窗口：批准 + 60s */
export const LOGIN_INTENT_CLAIM_WINDOW_MS = 60_000
/** 键硬上限的基线：`max(createdAt + 180s, claimDeadline + 10s)` */
export const LOGIN_INTENT_HARD_WINDOW_MS = 180_000
/** claimDeadline 到期后仍保留 10s，用于返回「已过期」而不是「未知票据」 */
export const LOGIN_INTENT_CLAIM_SLACK_MS = 10_000
/** CONSUMING 租约：只覆盖一次 token 签发的网络 + DB 时间 */
export const LOGIN_INTENT_CONSUMING_LEASE_MS = 10_000
/** CONSUMED 终态 tombstone：拒绝重放 / 支持审计关联 */
export const LOGIN_INTENT_CONSUMED_TOMBSTONE_MS = 600_000
/** DENIED / CANCELLED / EXPIRED tombstone：让发起端看到明确终态 */
export const LOGIN_INTENT_TERMINAL_TOMBSTONE_MS = 120_000
/** 单 Web 设备活跃票索引 TTL（§2.4） */
export const LOGIN_INTENT_WEB_INDEX_TTL_MS = 300_000
/** 单票尝试上限：不同确认端绑定 / verifier 猜测（§2.8） */
export const LOGIN_INTENT_MAX_ATTEMPTS = 3

// ── 票值形状（§2.5；键值不落 ticket / verifier / token 原文）────────────────────

/** 发起端（Web）绑定：创建时由服务端写入，兑换时以票内值裁决 */
export interface ILoginIntentWebBinding {
  /** Web DEVICE_ID cookie 的值（非机密，只用于设备维度绑定） */
  deviceId: string
  /** 服务端解析后的端类型；兑换签发以它为准 */
  clientType: IWalnutAdminClientType
  origin: string
  /** 服务端清洗后的 UA 标签（不回显原始 UA） */
  uaLabel: string
  /** 粗粒度地区；无则为 null */
  region: string | null
  /** sha256(IP) 十六进制（不落精确 IP） */
  ipHash: string
}

/** 确认端首次 scan / attach 时写入的绑定（confirm / approve 必须逐字段一致） */
export interface ILoginIntentAttach {
  userId: string
  realm: IWalnutAdminRealm
  deviceId: string
  clientType: IWalnutAdminClientType
  /** 会话 id；refresh 轮换后即不匹配（fail-closed，要求重新扫码） */
  sid: string
  at: number
}

/** 批准时写入；`realm` 由服务端从 AT / 会话推导（消费前须与 attach / 票快照一致） */
export interface ILoginIntentApprove {
  userId: string
  realm: IWalnutAdminRealm
  /** 审计标签（confirm / gesture / totp / signature …），不是凭据 */
  method: string
  at: number
}

/**
 * Redis `AUTH:INTENT:{idHash}:STATE` 的 JSON 值。
 *
 * 注意 `consumingUntil`：计划 §2.5 的示例只列了 `consumingOwner`，但 §2.6 要求
 * 「`now > leaseUntil` 时收敛 CONSUMED」—— 没有租约截止时间就无法判定。这里补一个
 * 服务端字段（不进审计、不返回给确认端），是本实现对计划值形状的唯一扩展。
 */
export interface ILoginIntentRecord {
  v: 1
  kind: ILoginIntentKind
  state: ILoginIntentState
  createdAt: number
  attachDeadline: number
  claimDeadline: number | null
  expiresAt: number
  /** 固定 6 位数字，服务端生成，仅用于人眼比对（不是密码学因子） */
  matchCode: string
  /** device 流：唤醒通道携带的公开随机值（参与签名）；qr 流为 null */
  challenge: string | null
  /**
   * 票目标账号域（QR 双域）：显式值须与确认端 realm 严格相等；`null` = 中立票
   * （由 allowedRealms 限定可确认的域）。legacy v1 记录缺字段时按 `'admin'` 解释。
   */
  targetRealm: IWalnutAdminRealm | null
  /**
   * 创建时快照的可确认账号域集合（载体上限 ∩ QR 通道策略）；后续策略收窄只能更严，
   * 不能扩大票的可确认域。legacy v1 记录缺字段时按 `['admin']` 解释。
   */
  allowedRealms: readonly IWalnutAdminRealm[]
  /** CONSUMING 时写入请求 owner（租约），成功后 / 回滚后清空 */
  consumingOwner: string | null
  /** CONSUMING 租约截止时间；与 consumingOwner 同生命周期 */
  consumingUntil: number | null
  web: ILoginIntentWebBinding
  attach: ILoginIntentAttach | null
  approve: ILoginIntentApprove | null
  /** 每次成功迁移 +1；客户端只接受更大版本 */
  version: number
}

/** 对外投影：隐藏租约内部字段（owner 是服务端签发的在途句柄） */
export type ILoginIntentView = Omit<ILoginIntentRecord, 'consumingOwner' | 'consumingUntil'>

// ── 入参 ───────────────────────────────────────────────────────────────────────

export interface ILoginIntentWebContext {
  deviceId: string
  clientType: IWalnutAdminClientType
  origin: string
  uaLabel: string
  region?: string | null
  ipHash: string
}

/**
 * 票据句柄：QR 用 ticket；device 用 intentId（公开）+ verifier（Web 内存秘密，
 * 仅 status / cancel / consume 需要；attach / approve 由确认端调用，不带 verifier）。
 */
export type ILoginIntentHandle =
  | { kind: typeof LoginIntentKind.QR; ticket: string }
  | { kind: typeof LoginIntentKind.DEVICE; intentId: string; verifier?: string }

export interface ILoginIntentCreateInput {
  kind: ILoginIntentKind
  web: ILoginIntentWebContext
  /** QR 可选目标账号域（缺省 = 中立票）；device 流固定 admin */
  targetRealm?: IWalnutAdminRealm | null
  /**
   * true：先取消同设备活跃旧票再建新票（用于页面刷新 / 换票）。
   * false（默认）：同设备窗口内已有**同 kind**活跃票时幂等返回现有票 —— 但服务端不保存原文，
   * 所以 `reused=true` 时不回 ticket / intentId / verifier；调用方应沿用内存中的凭据，
   * 丢失时用 `replace=true` 重建。切换 kind 视为换票：旧活跃票会被自动取消。
   */
  replace?: boolean
}

/** 发起端（Web）读 / 取消 / 兑换：必须同时持有句柄与匹配的 Web DEVICE_ID */
export interface ILoginIntentWebScopedInput {
  handle: ILoginIntentHandle
  webDeviceId: string
}

export interface ILoginIntentConsumeInput extends ILoginIntentWebScopedInput {
  /** 仅测试 / 运维用；默认 LOGIN_INTENT_CONSUMING_LEASE_MS */
  leaseMs?: number
}

export interface ILoginIntentConfirmer {
  userId: string
  realm: IWalnutAdminRealm
  deviceId: string
  clientType: IWalnutAdminClientType
  sid: string
}

export interface ILoginIntentAttachInput {
  handle: ILoginIntentHandle
  confirmer: ILoginIntentConfirmer
}

export interface ILoginIntentApproveInput extends ILoginIntentAttachInput {
  /** 审计标签；默认 'confirm'。step-up / 签名在端点层完成，此处只记录结果 */
  method?: string
}

export interface ILoginIntentDenyInput extends ILoginIntentAttachInput {}

/** 在途签发句柄：consume 成功时服务端生成，complete / abort 原样带回 */
export interface ILoginIntentLeaseInput {
  handle: ILoginIntentHandle
  owner: string
}

// ── 出参 ───────────────────────────────────────────────────────────────────────

export const LoginIntentFailureReason = {
  /** 未知 / 格式错 / 不匹配（40050 / 40060）；不区分具体原因 */
  INVALID: 'INVALID',
  /** 明确过期（40051 / 40061） */
  EXPIRED: 'EXPIRED',
  /** 状态不允许（40052 / 40062） */
  STATE_CONFLICT: 'STATE_CONFLICT',
  /** 已被其它确认端绑定（40053 / 40063） */
  ALREADY_ATTACHED: 'ALREADY_ATTACHED',
  /** 确认端用户 / 设备 / 会话与绑定不一致（40054 / 40063） */
  ATTACH_MISMATCH: 'ATTACH_MISMATCH',
  /** 兑换设备不是创建票的 Web（40056；device 流收敛为 40060） */
  DEVICE_MISMATCH: 'DEVICE_MISMATCH',
  /** 预留：独立 exchange code 无效 / 已用（40055；当前流程不产生） */
  EXCHANGE_INVALID: 'EXCHANGE_INVALID',
  /** 活跃票或尝试次数超限（40057；device 流收敛为 40063） */
  LIMIT: 'LIMIT',
  /** attach / approve 的 realm 不一致、不在票 allowedRealms 或不匹配 targetRealm */
  REALM_MISMATCH: 'REALM_MISMATCH',
  /** CONSUMING 租约已丢（过期 / owner 不符）；票已按 CONSUMED 收敛 */
  LEASE_LOST: 'LEASE_LOST',
} as const

export type ILoginIntentFailureReason =
  (typeof LoginIntentFailureReason)[keyof typeof LoginIntentFailureReason]

export interface ILoginIntentFailure {
  reason: ILoginIntentFailureReason
  /** 仅在持有匹配凭据时出现；审计 / 客户端提示用，不用于枚举 */
  state?: ILoginIntentState
  /** `idHash` 前 12 个十六进制字符（不是票据本身） */
  intentRef?: string
}

export type LoginIntentResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: ILoginIntentFailure }

export interface ILoginIntentViewSuccess {
  view: ILoginIntentView
  intentRef: string
}

export interface ILoginIntentCreateSuccess extends ILoginIntentViewSuccess {
  /** true = 命中同设备活跃票（无原文可回，secrets 字段为 null） */
  reused: boolean
  /** QR 流：仅新建 / 替换时返回一次原文 */
  ticket: string | null
  /** device 流：仅新建 / 替换时返回一次公开标识 */
  intentId: string | null
  /** device 流：仅新建 / 替换时返回一次 Web 秘密（服务端只存 hash） */
  verifier: string | null
}

export interface ILoginIntentConsumeSuccess extends ILoginIntentViewSuccess {
  /** 服务端生成的租约句柄；只交给本次签发流程，完成 / 回滚后作废 */
  owner: string
  /** 租约截止时间（服务端时间） */
  leaseUntil: number
}

// ── 失败码映射（端点层直接消费，避免各自手抄）────────────────────────────────

const QR_FAILURE_RESPONSE_CODES: Record<
  ILoginIntentFailureReason,
  IWalnutAdminConstAppResponseCode
> = {
  [LoginIntentFailureReason.INVALID]: WalnutAdminConstAppResponseCode.QR_TICKET_INVALID,
  [LoginIntentFailureReason.EXPIRED]: WalnutAdminConstAppResponseCode.QR_TICKET_EXPIRED,
  [LoginIntentFailureReason.STATE_CONFLICT]:
    WalnutAdminConstAppResponseCode.QR_TICKET_STATE_CONFLICT,
  [LoginIntentFailureReason.ALREADY_ATTACHED]:
    WalnutAdminConstAppResponseCode.QR_TICKET_ALREADY_SCANNED,
  [LoginIntentFailureReason.ATTACH_MISMATCH]:
    WalnutAdminConstAppResponseCode.QR_TICKET_SCANNER_MISMATCH,
  [LoginIntentFailureReason.DEVICE_MISMATCH]:
    WalnutAdminConstAppResponseCode.QR_EXCHANGE_DEVICE_MISMATCH,
  [LoginIntentFailureReason.EXCHANGE_INVALID]: WalnutAdminConstAppResponseCode.QR_EXCHANGE_INVALID,
  [LoginIntentFailureReason.LIMIT]: WalnutAdminConstAppResponseCode.QR_TICKET_LIMIT,
  // 消费前发现 attach / approve.realm !== admin：按「确认端不匹配」处理（§8.2）
  [LoginIntentFailureReason.REALM_MISMATCH]:
    WalnutAdminConstAppResponseCode.QR_TICKET_SCANNER_MISMATCH,
  [LoginIntentFailureReason.LEASE_LOST]: WalnutAdminConstAppResponseCode.QR_TICKET_STATE_CONFLICT,
}

const DEVICE_FAILURE_RESPONSE_CODES: Record<
  ILoginIntentFailureReason,
  IWalnutAdminConstAppResponseCode
> = {
  [LoginIntentFailureReason.INVALID]: WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
  [LoginIntentFailureReason.EXPIRED]: WalnutAdminConstAppResponseCode.DEVICE_INTENT_EXPIRED,
  [LoginIntentFailureReason.STATE_CONFLICT]:
    WalnutAdminConstAppResponseCode.DEVICE_INTENT_STATE_CONFLICT,
  [LoginIntentFailureReason.ALREADY_ATTACHED]:
    WalnutAdminConstAppResponseCode.DEVICE_INTENT_ALREADY_ATTACHED,
  [LoginIntentFailureReason.ATTACH_MISMATCH]:
    WalnutAdminConstAppResponseCode.DEVICE_INTENT_ALREADY_ATTACHED,
  // device 流统一 40060：不区分「票不存在」与「设备 / verifier 不匹配」
  [LoginIntentFailureReason.DEVICE_MISMATCH]: WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
  [LoginIntentFailureReason.EXCHANGE_INVALID]:
    WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
  [LoginIntentFailureReason.LIMIT]: WalnutAdminConstAppResponseCode.DEVICE_INTENT_ALREADY_ATTACHED,
  // 消费前发现 attach / approve.realm !== admin：按状态冲突处理（§8.2）
  [LoginIntentFailureReason.REALM_MISMATCH]:
    WalnutAdminConstAppResponseCode.DEVICE_INTENT_STATE_CONFLICT,
  [LoginIntentFailureReason.LEASE_LOST]:
    WalnutAdminConstAppResponseCode.DEVICE_INTENT_STATE_CONFLICT,
}

/**
 * 失败原因 → contract 错误码。端点层只需要按 kind 选异常类，不重复手抄 40050–40066。
 * 未列出的设备密钥专属码（40064–40066）不由本状态机产生。
 */
export function resolveLoginIntentFailureCode(
  kind: ILoginIntentKind,
  reason: ILoginIntentFailureReason,
): IWalnutAdminConstAppResponseCode {
  return kind === LoginIntentKind.QR
    ? QR_FAILURE_RESPONSE_CODES[reason]
    : DEVICE_FAILURE_RESPONSE_CODES[reason]
}

// ── 摘要工具（键族与测试共用；原文不落键 / 不落值）─────────────────────────────

/** `idHash = sha256(handle)`；handle 为 QR ticket 或 device intentId */
export function hashLoginIntentHandle(handle: string): string {
  return createHash('sha256').update(handle, 'utf8').digest('hex')
}

/** 审计引用：`idHash` 前 12 个十六进制字符（不是票据本身） */
export function getLoginIntentRef(idHash: string): string {
  return idHash.slice(0, 12)
}
