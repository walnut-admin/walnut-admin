import type { IOtpType } from '@walnut-server/identity'
import type { IWalnutAdminClientType } from '@walnut/contract'
import type { IWalnutAdminSystemFailedLoginRiskCollector } from '../../../system.ports'
import { ExecutionContext, Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import {
  IWalnutAdminConstDecoratorLogAuthType,
  WalnutAdminConstDecoratorLogAuthMetadataKey,
  WalnutAdminConstDecoratorLogAuthType,
} from '@walnut-server/const/decorator/logAuth'
import { SharedIpService } from '@walnut-server/ip'
import { AuthMetricsService } from '@walnut-server/observability'
import { extractWalnutAdminRiskIdentifier } from '@walnut-server/utils'
import {
  ClientTypeBodyField,
  ClientTypeHeader,
  DefaultClientType,
  getRealmByClientType,
  isWalnutAdminClientType,
} from '@walnut/contract'
import isNil from 'lodash/isNil.js'
import { I18nContext } from 'nestjs-i18n'
import { WALNUT_ADMIN_SYSTEM_FAILED_LOGIN_RISK_COLLECTOR } from '../../../system.ports'
import { SysLogAuthRepoService } from '../repo/log.auth.repo.service'

/**
 * 认证请求体里本服务用到的两个窄形状（不再 import auth 的 OTP / opaque DTO）。
 * 只做类型断言，运行期零依赖。
 */
interface IAuthLogOtpVerifyPayload {
  type: IOtpType
}

interface IAuthLogOpaqueErrorPayload {
  clientError?: string
}

/**
 * Auth log type mapping for OTP (email/sms to log auth type)
 */
const OtpAuthLogTypeMap: Record<IOtpType, IWalnutAdminConstDecoratorLogAuthType> = {
  email: WalnutAdminConstDecoratorLogAuthType.OTP_EMAIL,
  sms: WalnutAdminConstDecoratorLogAuthType.OTP_PHONE,
}

function readString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) {
    return value
  }
  if (Array.isArray(value) && typeof value[0] === 'string' && value[0].length > 0) {
    return value[0]
  }
  return undefined
}

/**
 * 审计 clientType：成功登录优先取 AT payload 的 `ct`（服务端签发值）；匿名/失败
 * 才回落声明 header → body → 默认 admin-web（声明端与 RT 行/AT 可能不一致）。
 * 非法值不在这里抛错（审计是旁路写）：归一为默认端，登录入口的 40099 由 RealmGuard 执行。
 */
function resolveAuditClientType(request: IWalnutAdminExpressRequest): IWalnutAdminClientType {
  const user = request.user as { ct?: unknown } | false | undefined
  const tokenValue = typeof user === 'object' && user !== null ? user.ct : undefined

  if (isWalnutAdminClientType(tokenValue)) {
    return tokenValue
  }

  const headerValue = readString(request.headers?.[ClientTypeHeader])
  const body = request.body as Record<string, unknown> | undefined
  const bodyValue = readString(body?.[ClientTypeBodyField])
  const raw = headerValue ?? bodyValue

  return isWalnutAdminClientType(raw) ? raw : DefaultClientType
}

/**
 * 同一请求可能被 auth guard（失败）与 AuthLog interceptor（成功 / 失败 tap）各调一次
 * `recordAuth` —— 审计侧的历史行为保持不变；**指标每请求只计一次**，避免失败登录被
 * 双计成 2 次（R3-B0 的「不双计」口径）。WeakSet 不持有 request 引用，请求结束即可回收。
 */
const loginMetricRequests = new WeakSet<object>()

/**
 * handler 内 catch 业务失败、但仍正常返回（HTTP 200）的端点专用（OAuth 回调返回静态
 * 结果页、真实结果走 SSE）。interceptor 的 `tap.next` 只看「handler 是否正常返回」，
 * 否则会把这种失败记成 `result="success"`。
 *
 * 标记按 request 保存（失败是粘性的：后续同一请求的任何记录都按失败计），WeakMap 不持有
 * request 引用，请求结束即可回收。
 */
const forcedAuthLogFailures = new WeakMap<object, string>()

/**
 * SysLogAuthSharedService
 *
 * Provides shared auth log functionality for cross-module use.
 * Used by decorators and guards to insert auth logs.
 */
@Injectable()
export class SysLogAuthSharedService {
  private readonly logger = new Logger(SysLogAuthSharedService.name)

  constructor(
    private readonly reflector: Reflector,
    private readonly logAuthRepoService: SysLogAuthRepoService,
    private readonly sharedIpService: SharedIpService,
    @Inject(WALNUT_ADMIN_SYSTEM_FAILED_LOGIN_RISK_COLLECTOR)
    private readonly failedLoginRiskService: IWalnutAdminSystemFailedLoginRiskCollector,
    @Optional() private readonly authMetrics?: AuthMetricsService,
  ) {}

  /**
   * handler 在 catch 里吞掉业务失败（响应仍是 200 结果页）时调用：让随后到来的
   * `recordAuth({ success: true })`（interceptor 的 `tap.next`）按 failure 记账，
   * 指标与审计同时纠正。
   */
  markAuthLogFailure(request: IWalnutAdminExpressRequest, errI18nMsg: string): void {
    forcedAuthLogFailures.set(request, errI18nMsg)
  }

  /**
   * Get the actual auth log type
   * Handles dynamic type resolution for OTP (maps 'otp' to 'otp_email' or 'otp_phone')
   */
  private getPayloadAuthType(
    type: IWalnutAdminConstDecoratorLogAuthType,
    request: IWalnutAdminExpressRequest,
  ): IWalnutAdminConstDecoratorLogAuthType {
    if (type === WalnutAdminConstDecoratorLogAuthType.OTP) {
      const otpType = (request.body as IAuthLogOtpVerifyPayload).type
      return OtpAuthLogTypeMap[otpType]
    }
    return type
  }

  /**
   * Get raw error message for auth log
   * Handles OTP and Opaque errors
   */
  private getRawErrorMessage(
    type: IWalnutAdminConstDecoratorLogAuthType,
    request: IWalnutAdminExpressRequest,
  ) {
    if (type === WalnutAdminConstDecoratorLogAuthType.OTP) {
      const clientError = (request.body as IAuthLogOpaqueErrorPayload)?.clientError
      if (typeof clientError === 'string' && clientError !== '') {
        return `business.auth.opaque.${clientError}`
      }
    }
    return 'response.40103'
  }

  /**
   * Get auth log type from metadata
   */
  getAuthLogTypeFromMetadata(
    context: ExecutionContext,
  ): IWalnutAdminConstDecoratorLogAuthType | undefined {
    return this.reflector.getAllAndOverride<IWalnutAdminConstDecoratorLogAuthType>(
      WalnutAdminConstDecoratorLogAuthMetadataKey,
      [context.getHandler(), context.getClass()],
    )
  }

  /**
   * Record authentication attempt
   * Insert auth log and optionally collect failed login risk
   */
  async recordAuth(payload: {
    request: IWalnutAdminExpressRequest
    authType: IWalnutAdminConstDecoratorLogAuthType
    identifier: string
    deviceId: string
    success: boolean
    errI18nMsg?: string
    /** 见 ISystemFailedLoginRiskPayload；只有 auth guard 的凭据校验失败传 true */
    countTowardsIdentifierLock?: boolean
  }) {
    const { request, authType, identifier, deviceId, success, errI18nMsg } = payload
    const { countTowardsIdentifierLock } = payload

    // handler 已判定失败（OAuth callback 在 catch 里打标记）：即使 interceptor 按
    // 「handler 正常返回」传 success=true，本条也必须记成 failure。
    const forcedFailureMsg = forcedAuthLogFailures.get(request)
    const forcedByHandler = forcedFailureMsg !== undefined
    const effectiveSuccess = success && !forcedByHandler
    const effectiveErrI18nMsg = errI18nMsg ?? forcedFailureMsg

    const i18n = I18nContext.current()!
    const msg = String(
      effectiveSuccess
        ? i18n.t('response.20000')
        : i18n.t(effectiveErrI18nMsg ?? this.getRawErrorMessage(authType, request)),
    )

    const clientType = resolveAuditClientType(request)

    // R3-B0：登录尝试指标 —— method / realm / client_type / result 四个受控标签。
    // 放在地理查询与落库之前：geo 旁路（AK 缺失 / 上游 50302）或审计写失败都不应让
    // 指标丢样本；同一请求只计一次，先记录的失败会压住 interceptor 后到的 success。
    if (!loginMetricRequests.has(request)) {
      loginMetricRequests.add(request)
      this.authMetrics?.recordLoginAttempt({
        method: this.getPayloadAuthType(authType, request),
        realm: request.user?.realm ?? getRealmByClientType(clientType),
        clientType,
        success: effectiveSuccess,
      })
    }

    // 地理查询是审计的**装饰字段**，不是登录结果的一部分：失败返回 null，
    // 不阻断审计落库与失败风控（否则登录样本会静默归零）。
    let location: string | null = null
    try {
      location = await this.sharedIpService.getLocationFromBaidu(request.realIp)
    } catch (error) {
      this.logger.warn(
        `getLocationFromBaidu skipped for auth log (location=null): ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }

    await this.logAuthRepoService.create({
      ip: request.realIp,
      location,

      os: request.os,
      browser: request.browser,

      // B8（phase3-plan §4）：user_id 松引用列是 uuid，B7a 起 token 里的 userId 即
      // PG uuid —— 直传；匿名/登录失败请求为 null（Mongo 时代经
      // `new Types.ObjectId` 包装，phase2 4.15 定案松引用不再包装）
      userId: request.user?.userId ?? null,
      userName: !isNil(request.user?.userName) ? request.user.userName : null,
      identifier,

      deviceId,

      // 端维度进审计（调用方未声明时按 admin-web）。（复审）：realm **不能**从声明的 clientType 推导 —— observe 模式下
      // admin 用户从 miniapp 入口登录时，AT/会话仍是 admin realm，审计却会写成 app。
      // 成功登录优先取已签出的 AT payload（服务端权威值），匿名/失败请求才按声明推导。
      clientType,
      realm: request.user?.realm ?? getRealmByClientType(clientType),

      success: effectiveSuccess,
      msg,

      type: this.getPayloadAuthType(authType, request),
    })

    // Collect failed login risk only for failed authentication.
    // handler 内已显式采集过（OAuth catch 的 fire-and-forget）时不再重复采集。
    if (!effectiveSuccess && !forcedByHandler) {
      // REV-ARCH-16：失败采集与 RiskGuard 查询共用同一 identifier 命名空间 —— 优先用
      // body 提取（Google 得 `google:<sub>`，不落原始 credential），无字段时回落调用方 identifier。
      const riskIdentifier = extractWalnutAdminRiskIdentifier(request.body) ?? identifier
      await this.failedLoginRiskService.collect({
        deviceId,
        identifier: riskIdentifier,
        ip: request.realIp,
        reason: msg,
        loginType: authType,
        countTowardsIdentifierLock,
      })
    }
  }
}
