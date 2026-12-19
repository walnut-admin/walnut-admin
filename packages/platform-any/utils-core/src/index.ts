/**
 * `@walnut/utils` 的包入口。
 * 准入判据是**平台无关的纯函数**（拍板），分两类：
 *   ① **双端同源** —— 两端对同一批字节 / 同一棵树负责，各算各的必然漂移：
 *      `sign-raw`（请求签名原文）、`sign-header`（native `X-Sign` wire 信封）、`object-paths`；
 *   ② **平台无关纯函数** —— 零平台专有 API，当前可能只有一端消费：
 *      `error-boundary`、`http-envelope`、`i18n-messages`、`list-filters`。
 */
export { withErrorBoundary } from './error-boundary'

// 后端统一响应信封的判据（各端只包自己的错误类型）
export { parseResponseEnvelope } from './http-envelope'
export type { ResponseEnvelopeResult } from './http-envelope'

// 语言包查表与形状判定（加载 / 缓存层留在各端）
export { isLocaleMessages, resolveMessage } from './i18n-messages'
export type { LocaleMessages } from './i18n-messages'

// 表格 / 选择器的界面态 → list 请求体（纯函数，不是前端专属）
export { buildWalnutListFilter, buildWalnutListFilters, toWalnutListParams } from './list-filters'

// 登录标识规范化（email / 手机号；server 写入与查找共用同一口径）
export {
  getLoginIdentifierAliases,
  normalizeLoginIdentifier,
  WALNUT_LOGIN_IDENTIFIER_INVALID,
} from './login-identifier'
export type {
  IWalnutLoginIdentifierChannel,
  IWalnutLoginIdentifierInvalidCode,
  IWalnutLoginIdentifierResult,
} from './login-identifier'

export { generateNonce } from './nonce'

export { objectToPaths, pathsToObject } from './object-paths'

export type { ObjectToPathsOptions, PathRecord } from './object-paths'

// native X-Sign 信封（新格式 `v1.<kid>.<hmac>` / 旧裸 hex 双解析，双端同源）
export {
  formatNativeSignHeaderValue,
  isNativeSignV1Value,
  NATIVE_SIGN_FORMAT_VERSION,
  NATIVE_SIGN_HMAC_PATTERN,
  NATIVE_SIGN_KID_PATTERN,
  NATIVE_SIGN_V1_PREFIX,
  parseNativeSignHeaderValue,
} from './sign-header'
export type {
  NativeSignEnvelope,
  NativeSignHeaderFormat,
  NativeSignHeaderInvalidReason,
  NativeSignHeaderParseResult,
  NativeSignLegacyHeader,
} from './sign-header'

// 签名原文构造（双端逐字节同源）：v1 扁平化 + v2 长度前缀 canonical / epoch / kid
export {
  buildSignRaw,
  buildSignV2Info,
  buildSignV2Raw,
  formatSignV2Envelope,
  MINIAPP_SIGN_UA,
  normalizeSignV2ContentType,
  parseSignV2Envelope,
  resolveSignV2WireBody,
  SIGN_V2_BODY_SHA256_PATTERN,
  SIGN_V2_ENVELOPE_PREFIX,
  SIGN_V2_EPOCH_MS,
  SIGN_V2_FUTURE_SKEW_MS,
  SIGN_V2_HMAC_PATTERN,
  SIGN_V2_INFO_NAMESPACE,
  SIGN_V2_KID_PATTERN,
  SIGN_V2_NONCE_TTL_SECONDS,
  SIGN_V2_PAST_SKEW_MS,
  SIGN_V2_RAW_PREFIX,
  SIGN_V2_VERSION,
  signV2EpochForKid,
  signV2EpochForTimestamp,
  signV2EpochsForVerification,
  signV2KidForEpoch,
  splitPathAndQuery,
  stripApiPrefix,
  utf8ByteLength,
} from './sign-raw'
export type {
  ParsedSignV2Envelope,
  SignRawParts,
  SignV2Purpose,
  SignV2RawParts,
  SignV2WireBody,
  SignV2WireBodyResolution,
} from './sign-raw'

// 前端过渡名（web 动效层与小程序共用同一份清单，上收）
export { transitionNames } from './transition-names'
export type { ValueOfAppConstTransitionName } from './transition-names'
