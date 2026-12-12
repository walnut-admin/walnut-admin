import type { LoggerService } from '@nestjs/common'

/**
 * CLI 的 stderr 日志出口。
 *
 * `NestFactory.create(..., { logger: false })` 会 `Logger.overrideLogger(false)` ——
 * `AuthAuditService.emit` 的 `[AuthAudit]` 行与维护服务的 Redis 删除失败 warn 都会消失，
 * CLI 却还提示「审计事件见 [AuthAudit]」。这里只转发两个上下文到 stderr：
 * 审计与维护告警可见，`--json` 的 stdout 仍然干净，Nest 启动日志不刷屏。
 */
const FORWARDED_CONTEXTS = new Set(['AuthAudit', 'SessionMaintenanceService'])

function contextOf(params: unknown[]): string | undefined {
  const last = params.at(-1)
  return typeof last === 'string' ? last : undefined
}

function write(message: unknown): void {
  console.error(typeof message === 'string' ? message : JSON.stringify(message))
}

function forward(message: unknown, params: unknown[]): void {
  if (FORWARDED_CONTEXTS.has(contextOf(params) ?? '')) {
    write(message)
  }
}

export function createSessionMaintenanceCliLogger(): LoggerService {
  return {
    log: (message: unknown, ...params: unknown[]) => forward(message, params),
    error: (message: unknown, ...params: unknown[]) => forward(message, params),
    warn: (message: unknown, ...params: unknown[]) => forward(message, params),
    debug: () => undefined,
    verbose: () => undefined,
    fatal: (message: unknown, ...params: unknown[]) => forward(message, params),
  }
}
