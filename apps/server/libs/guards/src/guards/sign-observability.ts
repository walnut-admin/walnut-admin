import type { AuthMetricsService } from '@walnut-server/observability'
import type { IWalnutAdminClientType } from '@walnut/contract'
import { Logger } from '@nestjs/common'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionInvalidSignature,
} from '@walnut-server/exceptions/business/auth'
import { parseSignV3Envelope, parseSignV3PreEnvelope } from '@walnut/sign-sdk/protocol'
import { parseSignV2Envelope } from '@walnut/utils/sign-raw'
import { readSignGuardHeader } from './sign-request-normalizer'

/**
 * 给异常打上受控的 Sign 指标原因（只用于观测分类；异常类型 / HTTP 码不变）。
 * 例：v1 越窗与 v2 越窗都抛 40112 / 40113 的历史语义不同，缺 aesKey 也抛 40113，
 * 仅凭异常类无法准确区分 `expired_or_time_window` 与 `missing_signing_material`。
 */
const signFailureReasons = new WeakMap<object, string>()

export function tagSignFailure<T extends Error>(error: T, reason: string): T {
  signFailureReasons.set(error, reason)
  return error
}

export function getSignFailureReason(error: unknown): string | undefined {
  return error instanceof Error ? signFailureReasons.get(error) : undefined
}

/**
 * SignGuard 观测面：拒绝摘要日志（不写 raw / 签名 / 密钥 / query 原值）、指标记录、
 * 失败 reason 归类。异常类型 / HTTP 码 / 验签结论都不在这里决定；`authMetrics` 可缺省
 * （观测旁路，不影响验签与放行）。`@Optional` 注入仍只在 guard 构造器上，本类只收已解析值。
 */
export class SignGuardObserver {
  constructor(
    private readonly logger: Logger,
    private readonly authMetrics?: AuthMetricsService,
  ) {}

  recordSuccess(version: string, clientType: IWalnutAdminClientType): void {
    this.authMetrics?.recordSignRequest({
      version,
      clientType,
      result: 'success',
      reason: 'ok',
    })
  }

  /** 验签前的版本 / 策略门直接拒绝：摘要日志 + `rejected` 指标（顺序与拆分前一致）。 */
  reject(
    req: IWalnutAdminExpressRequest,
    reason: string,
    version: string,
    clientType: IWalnutAdminClientType,
    path: string,
    native: boolean,
  ): void {
    this.logReject(req, reason, version, clientType, path, native)
    this.authMetrics?.recordSignRequest({
      version,
      clientType,
      result: 'rejected',
      reason,
    })
  }

  /**
   * 验签抛错后的受控 reason 归类 + 摘要日志 + 指标（只改观测分类，异常原样抛回给 guard）。
   * - v3：reason 取异常 `meta.reason`；越窗统一 `timestamp_out_of_window`；
   * - v1 / v2：优先 WeakMap 标记（如缺 aesKey → `missing_signing_material`），否则按异常类；
   *   40112 / 40113 的日志 reason 仍沿用历史统一归类。
   */
  recordFailure(
    req: IWalnutAdminExpressRequest,
    error: unknown,
    version: string,
    clientType: IWalnutAdminClientType,
    path: string,
    native: boolean,
  ): void {
    let reason: string
    if (version === '3') {
      // v3：受控 reason 来自异常 meta.reason（40125–40129 / 40113）；越窗统一时间窗原因。
      reason =
        this.readFailureReason(error) ??
        (error instanceof WalnutAdminExceptionExpiredSignature
          ? 'timestamp_out_of_window'
          : 'unknown')
      this.logReject(req, reason, version, clientType, path, native)
    } else {
      const taggedReason = getSignFailureReason(error)
      reason = taggedReason ?? 'unknown'
      if (error instanceof WalnutAdminExceptionExpiredSignature) {
        reason = taggedReason ?? 'expired_or_time_window'
        this.logReject(req, 'expired_or_time_window', version, clientType, path, native)
      } else if (error instanceof WalnutAdminExceptionInvalidSignature) {
        reason = taggedReason ?? 'invalid_signature'
        this.logReject(req, 'invalid_signature', version, clientType, path, native)
      }
    }
    this.authMetrics?.recordSignRequest({
      version,
      clientType,
      result: 'rejected',
      reason,
    })
  }

  /**
   * 40112 / 40113 按版本分类的结构化摘要日志（不写 raw / 签名 / 密钥 / query 原值；
   * endpoint 只打剥离前缀后的 path）。`reason=invalid_signature` 是所有 40112 的统一归类，
   * 细分原因仍在各自 error 日志里（v2 kid / body / nonce / version 等）。
   */
  private logReject(
    req: IWalnutAdminExpressRequest,
    reason: string,
    version: string | undefined,
    clientType: IWalnutAdminClientType,
    path: string,
    native: boolean,
  ): void {
    let kid = '-'
    const sign = readSignGuardHeader(req, 'x-sign')
    if (sign !== undefined) {
      if (version === '3') {
        const parsed = parseSignV3Envelope(sign) ?? parseSignV3PreEnvelope(sign)
        if (parsed !== null) kid = parsed.kid
      } else {
        const parsed = parseSignV2Envelope(sign)
        if (parsed !== null) kid = parsed.kid
      }
    }
    const endpoint = `${(req.method ?? 'GET').toUpperCase()} ${path === '' ? '/' : path}`
    this.logger.warn(
      `Sign guard reject: reason=${reason} version=${version ?? '1'} kid=${kid} ` +
        `client=${clientType} native=${native} endpoint=${endpoint}`,
    )
  }

  /** 从 WalnutAdmin 异常响应体读受控 `meta.reason`（仅用于 v3 指标 / 日志分类）。 */
  private readFailureReason(error: unknown): string | undefined {
    if (!(error instanceof Error)) return undefined
    const getResponse = (error as { getResponse?: () => unknown }).getResponse
    if (typeof getResponse !== 'function') return undefined
    try {
      const response = getResponse.call(error) as { meta?: { reason?: unknown } } | undefined
      return typeof response?.meta?.reason === 'string' ? response.meta.reason : undefined
    } catch {
      return undefined
    }
  }
}
