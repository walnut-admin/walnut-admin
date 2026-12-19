/**
 * SDK 公共类型：请求输入、签名上下文与两个可插拔端口。
 *
 * 设计边界：SDK **不持有**密钥 / 会话 / 存储，也不替宿主决定「要不要签」；
 * 这些由 `keyProvider` / `signer` 回调注入（见 `createRequestSigner`）。
 */

/** 待签名的请求：业务路由（不含 API 前缀与 baseURL）+ 已序列化的 query + 请求体。 */
export interface SignableRequest {
  method: string
  /**
   * 业务路由。可以自带 `?query`（SDK 会拆开并与显式 `query` 合并），
   * 但不要传 baseURL / `/api/v1` 前缀 —— 服务端 `SignGuard` 先剥前缀再签。
   */
  path: string
  /** 已序列化的 query（不含前导 `?`）；与 `path` 自带的 query 会按 `&` 合并。 */
  query?: string
  /** 请求体（对象 / 数组 / 原始值；JSON 字符串会先解析，与服务端 `express.json()` 对齐）。 */
  body?: unknown
}

/** 本次请求的签名上下文：时间戳（epoch ms）与 32 位十六进制 nonce。 */
export interface SignatureContext {
  timestamp: number
  nonce: string
}

/**
 * 密钥端口：由宿主按请求解析密钥材料。
 *
 * - native 会话签名：返回 `{ signKey, signKeyId }`（来自宿主自己的安全存储 / 单飞签发）；
 * - 浏览器签名：可以返回 AES key / sessionKey 等原始材料，或直接返回派生后的 key；
 * - 后续风控 / 日志签名：换成自己的密钥材料即可。
 *
 * SDK 不缓存、不打印、不持久化返回值；每次 `sign` 都会重新调用。
 */
export type SignKeyProvider<TKey = string> = (
  request: SignableRequest,
  context: SignatureContext,
) => TKey | Promise<TKey>

/**
 * 签名算法端口：`raw` 为规范化签名原文，`key` 为 `keyProvider` 返回值。
 * 缺省实现 = HMAC-SHA256 hex（WebCrypto 优先、纯 JS 回退）。
 */
export type Signer<TKey = string> = (raw: string, key: TKey) => string | Promise<string>

/** 一次签名的结果。 */
export interface SignedRequest extends SignatureContext {
  /**
   * 签名原文（`METHOD|path?query|扁平 body 排序串|timestamp=…|nonce=…|ua=…`）。
   *
   * raw 里含请求体（密码 / OTP / PII 均可能出现），**不得写入日志 / 上报 / 持久化**；
   * 只允许用于测试对拍或排障时打摘要（服务端 SignGuard 同样只打摘要）。SDK 自身不打印它。
   */
  raw: string
  /** 小写十六进制签名（默认算法下为 64 位）。 */
  signature: string
}
