/**
 * @deprecated Round6 起小程序不再签发 / 存储 per-session signKey（服务端已退役该通道）。
 * 旧模块名保留为兼容导出面，实际实现已切到浏览器式签名 `./browser-sign`：
 * `X-Sign` 裸 64 hex + `X-Timestamp` + `X-Nonce`，双因子 HKDF(sessionKey, aesKey, hkdfInfo)。
 * 新代码请直接 import `@/api/browser-sign`。
 */
export {
  buildMiniAppSignHeaders,
  buildMiniAppSignRaw,
  generateMiniAppSignNonce,
  MINIAPP_SIGN_HEX_PATTERN,
  MINIAPP_SIGN_V2_ENVELOPE_PATTERN,
  MINIAPP_SIGN_VERSION,
} from './browser-sign'
export type {
  BuildMiniAppSignHeadersInput,
  MiniAppSignHeaders,
  SignableMiniAppRequest,
} from './browser-sign'
