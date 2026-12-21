import { SecurityRoutes } from '@walnut/contract'

/**
 * R2-B 旧签名密钥丢失（miniapp）恢复判定（纯函数，无 IO / 无 wx / 无页面）。
 *
 * `force` 换钥时 challenge 附 `previousChallenge`；旧私钥丢失解不开 → 自动
 * `POST /security/sign/reset`（server 强制 AT + 设备绑定 + fresh-login / 内联高敏凭据）。
 * 自动 reset 被拒（40119 / 40000 / 42900 / 会话类）→ 同一会话不再反复自动 reset（烧限流），
 * 把结构化恢复需求交给恢复页：内联 MFA(TOTP/备用码) 重置，或退出后重新登录（fresh-login 证明）。
 * 不改 server 协议、不伪造成功、不跳过旧 proof / 高敏验证。
 */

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
   * - `null`：没有下发（允许尝试 TOTP，由服务端裁决）；
   * - `[]`：明确没有可用方式（只能重新登录拿 fresh-login 证明）。
   */
  readonly availableMethods: readonly SignRecoveryMethod[] | null
  readonly code: number | null
}

/** 会话 / 设备绑定类失败：reset 走不通，只能退出后重新登录。 */
const SESSION_INVALID_CODES: ReadonlySet<number> = new Set([
  40100, 40101, 40102, 40109, 40112, 40113, 40121, 40122, 40123, 40124, 40605,
])

/**
 * 不属于「服务端 reset 拒绝」的 kind：`transport` / `timeout` / `canceled` / `stale-session`（瞬态或
 * 迟到响应，code=0）与 `response-signature`（响应完整性 fail-closed，是篡改 / 失配安全信号，不是旧钥
 * 丢失）。这些不能当成 reset 被拒，否则一次网络抖动 / 篡改就会落闸并跳恢复页；保持原样上抛。
 */
const NON_RESET_REJECTION_KINDS: ReadonlySet<string> = new Set([
  'transport',
  'canceled',
  'timeout',
  'stale-session',
  'response-signature',
])

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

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
 * 任意错误（含 prepare 包装的 cause 链）→ 恢复需求；不是则 null。
 * 只认：reset 端点的服务端业务失败码（正码，排除瞬态 / 响应签 kind）、客户端 old-key-proof-required、
 * `/security/sign/initial` 的 40099（旧 proof 缺失 / 不符）。别处的 40119（普通 step-up）与
 * 40099 `kind='response-signature'`（响应完整性 fail-closed）不算。
 */
export function readSignRecoveryRequirement(error: unknown): SignRecoveryRequirement | null {
  let current: unknown = error
  for (let depth = 0; depth < 6; depth += 1) {
    const record = asRecord(current)
    if (record === null) return null
    if (record.code === 'old-key-proof-required') {
      return { reason: 'old-key-proof-required', availableMethods: null, code: null }
    }
    const kind = typeof record.kind === 'string' ? record.kind : ''
    if (NON_RESET_REJECTION_KINDS.has(kind)) {
      current = record.cause
      continue
    }
    const code =
      typeof record.code === 'number' && Number.isFinite(record.code) && record.code > 0
        ? record.code
        : null
    if (code !== null && record.path === SecurityRoutes.SIGN_RESET) {
      return requirementFromSignResetFailure(code, record.meta)
    }
    if (code === 40099 && record.path === SecurityRoutes.SIGN_INITIAL) {
      // 换钥必须证明旧私钥；`initial` 的 40099 表示旧 proof 缺失 / 不符 → 只能走安全重置。
      return { reason: 'old-key-proof-required', availableMethods: null, code }
    }
    current = record.cause
  }
  return null
}

export function isMiniAppSignRecoveryRequired(error: unknown): boolean {
  return readSignRecoveryRequirement(error) !== null
}

/** 是否展示内联 MFA(TOTP / 备用码) 输入：未知 / 确认含 mfa → 展示；明确不含 → 只走重新登录。 */
export function canUseInlineTotp(requirement: SignRecoveryRequirement | null): boolean {
  if (requirement === null) return true
  if (requirement.availableMethods === null) return true
  return requirement.availableMethods.includes('mfa')
}
