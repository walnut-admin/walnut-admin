import type { AuthMetricsService } from '@walnut-server/observability'
import type { IWalnutAdminClientType } from '@walnut/contract'
import { Logger } from '@nestjs/common'
import { WalnutAdminExceptionExpiredSignature } from '@walnut-server/exceptions/business/auth'
import { parseSignV3Envelope, parseSignV3PreEnvelope } from '@walnut/sign-sdk/protocol'
import { readSignGuardHeader } from './sign-request-normalizer'

/**
 * SignGuard 观测面（请求签 v3-only）：拒绝摘要日志（不写 raw / 签名 / 密钥 / query 原值）、
 * 指标记录、失败 reason 归类。异常类型 / HTTP 码 / 验签结论都不在这里决定；`authMetrics` 可缺省
 * （观测旁路，不影响验签与放行）。`@Optional` 注入仍只在 guard 构造器上，本类只收已解析值。
 * 失败 reason 取受控 `meta.reason`；越窗统一 `timestamp_out_of_window`。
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

  /** 验签抛错后的受控 reason 归类 + 摘要日志 + 指标（只改观测分类，异常原样抛回给 guard）。 */
  recordFailure(
    req: IWalnutAdminExpressRequest,
    error: unknown,
    version: string,
    clientType: IWalnutAdminClientType,
    path: string,
    native: boolean,
  ): void {
    const reason =
      this.readFailureReason(error) ??
      (error instanceof WalnutAdminExceptionExpiredSignature
        ? 'timestamp_out_of_window'
        : 'unknown')
    this.logReject(req, reason, version, clientType, path, native)
    this.authMetrics?.recordSignRequest({
      version,
      clientType,
      result: 'rejected',
      reason,
    })
  }

  /**
   * 40112 / 40113 与 v3 失败的结构化摘要日志（不写 raw / 签名 / 密钥 / query 原值；
   * endpoint 只打剥离前缀后的 path）。`kid` 取 v3 / v3-pre 信封（无法解析为 `-`）。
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
      const parsed = parseSignV3Envelope(sign) ?? parseSignV3PreEnvelope(sign)
      if (parsed !== null) kid = parsed.kid
    }
    const endpoint = `${(req.method ?? 'GET').toUpperCase()} ${path === '' ? '/' : path}`
    this.logger.warn(
      `Sign guard reject: reason=${reason} version=${version ?? '-'} kid=${kid} ` +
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
