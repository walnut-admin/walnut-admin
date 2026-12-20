import type { SignRecoveryRequirement } from '@/api/sign-recovery'
import { canUseInlineTotp } from '@/api/sign-recovery'

/**
 * 旧签名密钥丢失恢复页（miniapp）的页面态（纯函数，无 wevu / wx）：
 * - `attempt`：直接向服务端申请 `reset {}`（刚重新登录时服务端用 fresh-login 证明放行）；
 * - `mfa`：服务端 40119 → 内联 TOTP / 备用码重置；
 * - `relogin`：无可用 MFA 方式 / 限流 / 会话失效 → 只能退出后重新登录；
 * - `done`：重置成功并已重新登记（绝不把失败当成功）。
 */
export type SignRecoveryMode = 'attempt' | 'mfa' | 'relogin' | 'done'

export function resolveSignRecoveryMode(
  requirement: SignRecoveryRequirement | null,
): SignRecoveryMode {
  if (requirement === null) return 'attempt'
  switch (requirement.reason) {
    case 'old-key-proof-required':
      return 'attempt'
    case 'step-up-required':
    case 'reset-rejected':
      return canUseInlineTotp(requirement) ? 'mfa' : 'relogin'
    case 'no-verify-method':
    case 'rate-limited':
    case 'session-invalid':
      return 'relogin'
  }
}

function errorCodeOf(error: unknown): number | null {
  let current: unknown = error
  for (let depth = 0; depth < 5 && current !== null && current !== undefined; depth += 1) {
    if (typeof current !== 'object') return null
    const record = current as { code?: unknown; cause?: unknown }
    if (typeof record.code === 'number' && Number.isFinite(record.code)) return record.code
    current = record.cause
  }
  return null
}

const SESSION_INVALID_CODES: ReadonlySet<number> = new Set([
  40100, 40101, 40102, 40109, 40112, 40113, 40121, 40122, 40123, 40124, 40605,
])

/** 恢复页错误文案：按服务端业务码给可操作提示；永不把失败渲染成成功。 */
export function describeSignRecoveryError(error: unknown): string {
  const code = errorCodeOf(error)
  if (code === 40000) return '验证码不正确或验证方式不可用，请检查后重试'
  if (code === 40119) return '需要完成 MFA 验证后才能重置本机签名密钥'
  if (code === 42900) return '尝试过于频繁，请稍后再试，或退出后重新登录'
  if (code === 40099) return '设备挑战已失效，请重新操作一次'
  if (code !== null && SESSION_INVALID_CODES.has(code)) {
    return '当前登录状态或设备绑定已失效，请退出后重新登录'
  }
  return '重置失败，请稍后重试'
}

export interface SignRecoveryReloginDeps {
  signout: () => Promise<void>
  clearSession: () => void
  reLaunchToLogin: () => void
}

/**
 * 「退出并重新登录」的同步收口（与 `pages/profile/signout-flow` 同序）：
 * 先同步快照 AT/RT 的 `signout()` → 同步清本地会话 + reLaunch 登录页 → 后台 best-effort 撤 RT。
 * 重新登录（新 sessionKey）后自动 reset 闸门解除，下一次带签请求由服务端 fresh-login 放行。
 */
export function performSignRecoveryRelogin(deps: SignRecoveryReloginDeps): Promise<void> {
  const pending = deps.signout()
  deps.clearSession()
  deps.reLaunchToLogin()
  return Promise.resolve(pending).catch(() => {})
}
