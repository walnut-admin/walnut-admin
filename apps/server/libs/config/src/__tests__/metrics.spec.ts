import { describe, expect, it } from 'vitest'
import { assertMetricsEnv, buildMetricsConfig, readMetricsEnabledFlag } from '../utils/metrics'

/**
 * R3-B0：`/internal/metrics` 的 env 契约。
 *
 * 判据：
 * - 默认关闭（未设置 / 空串 / 0 / false）；
 * - 开启必须配 >= 32 字符的 `METRICS_TOKEN`（缺失 / 过短 → 启动失败，fail-closed）；
 * - 脏值（yes / on / 2 …）必须启动失败，不静默回落；
 * - 错误信息点名变量名，但**不回显 token 值**。
 */

const TOKEN = 'metrics-token-0123456789abcdef-0123456789'

describe('readMetricsEnabledFlag', () => {
  it.each([undefined, null, '', '   ', '0', 'false', 'FALSE'])('关闭：%s', (value) => {
    expect(readMetricsEnabledFlag(value)).toBe(false)
  })

  it.each(['1', 'true', 'TRUE', ' true '])('开启：%s', (value) => {
    expect(readMetricsEnabledFlag(value)).toBe(true)
  })

  it('脏值启动失败，并点名 METRICS_ENABLED', () => {
    expect(() => readMetricsEnabledFlag('yes')).toThrow(/METRICS_ENABLED/)
    expect(() => readMetricsEnabledFlag('on')).toThrow(/METRICS_ENABLED/)
    expect(() => readMetricsEnabledFlag('2')).toThrow(/METRICS_ENABLED/)
  })
})

describe('assertMetricsEnv', () => {
  it('未启用：无 token 也通过（端点 404）', () => {
    expect(() => assertMetricsEnv({})).not.toThrow()
    expect(() => assertMetricsEnv({ METRICS_ENABLED: 'false' })).not.toThrow()
  })

  it('启用 + 32 字符 token → 通过', () => {
    expect(() => assertMetricsEnv({ METRICS_ENABLED: 'true', METRICS_TOKEN: TOKEN })).not.toThrow()
  })

  it('启用但 token 缺失 / 过短 → 启动失败，点名 METRICS_TOKEN 且不回显值', () => {
    expect(() => assertMetricsEnv({ METRICS_ENABLED: 'true' })).toThrow(/METRICS_TOKEN/)
    expect(() =>
      assertMetricsEnv({ METRICS_ENABLED: 'true', METRICS_TOKEN: 'short-token' }),
    ).toThrow(/METRICS_TOKEN/)

    try {
      assertMetricsEnv({ METRICS_ENABLED: 'true', METRICS_TOKEN: 'short-token' })
    } catch (error) {
      expect(String(error)).not.toContain('short-token')
    }
  })
})

describe('buildMetricsConfig', () => {
  it('默认关闭、token 归一为 undefined', () => {
    expect(buildMetricsConfig({})).toEqual({ enabled: false, token: undefined })
    expect(buildMetricsConfig({ METRICS_ENABLED: '0', METRICS_TOKEN: '   ' })).toEqual({
      enabled: false,
      token: undefined,
    })
  })

  it('开启时 token 去首尾空白后保留', () => {
    expect(buildMetricsConfig({ METRICS_ENABLED: 'true', METRICS_TOKEN: ` ${TOKEN} ` })).toEqual({
      enabled: true,
      token: TOKEN,
    })
  })
})
