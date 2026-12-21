import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common'
import type { Observable } from 'rxjs'
import type { ResponseSignSessionRequestContext } from './response-sign'
import type { ResponseSignRuntimePolicy } from './response-sign.policy'
import { Buffer } from 'node:buffer'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Reflector } from '@nestjs/core'
import { PolicyCenterService } from '@walnut-server/auth'
import { AppTechCacheSignService } from '@walnut-server/cache'
import { WalnutAdminConstDecoratorFreeResponseMetadataKey } from '@walnut-server/const/decorator/response'
import { getWalnutAdminDeviceId } from '@walnut-server/cookie'
import { AuthMetricsService } from '@walnut-server/observability'
import { digestLogIdentifier } from '@walnut-server/utils'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import {
  isResponseSignAnonymousRequired,
  isResponseSignSignFreeRequired,
  ResponseHeaders,
} from '@walnut/contract/response-sign'
import { splitPathAndQuery, stripApiPrefix } from '@walnut/utils/sign-raw'
import { resolveSignDeviceSource } from '../../guards/sign-device-source'
import {
  deriveResponseSignDeviceKey,
  deriveResponseSignKey,
  isSignableErrorShell,
  readResponseSignPreAuthDeviceContext,
  readResponseSignSessionContext,
  signResponseBodyV3,
} from './response-sign'
import { resolveResponseSignTarget } from './response-sign.policy'
import { ResponseSignPolicyService } from './response-sign.policy.service'

export { ResponseSignPolicyService } from './response-sign.policy.service'

/** 挂在 express request 上的 sign 上下文（SignGuard v3 / v3-pre 写入，见 response-sign.ts 的类型注解）。 */
interface RequestWithSign extends IWalnutAdminExpressRequest {
  walnutSignV2?: unknown
  walnutSignV3Pre?: unknown
}

interface JsonResponseLike {
  statusCode?: number
  json?: (body: unknown) => unknown
  setHeader?: (name: string, value: string) => unknown
}

/** 本请求已安装发送点 hook + 计划（每响应一个；装饰在 response 对象上，不进全局状态）。 */
const RESPONSE_SIGN_PLAN = Symbol('WALNUT_RESPONSE_SIGN_PLAN')
const RESPONSE_SIGN_HOOKED = Symbol('WALNUT_RESPONSE_SIGN_HOOKED')

/** 响应签 v3 的 epoch 长度（12 小时，与服务端 kid / 客户端 epoch 同源）。 */
const RESPONSE_SIGN_EPOCH_MS = 12 * 60 * 60 * 1000

function currentResponseSignEpoch(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / RESPONSE_SIGN_EPOCH_MS)
}

interface ResponseSignPlan {
  readonly key: Buffer
  readonly kid: string
  readonly requestNonce: string
  readonly method: string
  readonly path: string
  /** R2：允许 4xxxx 安全错误壳被签（仅会话 v3 上下文 + policy.errorShell）。 */
  readonly allowErrorShell: boolean
  readonly ruleId: string | undefined
}

type PlanResolution =
  | { readonly plan: ResponseSignPlan }
  | { readonly plan: null; readonly error?: boolean }

function isSuccessResponseEnvelope(body: unknown): boolean {
  if (body === null || typeof body !== 'object') return false
  return (body as { code?: unknown }).code === WalnutAdminConstAppResponseCode.SUCCESS
}

/**
 * 高价值响应签名拦截器（`X-Response-Sign`，**v3-only**）：发送点对最终 wire 文本签
 * `v3.<e-kid>.<hmac>`（raw 绑定 METHOD + 归一化业务 path + request nonce + status + bodyHash）。
 * 没有版本协商 / 模式开关：会话 v3（`sk1-`）成功响应按共享白名单恒签，`policy.extraPaths` 只追加；
 * 匿名 / sign-free / errorShell 是 Policy Center 的非模式扩展（显式白名单 + 安全闸），不能关闭 v3。
 * 发送点 patch `res.json`（字段加密之后），不落 body / key / 签名；签不上永不阻断业务。
 * LINK: apps/docs/src/zh-CN/content/shared/sign.md §1.3 · ADR 0055
 */
@Injectable()
export class WalnutAdminInterceptorResponseSign implements NestInterceptor {
  private readonly logger = new Logger(WalnutAdminInterceptorResponseSign.name)
  private readonly policy: ResponseSignPolicyService

  constructor(
    private readonly reflector: Reflector,
    private readonly configService: ConfigService,
    @Optional() private readonly authMetrics?: AuthMetricsService,
    @Optional() policyCenter?: PolicyCenterService,
    @Optional() private readonly cacheSignService?: AppTechCacheSignService,
  ) {
    this.policy = new ResponseSignPolicyService(policyCenter)
  }

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    if (context.getType() !== 'http') return next.handle()

    const http = context.switchToHttp()
    const request = http.getRequest<RequestWithSign>()
    const response = http.getResponse<JsonResponseLike>()

    // @FreeResponse（CAP / OAuth 回调 / SSE 等）：显式不签，即使路径命中白名单 / extraPaths / sign-free 表。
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

    let resolution: PlanResolution
    try {
      resolution = await this.resolvePlan(request, method, businessPath)
    } catch (error) {
      // 策略读 / 设备解析 / 派生异常绝不阻断业务响应；失败即不签（客户端白名单会 fail-closed）。
      this.logger.error(
        `Response signing plan resolution failed (${method} ${digestLogIdentifier(businessPath)})`,
        error instanceof Error ? error.message : undefined,
      )
      this.authMetrics?.recordSignResponse('error')
      return next.handle()
    }

    if (resolution.plan === null) {
      if (resolution.error !== true) this.authMetrics?.recordSignResponse('skipped')
      return next.handle()
    }

    this.installSendHook(response, resolution.plan)
    return next.handle()
  }

  /**
   * 解析本次请求的签名计划（v3 / 不签）：
   * - 会话 v3 上下文（`sk1-`）→ 共享白名单或 policy.extraPaths 命中即签 kResp；
   * - 无会话上下文 → 仅 policy.anonymous / policy.signFree + 显式设备白名单 → kRespDevice（v3-pre）。
   */
  private async resolvePlan(
    request: RequestWithSign,
    method: string,
    businessPath: string,
  ): Promise<PlanResolution> {
    const policy: ResponseSignRuntimePolicy = await this.policy.getSnapshot()
    const sessionContext = readResponseSignSessionContext(request)

    if (sessionContext !== null) {
      const target = resolveResponseSignTarget(method, businessPath, policy.extraPaths)
      if (target === undefined) return { plan: null }
      return this.buildSessionPlan({
        context: sessionContext,
        request,
        method,
        businessPath,
        allowErrorShell: policy.errorShell,
        ruleId: target.ruleId,
      })
    }

    return this.resolveDevicePlan(request, method, businessPath, policy)
  }

  /** R4：v3-pre（匿名 / MFA-pending）与 sign-free 的设备绑定响应签（仅成功响应；不签错误壳）。 */
  private async resolveDevicePlan(
    request: RequestWithSign,
    method: string,
    businessPath: string,
    policy: ResponseSignRuntimePolicy,
  ): Promise<PlanResolution> {
    if (policy.anonymous && isResponseSignAnonymousRequired(method, businessPath)) {
      // v3-pre（`v3.pk1-…`，已验签 context 只带 deviceId + nonce）：aesKey 取设备缓存。
      // 已登录会话（sk1）走 buildSessionPlan（kResp）；这里只处理无 sessionKey 的 v3-pre 上下文。
      const preAuth = readResponseSignPreAuthDeviceContext(request)
      if (preAuth !== null) {
        try {
          const aesKey = await this.cacheSignService?.getAesKeyCache(preAuth.deviceId)
          if (typeof aesKey === 'string' && aesKey !== '') {
            const epoch = currentResponseSignEpoch()
            const key = deriveResponseSignDeviceKey({ aesKey, epoch })
            return {
              plan: {
                key,
                kid: `e${epoch}`,
                requestNonce: preAuth.nonce,
                method,
                path: businessPath,
                allowErrorShell: false,
                ruleId: 'device:anonymous',
              },
            }
          }
        } catch {
          // 缓存读失败 → 不签（客户端 fail-closed）；不抛。
        }
      }
      return { plan: null }
    }

    if (policy.signFree && isResponseSignSignFreeRequired(method, businessPath)) {
      const material = await this.resolveSignFreeDeviceMaterial(request)
      if (material === null) return { plan: null }
      try {
        const epoch = currentResponseSignEpoch()
        const key = deriveResponseSignDeviceKey({ aesKey: material.aesKey, epoch })
        return {
          plan: {
            key,
            kid: `e${epoch}`,
            requestNonce: material.nonce,
            method,
            path: businessPath,
            allowErrorShell: false,
            ruleId: 'device:sign-free',
          },
        }
      } catch {
        this.logger.error(
          `Response signing device key derivation failed (${method} ${digestLogIdentifier(businessPath)})`,
        )
        return { plan: null, error: true }
      }
    }

    return { plan: null }
  }

  /**
   * sign-free 设备材料：`resolveSignDeviceSource`（cookie 只认签名 cookie / native 绑定 AT）优先；
   * refresh / signout 是 AT-less 的 Public 入口，native 端没有 req.user → 回落
   * `getWalnutAdminDeviceId`（与这些端点 controller 自己的 `@WalnutAdminDecoratorDeviceId()` 同源：
   * 浏览器只认签名 cookie、原生端 `x-device-id`）。只用来定位 aesKey 缓存，不新增身份信任。
   */
  private async resolveSignFreeDeviceMaterial(
    request: RequestWithSign,
  ): Promise<{ aesKey: string; nonce: string } | null> {
    const nonce = this.readNonceHeader(request)
    if (nonce === undefined || nonce === '') return null

    let deviceId: string | undefined
    const resolved = resolveSignDeviceSource(request)
    if (resolved.ok) {
      deviceId = resolved.deviceId
    } else {
      deviceId = getWalnutAdminDeviceId(request)
    }
    if (deviceId === undefined || deviceId === '') return null

    try {
      const aesKey = await this.cacheSignService?.getAesKeyCache(deviceId)
      if (typeof aesKey === 'string' && aesKey !== '') return { aesKey, nonce }
    } catch {
      // 缓存读失败 → 不签；不抛。
    }
    return null
  }

  private buildSessionPlan(input: {
    context: ResponseSignSessionRequestContext
    request: RequestWithSign
    method: string
    businessPath: string
    allowErrorShell: boolean
    ruleId: string | undefined
  }): PlanResolution {
    const { context, request, method, businessPath } = input
    const requestNonce = context.nonce ?? this.readNonceHeader(request)
    if (requestNonce === undefined || requestNonce === '') {
      // v3 验签成功的请求必然带 X-Nonce；缺失说明上下文不完整 → 不签（客户端会 fail-closed）。
      this.logger.warn(
        `Response signing skipped: missing request nonce (${method} ${digestLogIdentifier(businessPath)})`,
      )
      return { plan: null }
    }

    if (context.sessionKeyHash === null || context.sessionKeyHash.length === 0) {
      return { plan: null }
    }

    let key: Buffer
    try {
      key = deriveResponseSignKey({
        authSessionKeyHash: context.sessionKeyHash,
        aesKey: context.aesKey,
        epoch: context.epoch,
      })
    } catch {
      this.logger.error(
        `Response signing key derivation failed (${method} ${digestLogIdentifier(businessPath)})`,
      )
      return { plan: null, error: true }
    }

    return {
      plan: {
        key,
        kid: context.kid,
        requestNonce,
        method,
        path: businessPath,
        allowErrorShell: input.allowErrorShell,
        ruleId: input.ruleId,
      },
    }
  }

  private readNonceHeader(request: RequestWithSign): string | undefined {
    const value = request.headers?.['x-nonce']
    if (typeof value === 'string' && value !== '') return value
    if (Array.isArray(value)) {
      const first = value.find((item): item is string => typeof item === 'string' && item !== '')
      return first
    }
    return undefined
  }

  /** 业务路径：剥 `/{APP_API_PREFIX}/v{APP_API_VERSION}` 前缀与 query。 */
  private resolveBusinessPath(request: RequestWithSign): string {
    const rawPath = request.path ?? request.url ?? '/'
    const { path } = splitPathAndQuery(rawPath)
    const prefix = this.configService.get<string>('app.api.prefix') ?? ''
    const version = this.configService.get<string | number>('app.api.version') ?? ''

    if (prefix === '' || version === '') return path || '/'
    const stripped = stripApiPrefix(path, String(prefix), String(version))
    return stripped || '/'
  }

  /**
   * 发送点签名：包一层 `res.json`（幂等），取发送瞬间的 status / 最终 body 文本算 hash / HMAC。
   * 可签：2xx 成功信封；HTTP 200 + allowErrorShell + 4xxxx 安全壳。其余不签、不改 body/status。
   */
  private installSendHook(response: JsonResponseLike, plan: ResponseSignPlan): void {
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
        const success = statusCode >= 200 && statusCode < 300 && isSuccessResponseEnvelope(body)
        const errorShell = statusCode === 200 && plan.allowErrorShell && isSignableErrorShell(body)
        if (success || errorShell) {
          const bodyText = JSON.stringify(body)
          if (typeof bodyText === 'string') {
            const header = signResponseBodyV3({
              key: plan.key,
              kid: plan.kid,
              method: plan.method,
              path: plan.path,
              requestNonce: plan.requestNonce,
              status: statusCode,
              bodyText,
            })
            res.setHeader?.(ResponseHeaders.RESPONSE_SIGN, header)
            // 带签敏感响应不得被浏览器 / 代理缓存（缓存会重放旧 nonce / 旧字节，脱离本次请求绑定）。
            res.setHeader?.('Cache-Control', 'no-store')
            logger.debug(
              `Response signed: ${plan.method} ${digestLogIdentifier(plan.path)} version=v3 ` +
                `kind=${errorShell ? 'error-shell' : 'success'} kid=${plan.kid} ` +
                `rule=${plan.ruleId ?? 'unknown'} bytes=${Buffer.byteLength(bodyText, 'utf8')}`,
            )
            outcome = 'signed'
          } else {
            outcome = 'skipped'
          }
        } else {
          // 非 2xx / 5xxxx / 不安全错误壳 / 非成功信封：不签，仅计入 skipped 观测。
          outcome = 'skipped'
        }
      } catch (error) {
        // 发送点绝不因签名失败阻断业务响应；客户端会因缺头 / 错头 fail-closed。
        logger.error(
          `Response signing failed: ${plan.method} ${digestLogIdentifier(plan.path)} ` +
            `version=v3 kid=${plan.kid}`,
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
