import { SecurityRoutes } from '@walnut/contract'

/**
 * R2-B 旧签名密钥丢失（mobile-app）恢复判定（纯函数，无 IO / 无 Vue / 无 router）。
 *
 * `force` 换钥时 challenge 附 `previousChallenge`；旧私钥丢失解不开 → 必须走
 * `POST /security/sign/reset`（server 强制 AT + 设备绑定 + fresh-login / 内联高敏凭据）。
 * 自动 reset 被拒（40119 / 40000 / 42900 / 会话类）→ 不再反复自动 reset（烧限流、掩盖原因），
 * 把结构化恢复需求交给 UI：内联 MFA(TOTP/备用码) 重置，或退出后重新登录（fresh-login 证明）。
 * 不改 server 协议、不伪造成功、不跳过旧 proof / 高敏验证。
 */

/** 内联高敏验证方式（与 server `SecuritySignResetRequestDTO.method` 同词表）。 */
export type SignRecoveryMethod = 'mfa' | 'sms' | 'email'

export type SignRecoveryReason =
  | 'step-up-required'
  | 'no-verify-method'
  | 'rate-limited'
  | 'session-invalid'
  | 'reset-rejected'
  | 'old-key-proof-required'

export interface SignRecoveryRequirement {
  readonly reason: SignRecoveryReason
  /**
   * 服务端 40119 `meta.availableMethods` 归一后的可用方式：
   * - `null`：服务端没有下发（允许尝试 TOTP，由服务端裁决）；
   * - `[]`：明确没有可用方式（只能重新登录拿 fresh-login 证明）。
   */
  readonly availableMethods: readonly SignRecoveryMethod[] | null
  /** 触发本次恢复的服务端业务码（`old-key-proof-required` 没有码）。 */
  readonly code: number | null
}

export const SIGN_KEY_RESET_REQUIRED_CODE = 'sign-key-reset-required'

/**
 * 自动 reset 被拒后，同一会话内再次需要旧 proof 时抛出的「需要用户恢复」错误。
 * 不再是裸 `old-key-proof-required`：UI 需要 availableMethods 来展示恢复入口。
 */
export class SignKeyResetRequiredError extends Error {
  readonly code = SIGN_KEY_RESET_REQUIRED_CODE
  readonly requirement: SignRecoveryRequirement

  constructor(requirement: SignRecoveryRequirement, cause?: unknown) {
    super('[mobile-app] the device signing key must be reset before signed requests can continue')
    this.name = 'SignKeyResetRequiredError'
    this.requirement = requirement
    if (cause !== undefined) {
      ;(this as { cause?: unknown }).cause = cause
    }
  }
}

/** 会话 / 设备绑定类失败：reset 走不通，只能退出后重新登录。 */
const SESSION_INVALID_CODES: ReadonlySet<number> = new Set([
  40100, 40101, 40102, 40109, 40112, 40113, 40121, 40122, 40123, 40124, 40605,
])

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

/** `meta.availableMethods` → 归一化列表；未提供 / 非数组 → null（未知，不预设可用）。 */
export function readAvailableResetMethods(meta: unknown): SignRecoveryMethod[] | null {
  const record = asRecord(meta)
  if (record === null || !Array.isArray(record.availableMethods)) return null
  const methods: SignRecoveryMethod[] = []
  for (const item of record.availableMethods) {
    if (item === 'mfa' || item === 'sms' || item === 'email') {
      if (!methods.includes(item)) methods.push(item)
    }
  }
  return methods
}

/** 服务端 reset 失败码 → 恢复需求（只处理 reset 端点自己的错误）。 */
export function requirementFromSignResetFailure(
  code: number,
  meta?: unknown,
): SignRecoveryRequirement {
  if (code === 40119) {
    return { reason: 'step-up-required', availableMethods: readAvailableResetMethods(meta), code }
  }
  if (code === 40000) {
    // 空 body 的自动 reset 在服务端只会在「没有任何可用高敏验证方式」时 40000
    // （`checkVerificationStatus` 抛 noVerifyMethodAvailable）→ 只能重新登录。
    return { reason: 'no-verify-method', availableMethods: [], code }
  }
  if (code === 42900) return { reason: 'rate-limited', availableMethods: null, code }
  if (SESSION_INVALID_CODES.has(code)) {
    return { reason: 'session-invalid', availableMethods: null, code }
  }
  return { reason: 'reset-rejected', availableMethods: null, code }
}

/**
 * 任意错误（含 prepare 包装的 cause 链）→ 签名密钥恢复需求；不是该类错误返回 null。
 * 只有 `POST /security/sign/reset` 自己的失败码（40119 / 40000 / 42900 / 会话类 / 其它）
 * 与 `old-key-proof-required` 才算；别处的 40119（普通 step-up）不在这里处理。
 */
export function readSignRecoveryRequirement(error: unknown): SignRecoveryRequirement | null {
  let current: unknown = error
  for (let depth = 0; depth < 6; depth += 1) {
    if (current instanceof SignKeyResetRequiredError) return current.requirement
    const record = asRecord(current)
    if (record === null) return null
    if (record.code === 'old-key-proof-required') {
      return { reason: 'old-key-proof-required', availableMethods: null, code: null }
    }
    const code =
      typeof record.code === 'number' && Number.isFinite(record.code) ? record.code : null
    if (code !== null && record.path === SecurityRoutes.SIGN_RESET) {
      return requirementFromSignResetFailure(code, record.meta)
    }
    current = record.cause
  }
  return null
}

export function isSignKeyRecoveryRequired(error: unknown): boolean {
  return readSignRecoveryRequirement(error) !== null
}

/**
 * 是否展示内联 MFA(TOTP / 备用码) 输入：`null`（未知 / 直接进入恢复页）或确认含 `mfa` 时展示；
 * 明确不含 `mfa`（仅 sms/email 或空）时只走「重新登录」。
 */
export function canUseInlineTotp(requirement: SignRecoveryRequirement | null): boolean {
  if (requirement === null) return true
  if (requirement.availableMethods === null) return true
  return requirement.availableMethods.includes('mfa')
}
