import { describe, expect, it } from 'vitest'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '../auth-audit.service'

/**
 * P2-6：认证领域事件的最小可观测面。
 *
 * 判据：事件计数可按 type / outcome 聚合；reset 后归零；结构化日志不因序列化失败影响
 * 主流程（本用例只覆盖计数契约，日志行由生产采集器消费）。
 */
describe('auth audit service：P2-6 指标', () => {
  it('按 type / outcome 聚合事件计数', () => {
    const service = new AuthAuditService()

    service.emit({ type: WalnutAdminAuthAuditEvent.LOGIN, outcome: 'success', userId: 'u1' })
    service.emit({ type: WalnutAdminAuthAuditEvent.LOGIN, outcome: 'success', userId: 'u2' })
    service.emit({
      type: WalnutAdminAuthAuditEvent.RT_REUSE_DETECTED,
      outcome: 'failure',
      userId: 'u1',
    })

    expect(service.getMetricsSnapshot()).toEqual({
      total: 3,
      byType: { login: 2, rt_reuse_detected: 1 },
      byOutcome: { success: 2, failure: 1 },
    })
  })

  it('resetMetrics 归零', () => {
    const service = new AuthAuditService()
    service.emit({ type: WalnutAdminAuthAuditEvent.SIGNOUT, outcome: 'success' })

    service.resetMetrics()

    expect(service.getMetricsSnapshot()).toEqual({ total: 0, byType: {}, byOutcome: {} })
  })
})
