import { ConsoleLogger, Logger } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '../../audit/auth-audit.service'
import { createSessionMaintenanceCliLogger } from '../session-maintenance.cli.logger'

/**
 * CLI 的日志出口：`logger:false` 会让 `AuthAuditService` 与维护服务的警告全部消失。
 * 这里用只转发 AuthAudit / SessionMaintenanceService 的 stderr LoggerService：
 * 审计与 Redis 失败可见，`--json` 的 stdout 仍然干净。
 */
describe('createSessionMaintenanceCliLogger', () => {
  let error: ReturnType<typeof vi.spyOn>
  let log: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('转发 AuthAudit 行到 stderr', () => {
    const logger = createSessionMaintenanceCliLogger()

    logger.log('[AuthAudit] {"type":"security_policy"}', 'AuthAudit')

    expect(error).toHaveBeenCalledWith('[AuthAudit] {"type":"security_policy"}')
    expect(log).not.toHaveBeenCalled()
  })

  it('转发 SessionMaintenanceService 的 warn（Redis 删除失败可见）', () => {
    const logger = createSessionMaintenanceCliLogger()

    logger.warn('Failed to revoke auth session key: redis down', 'SessionMaintenanceService')

    expect(error).toHaveBeenCalledWith(expect.stringContaining('Failed to revoke auth session key'))
    expect(log).not.toHaveBeenCalled()
  })

  it('抑制其它 Nest 启动日志（避免刷屏；--json 的 stdout 保持干净）', () => {
    const logger = createSessionMaintenanceCliLogger()

    logger.log('Starting Nest application...', 'NestFactory')
    logger.log('Mapped {/x, GET} route', 'RouterExplorer')

    expect(error).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })

  it('authAuditService.emit 经该 logger 真正写到 stderr（不是只测格式化函数）', () => {
    Logger.overrideLogger(createSessionMaintenanceCliLogger())

    try {
      new AuthAuditService().emit({
        type: WalnutAdminAuthAuditEvent.SECURITY_POLICY,
        outcome: 'success',
        userId: 'u1',
        reason: 'legacy-cross-realm-cleanup',
      })
    } finally {
      Logger.overrideLogger(new ConsoleLogger())
    }

    expect(error).toHaveBeenCalledWith(expect.stringContaining('[AuthAudit]'))
    expect(error).toHaveBeenCalledWith(expect.stringContaining('legacy-cross-realm-cleanup'))
  })

  it('对象消息序列化为 JSON（与 [AuthAudit] 的结构化行同形）', () => {
    const logger = createSessionMaintenanceCliLogger()

    logger.log({ type: 'security_policy', reason: 'legacy-cross-realm-cleanup' }, 'AuthAudit')

    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('{"type":"security_policy","reason":"legacy-cross-realm-cleanup"}'),
    )
  })
})
