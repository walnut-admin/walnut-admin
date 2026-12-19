import type {
  IWalnutAdminConstSecurityLevel,
  IWalnutAdminConstSecuritySensitiveType,
  IWalnutAdminConstVerifyMethod,
} from '@walnut/contract/security'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
  WalnutAdminConstVerifyMethod,
} from '@walnut/contract/security'

/**
 * 40119（敏感操作 step-up）挑战描述符的共享运行期解析。
 *
 * 服务端 `meta` 写 `needsVerification` / `level` / `operationType` / `availableMethods` 等；
 * 这里只做「wire → 封闭词表」的校验与归一（不含 UI / 文案）。admin 另映射 VerifyAuth 组件词表；
 * native `StepUpPort` 用它渲染 step-up 指引页。缺关键键 / 非法值 → null（不弹无法完成的页面）。
 */
export interface SensitiveChallengeDescriptor {
  level: IWalnutAdminConstSecurityLevel
  operationType: IWalnutAdminConstSecuritySensitiveType
  /** 服务端 40119 签发的一次性 challengeId（verify 必填；缺省则无法完成 ticket 流程）。 */
  challengeId?: string
  /** 本次 40119 的触发原因：ticket_missing / ticket_expired / ticket_replayed / ticket_binding_mismatch … */
  reason?: string
  /** 服务端词表里可用的验证方式（已过滤未知值、去重；可能为空）。 */
  availableMethods: IWalnutAdminConstVerifyMethod[]
  preferredMethod?: IWalnutAdminConstVerifyMethod
  needsVerification?: boolean
  remainingSeconds?: number
}

const SECURITY_LEVELS = new Set<string>(Object.values(WalnutAdminConstSecurityLevel))
const SENSITIVE_OPERATION_TYPES = new Set<string>(
  Object.values(WalnutAdminConstSecuritySensitiveType),
)
const VERIFY_METHODS = new Set<string>(Object.values(WalnutAdminConstVerifyMethod))

function isSecurityLevel(value: unknown): value is IWalnutAdminConstSecurityLevel {
  return typeof value === 'string' && SECURITY_LEVELS.has(value)
}

function isSensitiveOperationType(value: unknown): value is IWalnutAdminConstSecuritySensitiveType {
  return typeof value === 'string' && SENSITIVE_OPERATION_TYPES.has(value)
}

function isVerifyMethod(value: unknown): value is IWalnutAdminConstVerifyMethod {
  return typeof value === 'string' && VERIFY_METHODS.has(value)
}

function normalizeMethods(value: unknown): IWalnutAdminConstVerifyMethod[] {
  if (!Array.isArray(value)) return []
  const methods: IWalnutAdminConstVerifyMethod[] = []
  for (const method of value) {
    if (isVerifyMethod(method) && !methods.includes(method)) methods.push(method)
  }
  return methods
}

/**
 * 解析 40119 `meta` → 挑战描述符；`level` / `operationType` 缺失或不在 contract 封闭词表内 → null。
 * `availableMethods` 缺失 / 含未知值时过滤（不因附加字段整体丢弃描述符）。
 */
export function parseSensitiveChallenge(meta: unknown): SensitiveChallengeDescriptor | null {
  if (typeof meta !== 'object' || meta === null) return null

  const challenge = meta as Record<string, unknown>
  const { level, operationType } = challenge
  if (!isSecurityLevel(level) || !isSensitiveOperationType(operationType)) return null

  const descriptor: SensitiveChallengeDescriptor = {
    level,
    operationType,
    availableMethods: normalizeMethods(challenge.availableMethods),
  }

  if (typeof challenge.challengeId === 'string' && challenge.challengeId !== '') {
    descriptor.challengeId = challenge.challengeId
  }
  if (typeof challenge.reason === 'string' && challenge.reason !== '') {
    descriptor.reason = challenge.reason
  }
  if (isVerifyMethod(challenge.preferredMethod)) {
    descriptor.preferredMethod = challenge.preferredMethod
  }
  if (typeof challenge.needsVerification === 'boolean') {
    descriptor.needsVerification = challenge.needsVerification
  }
  if (
    typeof challenge.remainingSeconds === 'number' &&
    Number.isFinite(challenge.remainingSeconds) &&
    challenge.remainingSeconds >= 0
  ) {
    descriptor.remainingSeconds = challenge.remainingSeconds
  }

  return descriptor
}
