import type { IWalnutAdminConstSignV3Mode } from '@walnut/contract'
import { isWalnutAdminSignV3Mode, WalnutAdminConstSignV3Mode } from '@walnut/contract'

/** 设备级 pre-auth P-256 公钥记录 TTL（30 天，与设备 RSA 公钥一致；不随请求滑动）。 */
export const SIGN_PREAUTH_KEY_TTL_SECONDS = 30 * 24 * 3600

/**
 * `SIGN_V3_MODE` 服务端解析（guard / session-key service 共用）：缺省 / 非法 → off（fail-closed）；
 * `SIGN_V2_MODE=off` → 强制 off（v2/v1/v3 组合不可解释）。能力映射见 contract `resolveSignV3Capabilities`。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md §4.7 / §8.1
 */
export function resolveSignV3Mode(
  rawMode: unknown,
  signV2Mode: string | undefined,
): IWalnutAdminConstSignV3Mode {
  const normalized = typeof rawMode === 'string' ? rawMode.trim().toLowerCase() : ''
  const parsed = isWalnutAdminSignV3Mode(normalized) ? normalized : WalnutAdminConstSignV3Mode.OFF
  // V3R-05：v2 mode 先按 `resolveSignV2Config` 同口径 trim/lowercase 再比较，避免 `' OFF '`
  // 绕过「v2 off ⇒ v3 强制 off」。未知 v2 mode 由 resolveSignV2Config 归 required，不触发强制 off。
  const normalizedV2 = typeof signV2Mode === 'string' ? signV2Mode.trim().toLowerCase() : ''

  if (normalizedV2 === 'off') return WalnutAdminConstSignV3Mode.OFF

  return parsed
}
