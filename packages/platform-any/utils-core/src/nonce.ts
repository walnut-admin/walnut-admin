/**
 * 生成请求签名用的 nonce（16 字节随机数 → 32 位十六进制字符串）。
 *
 * 从 `@walnut/http/utils` 迁到 admin：这不是 HTTP 机制（包不认识签名协议），唯一消费方是
 * `store/modules/app/app-security.ts` 的 `axiosReqInterceptorBuildSign`。放在 security 叶子，
 * 让机制包保持零业务概念。
 *
 * S3（2026-12）按 D5 纯度判据上收本包：只用 `globalThis.crypto.getRandomValues`（浏览器与
 * Node 均原生），不引 `node:crypto`；消费方不变。实现与迁出 admin 前逐字一致。
 */
export function generateNonce() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
}
