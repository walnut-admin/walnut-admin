/**
 * 请求签 v3-only（`X-Sign-Version: 3`）：无 `SIGN_V3_MODE` 四态 / 无 v2 回退。
 * 已认证 → v3（`sk1-`）；admin / desktop 未登录 → v3-pre（`pk1-`）。
 * status `signVersions` 的固定能力见 contract `resolveSignV3Capabilities`（无 mode）。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

/** 设备级 pre-auth P-256 公钥记录 TTL（30 天，与设备 RSA 公钥一致；不随请求滑动）。 */
export const SIGN_PREAUTH_KEY_TTL_SECONDS = 30 * 24 * 3600
