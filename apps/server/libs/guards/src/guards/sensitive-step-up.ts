import type { ExecutionContext } from '@nestjs/common'
import type { SensitiveTicketFailureReason } from '@walnut-server/security/sensitive/sensitive-ticket'
import type {
  IWalnutAdminConstSecurityLevel,
  IWalnutAdminConstSecuritySensitiveType,
} from '@walnut-server/security/sensitive/sensitive.const'
import type { SecuritySensitiveService } from '@walnut-server/security/sensitive/sensitive.service'
import type { IWalnutAdminGuardReauthOperation } from '@walnut-server/security/sensitive/sensitive.type'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { getWalnutAdminCookie, getWalnutAdminDeviceId } from '@walnut-server/cookie'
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

/**
 * 守卫侧需要的最小 reauth 断言面（`AuthPasswordService.assertReauthTicket` 的结构子集）。
 * 用端口声明让 guards 单测直接注入桩，不把 AuthPasswordService 的完整依赖图带进本文件。
 */
export interface ISensitiveReauthTicketVerifier {
  assertReauthTicket: (
    userId: string,
    deviceId: string,
    sessionId: string,
    operation: IWalnutAdminGuardReauthOperation,
    token: string,
  ) => Promise<void>
}

/**
 * 仅显式声明 `reauthOperation` 的端点才传入：同一请求 body.reauthToken 中有效的一次性
 * reauth ticket 是 `X-Sign-Ticket` 的等价 sensitive proof（只验不消费）。
 */
export interface ISensitiveReauthEquivalence {
  operation: IWalnutAdminGuardReauthOperation
  verifier: ISensitiveReauthTicketVerifier
}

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
  /**
   * **只有显式声明 `reauthOperation` 的端点才传**：同一请求里有效的一次性 reauth ticket
   * 与 `X-Sign-Ticket` 等值（Round8）。缺省 / 校验失败 → 照常走 step-up，不放宽任何其他端点。
   */
  reauth?: ISensitiveReauthEquivalence
}

/**
 * 声明了 `reauthOperation` 的端点：body.reauthToken 有效的一次性 reauth ticket 视为
 * `X-Sign-Ticket` 等价 proof（只验不消费；deviceId 与 controller 同口径）。
 * 任何失败（缺失 / 过期 / 错操作 / 跨设备 / 存储异常）都返回 false 并照常回落 step-up，
 * 不把 reauth 异常抛成 40103，保持既有 40000 / 40119 响应语义。
 */
async function hasValidReauthProof(input: ISensitiveStepUpInput): Promise<boolean> {
  const { reauth, request, user } = input

  if (reauth === undefined) {
    return false
  }

  const body = request.body as { reauthToken?: unknown } | null | undefined
  const token = body?.reauthToken

  if (typeof token !== 'string' || token === '') {
    return false
  }

  try {
    await reauth.verifier.assertReauthTicket(
      user.userId,
      getWalnutAdminDeviceId(request) ?? '',
      user.sid ?? '',
      reauth.operation,
      token,
    )

    return true
  } catch {
    return false
  }
}

/**
 * 一次性高风险 step-up 统一判定：按服务端请求事实构造绑定并原子消费 `X-Sign-Ticket`，
 * 失败则签发新 challenge + 40119；旧 `sensitive_op:*` 不再读取。
 * Round8：仅当调用方传入 `reauth`（端点显式声明 `reauthOperation`）且 body.reauthToken
 * 有效时跳过 ticket step-up（不消费 ticket / 不签 challenge）；失效照常回落下面逻辑。
 */
export async function assertSensitiveTicket(input: ISensitiveStepUpInput): Promise<true> {
  const { context, request, user, level, operationType, sensitiveService } = input

  if (await hasValidReauthProof(input)) {
    return true
  }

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
