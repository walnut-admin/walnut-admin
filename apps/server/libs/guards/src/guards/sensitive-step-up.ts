import type { ExecutionContext } from '@nestjs/common'
import type { SensitiveTicketFailureReason } from '@walnut-server/security/sensitive/sensitive-ticket'
import type {
  IWalnutAdminConstSecurityLevel,
  IWalnutAdminConstSecuritySensitiveType,
} from '@walnut-server/security/sensitive/sensitive.const'
import type { SecuritySensitiveService } from '@walnut-server/security/sensitive/sensitive.service'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { getWalnutAdminCookie } from '@walnut-server/cookie'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionSensitiveVerificationFailed,
} from '@walnut-server/exceptions/business/auth'
import {
  hashSensitiveRequestBody,
  hashSensitiveResource,
  readSensitiveTicketHeader,
  resolveSensitiveAction,
} from '@walnut-server/security/sensitive/sensitive-ticket'
import { getOperationStrategy } from '@walnut-server/security/sensitive/sensitive.config'
import { resolveGuardDeviceId } from './device-id'

export interface ISensitiveStepUpInput {
  context: ExecutionContext
  request: IWalnutAdminExpressRequest
  user: IWalnutAdminAccessTokenPayload
  level: IWalnutAdminConstSecurityLevel
  operationType: IWalnutAdminConstSecuritySensitiveType
  sensitiveService: SecuritySensitiveService
  /**
   * 40119 即将抛出前的回调（目标保护守卫用它先写「step-up-required」失败审计）。
   * 在可用验证方式探测之前调用，保证即使随后 40000 不留审计空窗。
   */
  onChallengeRequired?: (reason: SensitiveTicketFailureReason) => void
}

/**
 * 一次性高风险 step-up 统一判定：按服务端请求事实构造绑定，消费 `X-Sign-Ticket`（Lua 原子
 * GET+DEL+墓碑 + 全字段核对）；无票 / 失败则签发新 challenge 并抛 40119（带 reason）。
 * 旧 `sensitive_op:*` 15 分钟授权不再读取，遗留键不放行。
 */
export async function assertSensitiveTicket(input: ISensitiveStepUpInput): Promise<true> {
  const { context, request, user, level, operationType, sensitiveService } = input

  // 设备身份走统一 helper：签名 cookie 优先；已登录非浏览器端从 x-device-id 回落；
  // 回退保留旧 cookie 读取以兼容最小单测桩。
  const deviceId =
    resolveGuardDeviceId(request) ??
    getWalnutAdminCookie(request, WalnutAdminConstCookieKeys.DEVICE_ID)

  const fallbackAction = `${context.getClass().name}.${context.getHandler().name}`
  const binding = {
    userId: user.userId,
    deviceId: deviceId ?? '',
    sid: user.sid ?? '',
    realm: user.realm ?? request.auth?.subject?.realm ?? 'admin',
    action: resolveSensitiveAction(
      {
        ...(request.method === undefined ? {} : { method: request.method }),
        ...(request.path === undefined ? {} : { path: request.path }),
        ...(request.route === undefined ? {} : { route: request.route }),
      },
      fallbackAction,
    ),
    resourceHash: hashSensitiveResource({
      ...(request.params === undefined ? {} : { params: request.params }),
      ...(request.query === undefined ? {} : { query: request.query }),
    }),
    bodyHash: hashSensitiveRequestBody(request.body),
  }

  const ticket = readSensitiveTicketHeader(request.headers)
  const consumed = await sensitiveService.consumeTicket(ticket, binding, { level, operationType })
  if (consumed.ok) return true

  input.onChallengeRequired?.(consumed.reason)

  const strategy = getOperationStrategy(level, operationType)
  const availableMethods = await sensitiveService.getUserAvailableMethods(
    user.userId,
    strategy.supportedMethods,
  )

  if (availableMethods.length === 0) {
    throw new WalnutAdminExceptionBadRequest({
      errMsg: 'business.auth.noVerifyMethodAvailable',
    })
  }

  const challenge = await sensitiveService.issueChallenge({
    ...binding,
    level,
    operationType,
  })

  throw new WalnutAdminExceptionSensitiveVerificationFailed({
    meta: {
      needsVerification: true,
      level,
      operationType,
      availableMethods,
      preferredMethod: availableMethods[0],
      challengeId: challenge.challengeId,
      challengeExpiresAt: challenge.expiresAt,
      reason: consumed.reason,
    },
  })
}

/** 40119 之前若用户未登录：维持旧语义（40101）。 */
export function assertSensitiveUser(
  user: IWalnutAdminAccessTokenPayload | null | undefined,
): asserts user is IWalnutAdminAccessTokenPayload {
  if (user === null || user === undefined) {
    throw new WalnutAdminExceptionAccessTokenExpired()
  }
}
