import type { IWalnutAdminConstSignV3Mode } from '@walnut/contract'
import { isWalnutAdminSignV3Mode, WalnutAdminConstSignV3Mode } from '@walnut/contract'

/** 设备级 pre-auth P-256 公钥记录 TTL（30 天，与设备 RSA 公钥一致；不随请求滑动）。 */
export const SIGN_PREAUTH_KEY_TTL_SECONDS = 30 * 24 * 3600

/**
 * `SIGN_V3_MODE` 服务端解析（guard / session-key service 共用）：缺省 / 非法 → off（fail-closed）。
 * v2 始终是唯一回退版本（`SIGN_V2_MODE` 已删除，没有 v1 / 关闭 v2 的回滚档位）。
 * 能力映射见 contract `resolveSignV3Capabilities`。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md §4.7 / §8.1
 */
export function resolveSignV3Mode(rawMode: unknown): IWalnutAdminConstSignV3Mode {
  const normalized = typeof rawMode === 'string' ? rawMode.trim().toLowerCase() : ''
  return isWalnutAdminSignV3Mode(normalized) ? normalized : WalnutAdminConstSignV3Mode.OFF
}
