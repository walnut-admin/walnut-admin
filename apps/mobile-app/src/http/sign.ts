/**
 * native per-session 签名（mobile-app 侧兼容入口）：纯签名已收口到 `@walnut/sign-sdk/native`
 * （miniapp / mobile-app 共用，与服务端 SignGuard 同口径）；本文件只保留既有导出名与调用形态。
 * 端侧继续负责 ensureSignKey() 的单飞签发 / 安全存储；path 用业务路由（不含 /api 或 /w/v1），baseURL 不参与签名。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.2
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
