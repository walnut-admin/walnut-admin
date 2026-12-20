/**
 * Sign v3（每会话 P-256 / ES256）请求签名协议契约（wire 冻结项）。
 *
 * 范围：跨端常量与纯映射（版本 / 信封 / kid / 时间窗 / TTL / 模式 / `meta.reason` 词表；含 pre-auth `pk1-`/`v3-pre`）。
 * canonical 拼装、信封解析、PoP 原文在 `@walnut/sign-sdk/protocol`（本模块只提供真源常量）。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

import type { ValueOf } from 'easy-fns-ts'

/**
 * `X-Sign-Version` 的 v3 值（十进制字符串 `"3"`）；缺省仍 = v1（已 sunset），`"2"` = v2。
 * 版本按头显式分派，不做“v3 失败再试 v2”的嗅探。
 */
export const SIGN_V3_VERSION = '3'

/** v3 唯一允许的签名算法（不随请求携带 alg，由服务端会话记录决定）。 */
export const SIGN_V3_ALG = 'ES256'

/** `X-Sign: v3.<kid>.<signature>` 信封前缀。 */
export const SIGN_V3_ENVELOPE_PREFIX = 'v3.'

/** v3 canonical 首行版本标记。 */
export const SIGN_V3_CANONICAL_PREFIX = 'v3'

/**
 * v3 canonical 的 11 个长度前缀字段（**顺序不可改**；改序 = 协议不兼容）。
 * 首行是 `v3`，随后每字段一行 `<utf8字节长度>:<原文>`，末尾 LF。
 * LINK: p256-session-key-adr.md §4.2
 */
export const SIGN_V3_CANONICAL_FIELDS = [
  'method',
  'path',
  'query',
  'contentType',
  'bodySha256Hex',
  'timestamp',
  'nonce',
  'kid',
  'sid',
  'ticketId',
  'ua',
] as const

export type IWalnutAdminSignV3CanonicalField = ValueOf<typeof SIGN_V3_CANONICAL_FIELDS>

/** `kid` = `sk1-` + base64url(SHA-256(SPKI DER)[0..12])（12B → 16 字符，总长 20）。 */
export const SIGN_V3_KID_PREFIX = 'sk1-'
export const SIGN_V3_KID_BYTES = 12
/** 64B 的 ECDSA P-256 `r||s`（IEEE P1363）base64url 无 padding = 86 字符。 */
export const SIGN_V3_SIGNATURE_BYTES = 64

/** `kid` 严格形态（`^sk1-[\w-]{16}$`）。 */
export const SIGN_V3_KID_PATTERN = /^sk1-[\w-]{16}$/
/** 签名严格形态（base64url 64B `r||s`，86 字符，无 padding / 空白）。 */
export const SIGN_V3_SIGNATURE_PATTERN = /^[\w-]{86}$/
/** `X-Sign` v3 信封严格形态：`v3.<kid>.<signature>`（捕获组 1 = kid、2 = signature）。 */
export const SIGN_V3_ENVELOPE_PATTERN = /^v3\.(sk1-[\w-]{16})\.([\w-]{86})$/
/** `X-Nonce`：16B CSPRNG → 32 位小写 hex。 */
export const SIGN_V3_NONCE_PATTERN = /^[0-9a-f]{32}$/
/** v3 canonical 的 `sid`：AT 的 `sid` 原值，32 位小写 hex。 */
export const SIGN_V3_SID_PATTERN = /^[0-9a-f]{32}$/
/** `bodySha256Hex` / `spkiSha256Hex`：SHA-256 小写 hex（64 位）。 */
export const SIGN_V3_SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/
export const SIGN_V3_BODY_SHA256_PATTERN = SIGN_V3_SHA256_HEX_PATTERN

/**
 * `_REGEX` 别名（与 server / 文档命名对齐；值与 `_PATTERN` 是同一个 RegExp 对象）。
 * 新代码优先用 `_PATTERN`（仓内既有 `SIGN_V2_KID_PATTERN` / `UUID_PATTERN` 约定）。
 */
export const SIGN_V3_KID_REGEX = SIGN_V3_KID_PATTERN
export const SIGN_V3_SIGNATURE_REGEX = SIGN_V3_SIGNATURE_PATTERN
export const SIGN_V3_ENVELOPE_REGEX = SIGN_V3_ENVELOPE_PATTERN
export const SIGN_V3_NONCE_REGEX = SIGN_V3_NONCE_PATTERN
export const SIGN_V3_SID_REGEX = SIGN_V3_SID_PATTERN

/** v3 时间窗：允许过去 120s、未来 60s（与 v2 同值；独立常量便于以后单独收紧）。 */
export const SIGN_V3_PAST_SKEW_MS = 120 * 1000
export const SIGN_V3_FUTURE_SKEW_MS = 60 * 1000
/** v3 nonce 记录 TTL（秒）：≥ past + future + 60s grace；命名空间 `...:V3:<kid>:<nonce>`。 */
export const SIGN_V3_NONCE_TTL_SECONDS = 4 * 60
/** 登记 / 轮换 challenge 的一次性 TTL（毫秒）。 */
export const SIGN_V3_CHALLENGE_TTL_MS = 120 * 1000
/** 登记必须 fresh-login 的窗口（毫秒，默认 5 分钟；refresh 不续期）。 */
export const SIGN_V3_REGISTER_FRESH_MS = 300 * 1000
/** 轮换后旧 key 的 retiring 宽限（毫秒，默认 120s）。 */
export const SIGN_V3_ROTATE_GRACE_MS = 120 * 1000

/** 会话 P-256 PoP 原文的 domain 首行（与 v3 canonical 不同域；登记 / 轮换专用）。 */
export const SESSION_KEY_POP_DOMAIN = 'walnut-session-key-pop-v1'
/** PoP 原文的 12 个长度前缀字段（顺序不可改；首行是 domain）。 */
export const SESSION_KEY_POP_FIELDS = [
  'purpose',
  'sid',
  'userId',
  'deviceId',
  'kid',
  'alg',
  'spkiSha256Hex',
  'previousKid',
  'challengeId',
  'challenge',
  'issuedAt',
  'expiresAt',
] as const
export type IWalnutAdminSessionKeyPopField = ValueOf<typeof SESSION_KEY_POP_FIELDS>

/* -------------------------------------------------------------------------- */
/* Pre-auth（未登录 · 设备级 pk1- / v3-pre；B2，见 v3-pre-auth-design.md §5.3）   */
/* -------------------------------------------------------------------------- */

/** 设备级 pre-auth key 前缀：`pk1-` + base64url(SHA-256(SPKI DER)[0..12])。 */
export const SIGN_V3_PREAUTH_KID_PREFIX = 'pk1-'
/** 设备级 pre-auth kid 严格形态（`^pk1-[\w-]{16}$`）。 */
export const SIGN_V3_PREAUTH_KID_PATTERN = /^pk1-[\w-]{16}$/
export const SIGN_V3_PREAUTH_KID_REGEX = SIGN_V3_PREAUTH_KID_PATTERN
/** `X-Sign` 的 pre-auth 信封严格形态：`v3.<pk1-kid>.<signature>`（捕获组 1 = kid、2 = signature）。 */
export const SIGN_V3_PREAUTH_ENVELOPE_PATTERN = /^v3\.(pk1-[\w-]{16})\.([\w-]{86})$/
export const SIGN_V3_PREAUTH_ENVELOPE_REGEX = SIGN_V3_PREAUTH_ENVELOPE_PATTERN
/** pre-auth canonical 首行（与已登录 v3 的 `v3` 域分隔）。 */
export const SIGN_V3_PREAUTH_CANONICAL_PREFIX = 'v3-pre'
/**
 * pre-auth canonical 的 11 个长度前缀字段（顺序不可改；`deviceId` 代 v3 的 `sid`）。
 * 字段口径与 v3 同源；`deviceId` 由服务端 `resolveSignDeviceSource` 取得，不读 header / body 自报。
 */
export const SIGN_V3_PREAUTH_CANONICAL_FIELDS = [
  'method',
  'path',
  'query',
  'contentType',
  'bodySha256Hex',
  'timestamp',
  'nonce',
  'kid',
  'deviceId',
  'ticketId',
  'ua',
] as const
export type IWalnutAdminSignV3PreAuthCanonicalField = ValueOf<
  typeof SIGN_V3_PREAUTH_CANONICAL_FIELDS
>
/** 设备 pre-auth key PoP 原文的 domain 首行（与 session-key PoP / v3 canonical 均不同域）。 */
export const SIGN_V3_PREAUTH_POP_DOMAIN = 'walnut-preauth-key-pop-v1'
/** 设备 pre-auth key PoP 原文的 9 个长度前缀字段（顺序不可改；purpose 仅 register）。 */
export const SIGN_V3_PREAUTH_POP_FIELDS = [
  'purpose',
  'deviceId',
  'kid',
  'alg',
  'spkiSha256Hex',
  'challengeId',
  'nonce',
  'issuedAt',
  'expiresAt',
] as const
export type IWalnutAdminSignV3PreAuthPopField = ValueOf<typeof SIGN_V3_PREAUTH_POP_FIELDS>

/** 服务端 `SIGN_V3_MODE` 四态（灰度 / 回退顺序 off → observe → prefer → required）。 */
export const WalnutAdminConstSignV3Mode = {
  OFF: 'off',
  OBSERVE: 'observe',
  PREFER: 'prefer',
  REQUIRED: 'required',
} as const

export type IWalnutAdminConstSignV3Mode = ValueOf<typeof WalnutAdminConstSignV3Mode>

export type IWalnutAdminSignVersion = 2 | 3

/** 客户端编译期版本偏好 `auto | 2 | 3`（`auto` 按 status 的 recommended 选；`force=2` 仅非 required）。 */
export const WalnutAdminConstSignVersionPreference = {
  AUTO: 'auto',
  V2: '2',
  V3: '3',
} as const

export type IWalnutAdminConstSignVersionPreference = ValueOf<
  typeof WalnutAdminConstSignVersionPreference
>

/** status `signVersions` 的形状（客户端 auto 选版 / 登记前预检的唯一真源）。 */
export interface IWalnutAdminSignVersionsCapability {
  readonly mode: IWalnutAdminConstSignV3Mode
  /** 已认证请求可被接受的版本（required = 仅 [3]；off = 仅 [2]）。 */
  readonly accepted: readonly IWalnutAdminSignVersion[]
  /** 客户端 auto 应选择的版本。 */
  readonly recommended: IWalnutAdminSignVersion
  /** true = 已认证 v2 一律 40125（仅 v3）。 */
  readonly required: boolean
}

export function isWalnutAdminSignV3Mode(value: unknown): value is IWalnutAdminConstSignV3Mode {
  return (
    value === WalnutAdminConstSignV3Mode.OFF ||
    value === WalnutAdminConstSignV3Mode.OBSERVE ||
    value === WalnutAdminConstSignV3Mode.PREFER ||
    value === WalnutAdminConstSignV3Mode.REQUIRED
  )
}

const SIGN_V3_CAPABILITIES: Readonly<
  Record<IWalnutAdminConstSignV3Mode, IWalnutAdminSignVersionsCapability>
> = {
  off: { mode: 'off', accepted: [2], recommended: 2, required: false },
  observe: { mode: 'observe', accepted: [2, 3], recommended: 2, required: false },
  prefer: { mode: 'prefer', accepted: [2, 3], recommended: 3, required: false },
  required: { mode: 'required', accepted: [3], recommended: 3, required: true },
}

/**
 * `SIGN_V3_MODE` → `signVersions` 能力（status 响应 / 客户端选版同源）。
 * 非法 / 缺失值按 **off** 处理（fail-closed：拼写错误不意外开启 v3，也不锁死旧客户端）。
 */
export function resolveSignV3Capabilities(
  mode: string | null | undefined,
): IWalnutAdminSignVersionsCapability {
  const resolved = isWalnutAdminSignV3Mode(mode) ? mode : WalnutAdminConstSignV3Mode.OFF
  const capability = SIGN_V3_CAPABILITIES[resolved]
  return { ...capability, accepted: [...capability.accepted] }
}

/**
 * v3 失败的结构化 `meta.reason` 词表（跨端诊断 / 客户端恢复分类 / 指标受控枚举）。
 *
 * 行为分类不可合并：40125（升级 / 登记后重试）≠ 40126（只重签）≠ 40127（重登）≠
 * 40128（换 challenge 重试）≠ 40129（服务端导向回退 v2）。`meta.reason` 只作结构化诊断，
 * 不包含密钥 / SPKI / 其它会话信息。
 */
export const WalnutAdminConstSignV3Reason = {
  // ---- 40125：需要 / 升级会话签名 key ----
  V3_REQUIRED: 'v3_required',
  NO_SESSION_KEY: 'no_session_key',
  SESSION_REQUIRED: 'session_required',
  // ---- 40126：v3 信封 / 验签无效（只重签） ----
  ENVELOPE_INVALID: 'envelope_invalid',
  NONCE_INVALID: 'nonce_invalid',
  UNKNOWN_KID: 'unknown_kid',
  KID_EXPIRED: 'kid_expired',
  KEY_INVALID: 'key_invalid',
  SIGNATURE_INVALID: 'signature_invalid',
  BODY_INVALID: 'body_invalid',
  SID_MISMATCH: 'sid_mismatch',
  NONCE_REPLAY: 'nonce_replay',
  TIMESTAMP_INVALID: 'timestamp_invalid',
  TIMESTAMP_OUT_OF_WINDOW: 'timestamp_out_of_window',
  // ---- 40127：key 状态 / 登记冲突（终态，重登） ----
  KEY_STATE_REVOKED: 'key_state_revoked',
  ALREADY_REGISTERED: 'already_registered',
  REGISTER_NOT_FRESH: 'register_not_fresh',
  ROTATION_IN_PROGRESS: 'rotation_in_progress',
  ROTATION_OLD_KEY_MISMATCH: 'rotation_old_key_mismatch',
  // ---- 40128：challenge / PoP / 登记材料无效（换 challenge 重试） ----
  PREVIOUS_PROOF_MISSING: 'previous_proof_missing',
  PREVIOUS_PROOF_INVALID: 'previous_proof_invalid',
  CHALLENGE_INVALID: 'challenge_invalid',
  CHALLENGE_EXPIRED: 'challenge_expired',
  CHALLENGE_USED: 'challenge_used',
  CHALLENGE_BINDING_MISMATCH: 'challenge_binding_mismatch',
  KID_MISMATCH: 'kid_mismatch',
  ALG_UNSUPPORTED: 'alg_unsupported',
  POP_INVALID: 'pop_invalid',
  // ---- 40129：服务端明确 v3 不可用（仅 auto 可回退 v2 一次） ----
  V3_DISABLED: 'v3_disabled',
  // ---- pre-auth（未登录 · pk1- / v3-pre）：复用 40125/40126/40129，reason 单独受控 ----
  PREAUTH_KEY_REQUIRED: 'preauth_key_required',
  PREAUTH_KEY_UNKNOWN: 'preauth_key_unknown',
  PREAUTH_KEY_INVALID: 'preauth_key_invalid',
  PREAUTH_KEY_POP_INVALID: 'preauth_key_pop_invalid',
  PREAUTH_SIGNATURE_INVALID: 'preauth_signature_invalid',
  PREAUTH_NONCE_REPLAY: 'preauth_nonce_replay',
  PREAUTH_DEVICE_MISSING: 'preauth_device_missing',
  PREAUTH_DEVICE_MISMATCH: 'preauth_device_mismatch',
  PREAUTH_ENVELOPE_INVALID: 'preauth_envelope_invalid',
  PREAUTH_BODY_INVALID: 'preauth_body_invalid',
} as const

export type IWalnutAdminConstSignV3Reason = ValueOf<typeof WalnutAdminConstSignV3Reason>

/** v3 算法字面量类型（供 DTO / 协议类型复用）。 */
export type IWalnutAdminSignV3Alg = typeof SIGN_V3_ALG
