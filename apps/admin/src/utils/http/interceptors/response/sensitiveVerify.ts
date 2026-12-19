import type {
  IWalnutAdminConstSecurityLevel,
  IWalnutAdminConstSecuritySensitiveType,
  IWalnutAdminConstVerifyMethod,
} from '@walnut/contract/security'
import type { StepUpTicket } from '@walnut/request/types'
import type { VerifyAuthMethodType } from '@/components/Global/VerifyAuth/types'
import { SingletonPromise } from '@walnut/client/queue'
import { WalnutAdminConstSysUserIdentityPurpose } from '@walnut/contract/identity'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
  WalnutAdminConstVerifyMethod,
} from '@walnut/contract/security'
import { useStoreCompVerifyAuth } from '@/store/modules/component/comp-verify-auth'

/**
 * 40119 敏感操作 → 全局 VerifyAuth 弹窗 → 一次性 step-up ticket → 重放原请求的接线。
 *
 * 服务端 40119 的 `meta` 是挑战描述符（level / operationType / availableMethods /
 * challengeId）；弹窗验证成功后 `POST /security/sensitive/verify` 签发短时一次性 ticket，
 * 本端口交给 runtime 写 `X-Sign-Ticket` 重放，目标守卫原子消费（一次重放后 state 不再有票）。
 * 旧 `sensitive_op:<userId>:<deviceId>:<level>` 15 分钟设备级授权键已下线；无票不重放。
 */
const sensitiveVerifyQueue = new SingletonPromise<StepUpTicket | null>()

/**
 * 40119 挑战描述符。`level` / `operationType` 用 `@walnut/contract/security` 的封闭
 * 值集类型（C5 之前是裸 string）—— 服务端新增 / 改名时 contract 快照与这里同步可见。
 */
export interface SensitiveChallengeDescriptor {
  level: IWalnutAdminConstSecurityLevel
  operationType: IWalnutAdminConstSecuritySensitiveType
  /** 40119 meta.challengeId（verify 必填，ticket 绑定本次目标请求） */
  challengeId: string
  /** 组件词表里的可用方式（服务端 method 词表已映射） */
  allowedMethods: VerifyAuthMethodType[]
}

/**
 * 运行期值集守卫（契约漂移 / 老服务端的边界）：
 * `meta` 是 wire 数据，不是类型系统能保证的收窄 —— 用 contract 值集做真实校验，
 * 而不是 `as` 断言把未知值放行。未知值返回 null，拦截器落到统一错误提示。
 */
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

/**
 * 服务端 `WalnutAdminConstVerifyMethod` → 组件方法词表。
 *
 * - `sms` / `email` 同名直通；
 * - `mfa` 在组件里是 `totp`（server 侧 TOTP 走 mfa 分支）；
 */
function toComponentMethod(
  method: IWalnutAdminConstVerifyMethod,
): VerifyAuthMethodType | undefined {
  switch (method) {
    case WalnutAdminConstVerifyMethod.SMS:
    case WalnutAdminConstVerifyMethod.EMAIL:
      return method
    case WalnutAdminConstVerifyMethod.MFA:
      return 'totp'
    case WalnutAdminConstVerifyMethod.PASSWORD:
      return undefined
    default: {
      const _exhaustive: never = method
      return _exhaustive
    }
  }
}

function toComponentMethods(methods: unknown): VerifyAuthMethodType[] {
  if (!Array.isArray(methods)) {
    return []
  }

  const mapped: VerifyAuthMethodType[] = []

  for (const method of methods) {
    if (!isVerifyMethod(method)) {
      continue
    }

    const componentMethod = toComponentMethod(method)

    if (componentMethod !== undefined) {
      mapped.push(componentMethod)
    }
  }

  return mapped
}

/** 从 40119 的 `meta` 解析挑战描述符；缺关键键 / 值不在契约内返回 null */
export function parseSensitiveChallenge(meta: unknown): SensitiveChallengeDescriptor | null {
  if (typeof meta !== 'object' || meta === null) {
    return null
  }

  const challenge = meta as Record<string, unknown>
  const { level, operationType, challengeId } = challenge

  if (
    !isSecurityLevel(level) ||
    !isSensitiveOperationType(operationType) ||
    typeof challengeId !== 'string' ||
    challengeId === '' ||
    challengeId.length > 128
  ) {
    return null
  }

  return {
    level,
    operationType,
    challengeId,
    allowedMethods: toComponentMethods(challenge.availableMethods),
  }
}

/**
 * 打开全局二次验证弹窗并等结果：成功返回一次性 step-up ticket（runtime 用它重放原请求）。
 * 返回 `null` = 取消 / 未通过 / 描述符不可用（不弹窗）→ 不重放（宁可失败提示，不做无票重放）。
 */
export function SingletonPromiseSensitiveVerify(meta: unknown): Promise<StepUpTicket | null> {
  const compStoreVerifyAuth = useStoreCompVerifyAuth()

  return sensitiveVerifyQueue.run(async () => {
    const descriptor = parseSensitiveChallenge(meta)

    if (descriptor === null || descriptor.allowedMethods.length === 0) {
      console.warn(
        '[sensitive] 40119 的 meta 缺 level/operationType/可用验证方式，无法发起二次验证',
        meta,
      )
      return null
    }

    const result = await compStoreVerifyAuth.onOpenVerifyAuthModal({
      mode: 'verify',
      // 敏感验证的可用方式由**安全身份**（purpose=security）供给，服务端 `getUserAvailableMethods`
      // 也只看 security 身份 —— 这里的 purpose 必须是 security，否则发码会打到登录身份上。
      purpose: WalnutAdminConstSysUserIdentityPurpose.SECURITY,
      allowedMethods: descriptor.allowedMethods,
      sensitive: {
        level: descriptor.level,
        operationType: descriptor.operationType,
        challengeId: descriptor.challengeId,
      },
    })

    // 一次性 ticket 是重放目标请求的唯一凭证；verified=true 但缺 ticket（协议漂移）时
    // 不重放（宁可失败提示，也不做无票重放）。
    if (
      result.verified &&
      typeof result.sensitiveTicket === 'string' &&
      result.sensitiveTicket !== ''
    ) {
      return {
        ticket: result.sensitiveTicket,
        ...(result.sensitiveTicketExpiresAt === undefined
          ? {}
          : { expiresAt: result.sensitiveTicketExpiresAt }),
      }
    }

    return null
  })
}
