import type { CodePolicyOverride, EndpointRule } from '@walnut/request/types'
import { AuthRoutes, WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { SIGN_FREE_URLS } from './routes'

/**
 * miniapp 码策略兼容覆盖（`@walnut/request` canonical 码表之外的端差异）。
 *
 * 唯一覆盖：`40102 + meta.revokeReason='rotate'`。
 * 共享 canonical 把 rotate 视为「多标签宽限期刷新竞态」不终态；miniapp 是单端单实例（refresh 单飞），
 * 没有多标签，旧行为是任何 40102 都清态回登录。这里显式写回 terminal（`endReason: 'refresh-expired'`），
 * 保持 miniapp 语义；admin 的 `refreshRace` 不受影响（端覆盖只在 miniapp 组合根里传入）。
 */
export const MINIAPP_CODE_OVERRIDES: readonly CodePolicyOverride[] = [
  {
    code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    when: ({ meta }) => meta?.revokeReason === 'rotate',
    class: 'auth-session-terminal',
    action: 'terminal',
    endReason: 'refresh-expired',
    revoke: false,
    notify: 'never',
  },
]

/**
 * miniapp 端点策略（合并 `@walnut/request` 默认表）：
 * - 所有 `SIGN_FREE_URLS` → `sign: 'none'`（signer / ensureSignMaterial 没有 URL 入参，必须在端点层挡住）；
 *   其余 refresh / signRetry / duplicateAuthHeal 沿用默认 lifecycle 口径（signKey 保留 refresh:'auto'）。
 * - signout → `duplicateAuthHeal: 'auto'`：旧行为是 signout 自身 40109 也清态回登录；撤会话传输带
 *   `endSession: 'none'` 且受 signout 在途守卫保护，不会递归再撤 / 自等待。
 */
export const MINIAPP_ENDPOINTS: readonly EndpointRule[] = [
  ...[...SIGN_FREE_URLS].map((path): EndpointRule => ({ path, policy: { sign: 'none' } })),
  {
    path: AuthRoutes.SIGNOUT,
    policy: { duplicateAuthHeal: 'auto' },
  },
]
