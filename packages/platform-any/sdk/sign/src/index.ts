export {
  buildBrowserSignHeaders,
  createBrowserSessionSigner,
  resolveBrowserSignKey,
  signBrowserSession,
} from './browser-session'
export type {
  BrowserSessionSigner,
  BrowserSessionSignerOptions,
  BrowserSignCredentials,
  BrowserSignFactor,
  BrowserSignHeaders,
  BrowserSignOptions,
  BrowserSignResult,
} from './browser-session'

export {
  bytesToBase64Url,
  deriveExportKeySubkey,
  EXPORT_KEY_BYTES,
  EXPORT_KEY_LENGTH,
  EXPORT_KEY_SUBKEY_BYTES,
  EXPORT_KEY_SUBKEY_LENGTH,
  generateExportKey,
  isExportKey,
} from './export-key'
export type { ExportKeyRandomSource, ExportKeySubkeyContext } from './export-key'

export {
  hmacSha256Bytes,
  hmacSha256Hex,
  sha256Bytes,
  signHmacSha256Hex,
  utf8Bytes,
} from './hmac-sha256'

export {
  base64ToBytes,
  DEFAULT_BROWSER_SIGN_HKDF_INFO,
  deriveAdminSignKey,
  hkdfSha256,
} from './kdf'

export {
  buildNativeSignHeaders,
  buildNativeSignHeadersLegacy,
  buildNativeSignHeadersLegacySync,
  buildNativeSignHeadersSync,
  buildNativeSignRaw,
  createNativeSessionSigner,
  formatNativeSignHeaderValue,
  isNativeSignV1Value,
  MINIAPP_SIGN_MODE_VALUE,
  NATIVE_SIGN_FORMAT_VERSION,
  NATIVE_SIGN_HMAC_PATTERN,
  NATIVE_SIGN_KEY_ID_HEADER,
  NATIVE_SIGN_KID_PATTERN,
  NATIVE_SIGN_MODE_HEADER,
  NATIVE_SIGN_MODE_VALUE,
  NATIVE_SIGN_V1_PREFIX,
  parseNativeSignHeaderValue,
  signNativeSession,
} from './native-session'

export type {
  BuildNativeSignHeadersInput,
  NativeSessionCredentials,
  NativeSessionSigner,
  NativeSessionSignerOptions,
  NativeSessionSignOptions,
  NativeSignEnvelope,
  NativeSignHeaderFormat,
  NativeSignHeaderInvalidReason,
  NativeSignHeaderParseResult,
  NativeSignHeaders,
  NativeSignHeadersLegacy,
  NativeSignLegacyHeader,
  NativeSignMode,
  NativeSignResult,
} from './native-session'
export { generateNonce, generateSignNonce, isValidSignNonce, SIGN_NONCE_PATTERN } from './nonce'

export { buildRequestRaw, createRequestSigner } from './request-signer'
export type { RequestSignerOptions } from './request-signer'

/**
 * `@walnut/sign-sdk` 包入口（对外公共 API）。
 *
 * 这个桶有真实消费者：各端与外部脚本从 `@walnut/sign-sdk` 裸包名取统一 API；
 * 需要裁剪时走 `./native`、`./browser`、`./hmac`、`./nonce`、`./sign-raw` 子路径。
 * 规则见 ADR 0013：这是「发布出去的 SDK 公共面」，必须存在；不使用 `export *`。
 */
export {
  buildSignRaw,
  buildSignV2Info,
  buildSignV2Raw,
  formatSignV2Envelope,
  MINIAPP_SIGN_UA,
  normalizeRequestTarget,
  normalizeSignBody,
  normalizeSignV2ContentType,
  parseSignV2Envelope,
  resolveSignV2WireBody,
  SIGN_V2_EPOCH_MS,
  SIGN_V2_FUTURE_SKEW_MS,
  SIGN_V2_NONCE_TTL_SECONDS,
  SIGN_V2_PAST_SKEW_MS,
  SIGN_V2_VERSION,
  signV2EpochForKid,
  signV2EpochForTimestamp,
  signV2EpochsForVerification,
  signV2KidForEpoch,
  splitPathAndQuery,
  stripApiPrefix,
} from './sign-raw'
export type {
  ParsedSignV2Envelope,
  SignRawParts,
  SignV2Purpose,
  SignV2RawParts,
  SignV2WireBody,
  SignV2WireBodyResolution,
} from './sign-raw'

export {
  buildBrowserSignHeadersV2,
  createBrowserSessionSignerV2,
  deriveSignV2AnonymousRequestKey,
  deriveSignV2RequestKey,
  deriveSignV2ResponseKey,
  prepareSignV2Request,
  readSignV2Header,
  resolveSignV2Key,
  signBrowserSessionV2,
  signV2HmacSha256Hex,
} from './sign-v2'
export type {
  BrowserSessionSignerV2,
  BrowserSessionSignerV2Options,
  BrowserSignV2Credentials,
  BrowserSignV2Headers,
  BrowserSignV2Options,
  BrowserSignV2Result,
  PreparedSignV2Request,
  SignableRequestV2,
  SignV2Factor,
  SignV2RequestContext,
} from './sign-v2'

export type {
  SignableRequest,
  SignatureContext,
  SignedRequest,
  Signer,
  SignKeyProvider,
} from './types'
