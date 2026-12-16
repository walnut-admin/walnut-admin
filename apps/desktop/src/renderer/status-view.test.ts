import type { DesktopLoopbackStatus } from '../shared/desktop-api'
import { describe, expect, it } from 'vitest'
import { buildLoopbackStatusView, formatPortAttempts } from './status-view'

function status(overrides: Partial<DesktopLoopbackStatus> = {}): DesktopLoopbackStatus {
  return {
    schemaVersion: 1,
    mode: 'discovery',
    host: '127.0.0.1',
    port: 47821,
    origin: 'http://127.0.0.1:47821',
    localApiEnabled: true,
    discovery: {
      available: true,
      port: 47821,
      helloPath: '/v1/desktop/hello',
      helloUrl: 'http://127.0.0.1:47821/v1/desktop/hello',
      protocol: 'walnut-desktop-local-v1',
    },
    ports: {
      configured: [47821, 47822, 47823],
      attempted: [{ port: 47821, outcome: 'bound' }],
      bound: 47821,
    },
    degraded: false,
    degradedReason: 'none',
    hints: { loopbackOnly: true, lnaRequired: false, browserProbeMayRequireLna: true },
    ...overrides,
  }
}

describe('fallback renderer loopback status view', () => {
  it('正常 / 降级 / 关闭 / 不可用都给出稳定条目', () => {
    const healthy = buildLoopbackStatusView(status())
    expect(healthy.find((item) => item.id === 'mode')?.value).toBe('固定发现端口（正常）')
    expect(healthy.find((item) => item.id === 'discovery')?.value).toContain(
      'http://127.0.0.1:47821/v1/desktop/hello',
    )
    expect(healthy.find((item) => item.id === 'reason')?.value).toBe('无')
    expect(healthy.find((item) => item.id === 'hints')?.value).toContain('仅绑定 loopback=true')
    expect(healthy.find((item) => item.id === 'hints')?.value).toContain('需要 LNA=否')

    const degraded = buildLoopbackStatusView(
      status({
        mode: 'degraded',
        port: 51234,
        origin: 'http://127.0.0.1:51234',
        localApiEnabled: false,
        discovery: {
          available: false,
          port: null,
          helloPath: '/v1/desktop/hello',
          helloUrl: null,
          protocol: 'walnut-desktop-local-v1',
        },
        ports: {
          configured: [47821, 47822],
          attempted: [
            { port: 47821, outcome: 'in-use' },
            { port: 47822, outcome: 'windows-excluded-range' },
          ],
          bound: null,
        },
        degraded: true,
        degradedReason: 'ports-unavailable',
      }),
    )
    expect(degraded.find((item) => item.id === 'mode')?.value).toContain('降级')
    expect(degraded.find((item) => item.id === 'discovery')?.value).toBe('不可用')
    expect(degraded.find((item) => item.id === 'ports')?.value).toContain('47821（被占用）')
    expect(degraded.find((item) => item.id === 'reason')?.value).toBe('固定发现端口整组不可用')

    const disabled = buildLoopbackStatusView(
      status({
        mode: 'disabled',
        localApiEnabled: false,
        discovery: {
          available: false,
          port: null,
          helloPath: '/v1/desktop/hello',
          helloUrl: null,
          protocol: 'walnut-desktop-local-v1',
        },
        ports: { configured: [47821], attempted: [], bound: null },
        degraded: true,
        degradedReason: 'local-api-disabled',
      }),
    )
    expect(disabled.find((item) => item.id === 'mode')?.value).toContain('DESKTOP_LOCAL_API=0')
    expect(disabled.find((item) => item.id === 'reason')?.value).toBe('本地发现面已主动关闭')

    const unavailable = buildLoopbackStatusView(
      status({
        mode: 'unavailable',
        port: null,
        origin: null,
        localApiEnabled: false,
        discovery: {
          available: false,
          port: null,
          helloPath: '/v1/desktop/hello',
          helloUrl: null,
          protocol: 'walnut-desktop-local-v1',
        },
        ports: { configured: [47821], attempted: [], bound: null },
        degraded: true,
        degradedReason: 'loopback-start-failed',
      }),
    )
    expect(unavailable.find((item) => item.id === 'mode')?.value).toBe('loopback 服务未启动')
    expect(unavailable.find((item) => item.id === 'origin')?.value).toBe('未启动')
    expect(unavailable.find((item) => item.id === 'reason')?.value).toBe('loopback 服务启动失败')
  })

  it('formatPortAttempts 无尝试时返回「未尝试」', () => {
    expect(formatPortAttempts(status())).toBe('47821（已绑定）')
    expect(
      formatPortAttempts(status({ ports: { configured: [], attempted: [], bound: null } })),
    ).toBe('未尝试')
  })
})
