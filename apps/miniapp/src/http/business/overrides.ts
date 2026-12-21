import type { CodePolicyOverride, EndpointRule } from '@walnut/request/types'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
} from '@walnut/contract'
import { SIGN_FREE_URLS } from './routes'

/**
 * miniapp 码策略兼容覆盖（canonical 码表之外的端差异）：
 * 1) `40102 + meta.revokeReason='rotate'` → terminal(refresh-expired)（单端单实例无多标签宽限）。
 * 2) `40100` → `business`（三端对齐；该码无生产抛出点，统一 business + notify:auto）。
 * 3) `40113`（ExpiredSignature）：Round6 浏览器式下 = server `aesKey` cache 缺失 → 与 40112 一样
 *    失效内存 aesKey 并重取 `/sign/aes-key`（server 无 cache 会新发）后重放一次；否则重放必再 40113。
 *    预算仍由 runtime 的 sign 重试各 1 次控制，不死循环。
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
  {
    code: Code.UNAUTHORIZED_EXPIRED_SIGNATURE,
    invalidateSignMaterial: true,
  },
]

/**
 * miniapp 端点策略（合并 `@walnut/request` 默认表）：
 * - 所有 `SIGN_FREE_URLS` → `sign: 'none'`（signer / ensureSignMaterial 没有 URL 入参，必须在端点层挡住）；
 *   其余 refresh / signRetry / duplicateAuthHeal 沿用默认 lifecycle 口径（aes-key 保留 refresh:'auto'）。
 * - signout → `duplicateAuthHeal: 'auto'`：旧行为是 signout 自身 40109 也清态回登录；撤会话传输带
 *   `endSession: 'none'` 且受 signout 在途守卫保护，不会递归再撤 / 自等待。
 */
export const MINIAPP_ENDPOINTS: readonly EndpointRule[] = [
  ...[...SIGN_FREE_URLS].map((path): EndpointRule => ({ path, policy: { sign: 'none' } })),
  {
    // R2-B reset 的 40119 没有 challengeId（只支持 fresh-login / 显式内联凭据），
    // 不能交给通用 step-up 页（会因无 challengeId 无法提交）；原样交给调用方/恢复 UI。
    path: SecurityRoutes.SIGN_RESET,
    policy: { sign: 'none', signRetry: 'none', stepUpRetry: 'none' },
  },
  {
    path: AuthRoutes.SIGNOUT,
    policy: { duplicateAuthHeal: 'auto' },
  },
  // Sign v3 生命周期端点：challenge/register/status 免签且不做 sign 自愈；rotate/revoke 正常签名但
  // 同样禁止在 `/auth/session-key/*` 上递归 sign 自愈（silent：错误由登录 / ensure / manager 处理）。
  {
    path: AuthRoutes.SESSION_KEY_CHALLENGE,
    policy: { sign: 'none', signRetry: 'none', duplicateAuthHeal: 'none', silent: true },
  },
  {
    path: AuthRoutes.SESSION_KEY_REGISTER,
    policy: { sign: 'none', signRetry: 'none', duplicateAuthHeal: 'none', silent: true },
  },
  {
    path: AuthRoutes.SESSION_KEY_STATUS,
    policy: { sign: 'none', signRetry: 'none', duplicateAuthHeal: 'none', silent: true },
  },
  {
    path: AuthRoutes.SESSION_KEY_ROTATE,
    policy: { signRetry: 'none', duplicateAuthHeal: 'none', silent: true },
  },
  {
    path: AuthRoutes.SESSION_KEY,
    policy: { signRetry: 'none', duplicateAuthHeal: 'none', silent: true },
  },
]
