import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common'
import type { Observable } from 'rxjs'
import { Buffer } from 'node:buffer'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Reflector } from '@nestjs/core'
import { getProcessEnv } from '@walnut-server/const/app/env'
import { WalnutAdminConstDecoratorFreeResponseMetadataKey } from '@walnut-server/const/decorator/response'
import { AuthMetricsService } from '@walnut-server/observability'
import { digestLogIdentifier } from '@walnut-server/utils'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { ResponseHeaders } from '@walnut/contract/response-sign'
import { splitPathAndQuery, stripApiPrefix } from '@walnut/utils/sign-raw'
import {
  deriveResponseSignKey,
  findResponseSignTargetId,
  isResponseSignEnabled,
  isResponseSignTargetPath,
  readResponseSignV2Context,
  signResponseBody,
} from './response-sign'

/** 挂在 express request 上的 sign-v2 上下文由 SignGuard v2 写入（见 response-sign.ts 的类型注解）。 */
interface RequestWithSignV2 extends IWalnutAdminExpressRequest {
  walnutSignV2?: unknown
}

interface JsonResponseLike {
  statusCode?: number
  json?: (body: unknown) => unknown
  setHeader?: (name: string, value: string) => unknown
}

/** 本请求已安装发送点 hook + 计划（每响应一个；装饰在 response 对象上，不进全局状态）。 */
const RESPONSE_SIGN_PLAN = Symbol('WALNUT_RESPONSE_SIGN_PLAN')
const RESPONSE_SIGN_HOOKED = Symbol('WALNUT_RESPONSE_SIGN_HOOKED')

interface ResponseSignPlan {
  readonly key: Buffer
  readonly kid: string
  readonly requestNonce: string
  readonly method: string
  readonly path: string
}

function isSuccessResponseEnvelope(body: unknown): boolean {
  if (body === null || typeof body !== 'object') return false
  return (body as { code?: unknown }).code === WalnutAdminConstAppResponseCode.SUCCESS
}

/**
 * 高价值响应签名拦截器（`X-Response-Sign`）：发送点对最终 wire 文本签名（绑定请求 nonce + status）。
 * 注册在全局 APP_INTERCEPTOR 列表**最前**（响应 map 链最后）；不改成功壳 / 字段加密，改为 patch
 * 本请求的 `res.json`，在发送瞬间对 `JSON.stringify(body)`（= express `res.json` 默认同字节）取 hash。
 * 因此 `@EncryptResponse` 之后才签；错误壳 / 非 2xx / @FreeResponse / SSE / 文件均不签。
 * 只签 `dual-factor` 或 `session-key`（v3 请求）且命中白名单的成功信封 + 2xx 响应；v3 响应 kid
 * 取 `e<epoch>`（不是请求的 `sk1-…`）。不记录 body / key / 签名。
 * LINK: apps/docs/.../request-signing-hardening-plan.md §3.3.5 · ADR 0055 §4.5
 */
@Injectable()
export class WalnutAdminInterceptorResponseSign implements NestInterceptor {
  private readonly logger = new Logger(WalnutAdminInterceptorResponseSign.name)

  constructor(
    private readonly reflector: Reflector,
    private readonly configService: ConfigService,
    @Optional() private readonly authMetrics?: AuthMetricsService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle()

    if (!isResponseSignEnabled(getProcessEnv())) return next.handle()

    const http = context.switchToHttp()
    const request = http.getRequest<RequestWithSignV2>()
    const response = http.getResponse<JsonResponseLike>()

    // 只签已登录签名请求：v2 dual-factor 或 v3 session-key（kResp 需要 sessionKey hash；
    // single-factor / v1 无 kResp）。v3 上下文的 kid 已是响应 kid `e<epoch>`。
    const signV2 = readResponseSignV2Context(request)
    if (signV2 === null || signV2.sessionKeyHash === null) {
      this.authMetrics?.recordSignResponse('skipped')
      return next.handle()
    }

    // @FreeResponse（CAP / OAuth 回调 / SSE 等）：显式不签，即使路径命中扩展白名单也不签。
    const freeResponse = this.reflector.getAllAndOverride<boolean>(
      WalnutAdminConstDecoratorFreeResponseMetadataKey.FREE_RESPONSE,
      [context.getHandler(), context.getClass()],
    )
    if (freeResponse === true) {
      this.authMetrics?.recordSignResponse('skipped')
      return next.handle()
    }

    const method = (request.method ?? 'GET').toUpperCase()
    const businessPath = this.resolveBusinessPath(request)
    if (!isResponseSignTargetPath(method, businessPath, getProcessEnv())) {
      this.authMetrics?.recordSignResponse('skipped')
      return next.handle()
    }

    const requestNonce = signV2.nonce ?? this.readNonceHeader(request)
    if (requestNonce === undefined || requestNonce === '') {
      // v2 验签成功的请求必然带 X-Nonce；缺失说明上下文不完整 → 不签（客户端会 fail-closed）。
      this.logger.warn(
        `Response signing skipped: missing request nonce (${method} ${businessPath})`,
      )
      this.authMetrics?.recordSignResponse('skipped')
      return next.handle()
    }

    let key: Buffer
    try {
      key = deriveResponseSignKey({
        authSessionKeyHash: signV2.sessionKeyHash,
        aesKey: signV2.aesKey,
        epoch: signV2.epoch,
      })
    } catch {
      this.logger.error(`Response signing key derivation failed (${method} ${businessPath})`)
      this.authMetrics?.recordSignResponse('error')
      return next.handle()
    }

    this.installSendHook(
      response,
      {
        key,
        kid: signV2.kid,
        requestNonce,
        method,
        path: businessPath,
      },
      findResponseSignTargetId(method, businessPath, getProcessEnv()),
    )

    return next.handle()
  }

  private readNonceHeader(request: RequestWithSignV2): string | undefined {
    const value = request.headers?.['x-nonce']
    if (typeof value === 'string' && value !== '') return value
    if (Array.isArray(value)) {
      const first = value.find((item): item is string => typeof item === 'string' && item !== '')
      return first
    }
    return undefined
  }

  /** 业务路径：剥 `/{APP_API_PREFIX}/v{APP_API_VERSION}` 前缀与 query。 */
  private resolveBusinessPath(request: RequestWithSignV2): string {
    const rawPath = request.path ?? request.url ?? '/'
    const { path } = splitPathAndQuery(rawPath)
    const prefix = this.configService.get<string>('app.api.prefix') ?? ''
    const version = this.configService.get<string | number>('app.api.version') ?? ''

    if (prefix === '' || version === '') return path || '/'
    const stripped = stripApiPrefix(path, String(prefix), String(version))
    return stripped || '/'
  }

  /**
   * 在响应对象上安装「发送点签名」：包一层 `res.json`，在实际写出的 body 文本上计算 hash / HMAC。
   * 幂等（同一响应只包一次）；`statusCode` / `body` 都取发送瞬间的值（Nest 先 status 再 json）。
   */
  private installSendHook(
    response: JsonResponseLike,
    plan: ResponseSignPlan,
    ruleId: string | undefined,
  ): void {
    const res = response as JsonResponseLike & Record<symbol, unknown>
    if (res[RESPONSE_SIGN_HOOKED] === true) return
    res[RESPONSE_SIGN_HOOKED] = true
    res[RESPONSE_SIGN_PLAN] = plan

    const originalJson = res.json
    if (typeof originalJson !== 'function') return

    const logger = this.logger
    const authMetrics = this.authMetrics
    res.json = (body: unknown): unknown => {
      let outcome: 'signed' | 'skipped' | 'error' | null = null
      try {
        const statusCode = typeof res.statusCode === 'number' ? res.statusCode : 200
        if (statusCode >= 200 && statusCode < 300 && isSuccessResponseEnvelope(body)) {
          const bodyText = JSON.stringify(body)
          if (typeof bodyText === 'string') {
            const header = signResponseBody({
              key: plan.key,
              kid: plan.kid,
              requestNonce: plan.requestNonce,
              status: statusCode,
              bodyText,
            })
            res.setHeader?.(ResponseHeaders.RESPONSE_SIGN, header)
            // 带签敏感响应不得被浏览器 / 代理缓存（缓存会重放旧 nonce / 旧字节，脱离本次请求绑定）。
            res.setHeader?.('Cache-Control', 'no-store')
            logger.debug(
              `Response signed: ${plan.method} ${digestLogIdentifier(plan.path)} kid=${plan.kid} ` +
                `rule=${ruleId ?? 'unknown'} bytes=${Buffer.byteLength(bodyText, 'utf8')}`,
            )
            outcome = 'signed'
          } else {
            outcome = 'skipped'
          }
        } else {
          // 非 2xx / 错误壳 / 非成功信封：不签，仅计入 skipped 观测。
          outcome = 'skipped'
        }
        // 非 2xx / 错误壳 / 非成功信封：不签、不删已有头（正常路径本来也没有）。
      } catch (error) {
        // 发送点绝不因签名失败阻断业务响应；客户端会因缺头 / 错头 fail-closed。
        logger.error(
          `Response signing failed: ${plan.method} ${digestLogIdentifier(plan.path)} kid=${plan.kid}`,
          error instanceof Error ? error.message : undefined,
        )
        outcome = 'error'
      }
      try {
        const result = originalJson.call(res, body)
        if (outcome !== null) authMetrics?.recordSignResponse(outcome)
        return result
      } catch (error) {
        // 真正写出失败也计入 error；签名阶段的 error 已记过则不重复计数。
        if (outcome !== 'error') authMetrics?.recordSignResponse('error')
        throw error
      }
    }
  }
}
