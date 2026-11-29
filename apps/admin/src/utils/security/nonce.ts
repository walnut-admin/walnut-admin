/**
 * 生成请求签名用的 nonce（16 字节随机数 → 32 位十六进制字符串）。
 *
 * 从 `@walnut/http/utils` 迁到 admin：这不是 HTTP 机制（包不认识签名协议），唯一消费方是
 * `store/modules/app/app-security.ts` 的 `axiosReqInterceptorBuildSign`。放在 security 叶子，
 * 让机制包保持零业务概念。
 */
export function generateNonce() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
}
