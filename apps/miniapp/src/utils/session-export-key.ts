/**
 * 小程序端「认证后会话加密 key（`sessionExportKey`）」的唯一内存态。
 *
 * 所有登录方式（OPAQUE / OTP / 微信）统一由服务端在 `AuthSuccessDTO` 返回：独立随机 32B
 * （base64url）、与签名根 `sessionKey` 用途分离、每 session 不同；只在登录响应出现，refresh / MFA /
 * rotate 不重发；**服务端可见 → 不是对服务端的 E2E 密钥**。OPAQUE `exportKey` 本轮不消费（未来真
 * E2E 扩展）。只存内存（不写 storage / 日志），会话边界由 `authTokenStore.clear()` 清空。
 * 不要把它当持久存储 KEK 根：每次登录变，重登后旧密文不可读；keyring 继续设备级方案。
 * 不 import `@/api/auth-token` / `storage-crypto`（避免循环）。LINK: apps/docs/src/zh-CN/content/roadmap/auth.md
 */

let sessionExportKey = ''

/** 登录 / 恢复：写入 per-session 加密 key（base64url）；空值等价于清除。 */
export function setSessionExportKey(value: string): void {
  sessionExportKey = typeof value === 'string' ? value : ''
}

/** 当前会话的加密 key（base64url）；未登录 / 旧服务端未返回 / 已清理时为空串。 */
export function getSessionExportKey(): string {
  return sessionExportKey
}

/** 会话边界：清空当前 per-session 加密 key。 */
export function clearSessionExportKey(): void {
  sessionExportKey = ''
}

/** 测试用：清空模块态（生产代码走 `clearSessionExportKey`）。 */
export function resetSessionExportKeyForTests(): void {
  clearSessionExportKey()
}
