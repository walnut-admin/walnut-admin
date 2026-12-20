/**
 * SDK 公共类型：请求输入、签名上下文与算法端口。
 *
 * 设计边界：SDK **不持有**密钥 / 会话 / 存储，也不替宿主决定「要不要签」；
 * 这些由宿主 / `signer` 回调注入（v2 请求签见 `./request`）。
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
 * 签名算法端口：`raw` 为规范化签名原文，`key` 为 `keyProvider` 返回值。
 * 缺省实现 = HMAC-SHA256 hex（WebCrypto 优先、纯 JS 回退）。
 */
export type Signer<TKey = string> = (raw: string, key: TKey) => string | Promise<string>

/** 一次签名的结果。 */
export interface SignedRequest extends SignatureContext {
  /**
   * 签名原文（v2 长度前缀 canonical / v3 canonical；原样字符串）。
   *
   * raw 里含请求体（密码 / OTP / PII 均可能出现），**不得写入日志 / 上报 / 持久化**；
   * 只允许用于测试对拍或排障时打摘要（服务端 SignGuard 同样只打摘要）。SDK 自身不打印它。
   */
  raw: string
  /** 小写十六进制签名（默认算法下为 64 位）。 */
  signature: string
}
