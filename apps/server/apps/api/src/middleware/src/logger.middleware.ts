import type { NextFunction } from 'express'
import { Injectable, Logger, NestMiddleware } from '@nestjs/common'
import { LoggerContextService } from '@walnut-server/als'
import { SharedBLPathService } from '@walnut-server/blpath'
import { maskRequestSensitiveFields } from '@walnut-server/utils/mask'
import { RequestHeaders } from '@walnut/contract/http'

/**
 * 日志 url 只取 path：query 可能带 `access_token` / `code` / `state`，任何环境都不落盘。
 * `req.path` 是 Express 提供的无 query 版本；非 Express 桩（测试 / 反代）缺 path 时，
 * 回退到 `originalUrl` 并手动剥掉 `?` 之后的部分。
 */
function toLogUrl(req: IWalnutAdminExpressRequest): string {
  const path = req.path

  if (typeof path === 'string' && path.length > 0) return path

  const originalUrl = typeof req.originalUrl === 'string' ? req.originalUrl : ''

  return originalUrl.split('?')[0] ?? ''
}

@Injectable()
export class LoggerMiddleware implements NestMiddleware {
  private readonly logger = new Logger(LoggerMiddleware.name)

  constructor(
    private readonly sharedBLPathService: SharedBLPathService,
    private readonly loggerContextService: LoggerContextService,
  ) {}

  use(req: IWalnutAdminExpressRequest, res: IWalnutAdminExpressResponse, next: NextFunction): void {
    if (this.sharedBLPathService.shouldSkip(req.path)) {
      return next()
    }

    const requestId = req.id
    // url 只计算一次：Start / End 必须使用同一份已去 query 的值
    const logUrl = toLogUrl(req)

    this.loggerContextService.run({ requestId }, () => {
      // 1. Request 开始
      this.logger.log('Request Start', {
        context: LoggerMiddleware.name,
        type: 'REQUEST_START',
        requestId,
        // 【改动】嵌套结构
        request: {
          method: req.method,
          // 【修复】只记 path；query 里的 access_token / code / state 不进日志
          url: logUrl,
          ip: req.realIp,
          userAgent: req.userAgent?.ua,
        },
      })

      res.once('finish', () => {
        const resTime = (res.getHeader(RequestHeaders.RES_TIME) as number) || 0

        // 2. RequestEnd（不记录 response body：只留状态码与耗时）
        this.logger.log('Request End', {
          context: LoggerMiddleware.name,
          type: 'REQUEST_END',
          requestId,
          request: {
            method: req.method,
            url: logUrl,
            // 共享脱敏（utils/mask 的 REQUEST_LOG_SENSITIVE_KEYS）：全环境同口径，
            // 覆盖 OAuth code / 微信凭据 / OTP / reauthToken / resetToken / finish 等
            query: maskRequestSensitiveFields(req.query),
            params: maskRequestSensitiveFields(req.params),
            body: maskRequestSensitiveFields(req.body),
          },
          response: {
            statusCode: res.statusCode,
            timeMs: Number.parseFloat(`${resTime}`),
          },
        })
      })

      next()
    })
  }
}
