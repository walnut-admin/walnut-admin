/**
 * 旧 native per-session signKey 签名（`X-Sign: v1.<kid>.<hmac>`）的编译兼容入口。
 * Round6 起 mobile 运行时已切 browser-style 签名（`crypto/sign-engine.ts`），**不再 import 本文件**；
 * 仅保留既有导出名供旧调用方 / 旧单测编译（不会再发旧 header 或调用 signKey 端点）。
 * LINK: apps/docs/src/zh-CN/content/shared/sign-sdk.md
 */
export {
  buildNativeSignHeaders,
  buildNativeSignRaw,
  generateSignNonce,
  NATIVE_SIGN_KEY_ID_HEADER,
  NATIVE_SIGN_MODE_HEADER,
  NATIVE_SIGN_MODE_VALUE,
  signHmacSha256Hex,
} from '@walnut/sign-sdk/native'
export type { BuildNativeSignHeadersInput, SignableRequest } from '@walnut/sign-sdk/native'
