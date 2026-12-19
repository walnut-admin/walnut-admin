import type { CodePolicyOverride, EndpointRule } from '@walnut/request/types'
import { AuthRoutes, WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { SIGN_FREE_URLS } from './routes'

/**
 * miniapp 码策略兼容覆盖（canonical 码表之外的端差异）。
 * 1) `40102 + meta.revokeReason='rotate'` → terminal(refresh-expired)：单端单实例无多标签宽限，
 *    旧行为任何 40102 都清态回登录（admin 的 refreshRace 不受影响）。
 * 2) `40100` → `business`：三端对齐（admin / mobile 同口径；canonical 是 terminal）。该码无生产
 *    抛出点，统一 `business + notify:auto`（Web toast；native 页面 catch 内联），
 *    保证 class / action / kind / notify 三端一致。见 error-code-matrix §3.2。
 */
export const MINIAPP_CODE_OVERRIDES: readonly CodePolicyOverride[] = [
  { code: Code.UNAUTHORIZED, class: 'business', action: 'business', notify: 'auto' },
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
