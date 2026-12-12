import type { Logger } from '@nestjs/common'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { MetricsService } from '@walnut-server/observability'
import type { Request, Response } from 'express'
import { Buffer } from 'node:buffer'
import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * `/internal/metrics` 的挂载时机契约（R3-B0）：必须在 `NestFactory.create()` 之后、
 * `app.listen()` 之前挂 raw Express 路由 —— 与 `/health/*` 探针同款，逃逸 Nest 的
 * 响应包装 / 异常过滤器 / guard 链；`app.init()` 后再挂会被兜底 404 先接住。
 *
 * 安全边界：默认关闭；启用时 token >= 32 字符（缺失不挂载）；Bearer 鉴权用
 * SHA-256 + timingSafeEqual；只允许 GET；所有响应 `Cache-Control: no-store`；
 * 公网由 nginx `/internal/` 404 隔离；**不打印 / 不返回 token**。
 * 采集说明与标签规则见 `apps/docs/src/zh-CN/content/backend/permissions/audit-metrics.md` §4.3.2。
 */

export const METRICS_PATH = '/internal/metrics'

/** 最短 token 长度（与 config validation 同一口径：32 字符 = 32 字节保守下限） */
export const METRICS_TOKEN_MIN_LENGTH = 32

export interface MetricsRouteOptions {
  /** 是否挂载（env `METRICS_ENABLED`） */
  enabled: boolean
  /** Bearer token（env `METRICS_TOKEN`）；只在启用时要求 */
  token: string | undefined
  /** 惰性取注册表：挂载时不解析 Nest 容器，请求到达时才执行 */
  metrics: () => MetricsService
  /**
   * scrape 前刷新外部指标（R3-B2 清理任务）：从 Redis 读 `AUTH:CLEANUP:*` 并 set Gauge。
   * 失败只记 warn，不阻断本次抓取（读 Redis 抖动不应让整个端点 500）。
   */
  beforeRender?: () => Promise<void>
  logger?: Pick<Logger, 'warn' | 'error'>
}

/** 挂载结果：true = 路由已注册；false = 未启用 / token 不合法（路由不存在） */
export function mountMetricsRoute(
  app: NestExpressApplication,
  options: MetricsRouteOptions,
): boolean {
  if (!options.enabled) return false

  const token = options.token?.trim()

  if (!isMetricsTokenConfigured(token)) {
    options.logger?.warn(
      `[Metrics] ${METRICS_PATH} not mounted: METRICS_TOKEN missing or shorter than ${METRICS_TOKEN_MIN_LENGTH} chars`,
    )
    return false
  }

  const instance = app.getHttpAdapter().getInstance() as RawExpressInstance

  instance.get(METRICS_PATH, async (req: Request, res: Response) => {
    try {
      await handleMetricsGet(req, res, token, options)
    } catch (error) {
      // 写响应失败 / 渲染异常：响应已经发过就静默；没发过则兜 500（不含异常消息）
      if (!res.headersSent) {
        options.logger?.error(
          `[Metrics] request failed: ${error instanceof Error ? error.message : String(error)}`,
        )
        res.status(500).set('Cache-Control', 'no-store').json({ error: 'metrics_unavailable' })
      }
    }
  })

  // 非 GET：405。Express 的 `get` 不会接住 POST，必须显式注册兜底（不进入渲染）。
  instance.all(METRICS_PATH, (_req: Request, res: Response) => {
    res
      .status(405)
      .set('Allow', 'GET')
      .set('Cache-Control', 'no-store')
      .json({ error: 'method_not_allowed' })
  })

  return true
}

/** token 是否达到可挂载的最低要求（未启用时不要求；启用时缺失 / 过短 = fail-closed） */
export function isMetricsTokenConfigured(token: string | undefined): token is string {
  return typeof token === 'string' && token.trim().length >= METRICS_TOKEN_MIN_LENGTH
}

/**
 * Bearer 校验：只认 `Bearer <token>`（scheme 大小写不敏感），比较 SHA-256 摘要。
 * 用摘要而不是原始串，是为了让 `timingSafeEqual` 的输入恒为 32 字节 —— 长度差异
 * 不会通过 `RangeError` / 提前返回泄露 token 长度。
 */
export function isBearerTokenValid(
  authorization: string | string[] | undefined,
  expectedToken: string,
): boolean {
  const header = Array.isArray(authorization) ? authorization[0] : authorization

  if (typeof header !== 'string') return false

  // 不用 `/^Bearer\s+(.+)$/`：两个可重叠量词会被 regexp 规则判为超线性回溯。
  // token 不允许含空白，直接 split 更可读。
  const parts = header.trim().split(/\s+/)
  if (parts.length < 2 || parts[0]?.toLowerCase() !== 'bearer') return false

  const presented = parts.slice(1).join(' ')
  if (presented === '') return false

  return timingSafeEqual(sha256(presented), sha256(expectedToken))
}

async function handleMetricsGet(
  req: Request,
  res: Response,
  token: string,
  options: MetricsRouteOptions,
): Promise<void> {
  if (!isBearerTokenValid(req.headers.authorization, token)) {
    res
      .status(401)
      .set('WWW-Authenticate', 'Bearer')
      .set('Cache-Control', 'no-store')
      .json({ error: 'unauthorized' })
    return
  }

  try {
    const metrics = options.metrics()

    if (options.beforeRender !== undefined) {
      try {
        await options.beforeRender()
      } catch (error) {
        // 外部指标（清理任务 Redis 记录）读取失败不影响本进程指标；
        // collector 内部已按任务隔离，这里只兜整体异常。
        options.logger?.warn(
          `[Metrics] beforeRender failed: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    const body = await metrics.render()

    res
      .status(200)
      .set('Content-Type', metrics.contentType)
      .set('Cache-Control', 'no-store')
      .send(body)
  } catch (error) {
    options.logger?.error(
      `[Metrics] render failed: ${error instanceof Error ? error.message : String(error)}`,
    )
    res.status(500).set('Cache-Control', 'no-store').json({ error: 'metrics_unavailable' })
  }
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

interface RawExpressInstance {
  get: (path: string, handler: (req: Request, res: Response) => unknown) => unknown
  all: (path: string, handler: (req: Request, res: Response) => unknown) => unknown
}
