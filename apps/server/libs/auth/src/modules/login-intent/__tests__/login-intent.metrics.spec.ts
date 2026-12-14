import { MetricsService } from '@walnut-server/observability'
import { describe, expect, it } from 'vitest'
import {
  LOGIN_INTENT_METRIC_LABELS,
  LOGIN_INTENT_METRIC_NAME,
  LoginIntentMetricsService,
  normalizeLoginIntentAction,
  normalizeLoginIntentKind,
  normalizeLoginIntentResult,
} from '../login-intent.metrics'

/**
 * Q3 · Login intent 指标单测：复用 R3 Registry、受控标签、非法值落 unknown。
 * 判据：标签只允许 kind / action / client_type / result；不发散用户输入。
 */
describe('login intent metrics：受控标签与计数', () => {
  it('create / scan / confirm / exchange 的结果可按标签读回', async () => {
    const metrics = new MetricsService()
    const service = new LoginIntentMetricsService(metrics)

    service.record({ kind: 'qr', action: 'create', clientType: 'admin-web', result: 'success' })
    service.record({ kind: 'qr', action: 'create', clientType: 'admin-web', result: 'reuse' })
    service.record({ kind: 'qr', action: 'exchange', clientType: 'admin-web', result: 'expired' })
    service.record({
      kind: 'qr',
      action: 'exchange',
      clientType: 'admin-web',
      result: 'rate_limited',
    })

    const metric = metrics.getRegistry().getSingleMetric(LOGIN_INTENT_METRIC_NAME)
    const values = (await metric?.get()) as {
      values: Array<{ labels: Record<string, string>; value: number }>
    }

    expect(values.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: {
            kind: 'qr',
            action: 'create',
            client_type: 'admin-web',
            result: 'success',
          },
          value: 1,
        }),
        expect.objectContaining({
          labels: {
            kind: 'qr',
            action: 'create',
            client_type: 'admin-web',
            result: 'reuse',
          },
          value: 1,
        }),
        expect.objectContaining({
          labels: {
            kind: 'qr',
            action: 'exchange',
            client_type: 'admin-web',
            result: 'expired',
          },
          value: 1,
        }),
        expect.objectContaining({
          labels: {
            kind: 'qr',
            action: 'exchange',
            client_type: 'admin-web',
            result: 'rate_limited',
          },
          value: 1,
        }),
      ]),
    )
  })

  it('非法 kind / action / result / clientType 归一为 unknown', async () => {
    const metrics = new MetricsService()
    const service = new LoginIntentMetricsService(metrics)

    service.record({
      kind: 'alice@example.com',
      action: 'DROP TABLE sys_user',
      clientType: 'evil-client',
      result: 'ok',
    })

    const rendered = await metrics.render()
    expect(rendered).toContain('kind="unknown"')
    expect(rendered).toContain('action="unknown"')
    expect(rendered).toContain('client_type="unknown"')
    expect(rendered).toContain('result="unknown"')
    expect(rendered).not.toContain('alice@example.com')
    expect(rendered).not.toContain('DROP TABLE')
  })

  it('标签白名单不含 userId / deviceId / ticket / intentRef / IP / 原始路由', () => {
    for (const forbidden of [
      'userId',
      'user_id',
      'deviceId',
      'device_id',
      'ticket',
      'intentId',
      'intent_id',
      'intentRef',
      'intent_ref',
      'ip',
      'path',
      'url',
    ]) {
      expect(LOGIN_INTENT_METRIC_LABELS).not.toContain(forbidden)
    }
  })

  it('normalize 函数对受控值原样返回', () => {
    expect(normalizeLoginIntentKind('qr')).toBe('qr')
    expect(normalizeLoginIntentAction('exchange')).toBe('exchange')
    expect(normalizeLoginIntentResult('rate_limited')).toBe('rate_limited')
    expect(normalizeLoginIntentKind('device')).toBe('device')
    expect(normalizeLoginIntentAction('nope')).toBe('unknown')
  })
})
