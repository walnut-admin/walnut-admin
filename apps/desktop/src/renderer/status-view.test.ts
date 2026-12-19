import type { DesktopLoopbackStatus } from '../shared/desktop-api'
import { describe, expect, it } from 'vitest'
import { buildLoopbackStatusView, formatPortAttempt, formatPortAttempts } from './status-view'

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

function unavailableDiscovery() {
  return {
    available: false,
    port: null,
    helloPath: '/v1/desktop/hello',
    helloUrl: null,
    protocol: 'walnut-desktop-local-v1',
  } as const
}

const HINTS = '仅绑定 loopback=true；壳内页面需要 LNA=否；外部浏览器探测可能需要 LNA=是'

describe('fallback renderer loopback status view', () => {
  it('discovery：精确输出各字段本地化文案', () => {
    expect(buildLoopbackStatusView(status())).toEqual([
      { id: 'mode', label: '运行模式', value: '固定发现端口（正常）' },
      { id: 'origin', label: '页面地址', value: 'http://127.0.0.1:47821' },
      {
        id: 'discovery',
        label: '本地发现面',
        value: '已启用 · http://127.0.0.1:47821/v1/desktop/hello',
      },
      {
        id: 'ports',
        label: '固定端口',
        value: '候选 47821, 47822, 47823；已尝试 47821（已绑定）',
      },
      { id: 'reason', label: '降级原因', value: '无' },
      { id: 'hints', label: '边界提示', value: HINTS },
    ])
  })

  it('degraded：精确输出随机承载与端口尝试结果', () => {
    expect(
      buildLoopbackStatusView(
        status({
          mode: 'degraded',
          port: 51234,
          origin: 'http://127.0.0.1:51234',
          localApiEnabled: false,
          discovery: unavailableDiscovery(),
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
      ),
    ).toEqual([
      { id: 'mode', label: '运行模式', value: '降级：固定端口不可用，随机端口承载' },
      { id: 'origin', label: '页面地址', value: 'http://127.0.0.1:51234' },
      { id: 'discovery', label: '本地发现面', value: '不可用' },
      {
        id: 'ports',
        label: '固定端口',
        value: '候选 47821, 47822；已尝试 47821（被占用）、47822（Windows 排除段）',
      },
      { id: 'reason', label: '降级原因', value: '固定发现端口整组不可用' },
      { id: 'hints', label: '边界提示', value: HINTS },
    ])
  })

  it('disabled：精确输出主动关闭发现面文案', () => {
    expect(
      buildLoopbackStatusView(
        status({
          mode: 'disabled',
          port: 54321,
          origin: 'http://127.0.0.1:54321',
          localApiEnabled: false,
          discovery: unavailableDiscovery(),
          ports: { configured: [47821], attempted: [], bound: null },
          degraded: true,
          degradedReason: 'local-api-disabled',
        }),
      ),
    ).toEqual([
      { id: 'mode', label: '运行模式', value: '已关闭（DESKTOP_LOCAL_API=0）' },
      { id: 'origin', label: '页面地址', value: 'http://127.0.0.1:54321' },
      { id: 'discovery', label: '本地发现面', value: '不可用' },
      { id: 'ports', label: '固定端口', value: '候选 47821；已尝试 未尝试' },
      { id: 'reason', label: '降级原因', value: '本地发现面已主动关闭' },
      { id: 'hints', label: '边界提示', value: HINTS },
    ])
  })

  it('unavailable：精确输出兜底页未启动状态', () => {
    expect(
      buildLoopbackStatusView(
        status({
          mode: 'unavailable',
          port: null,
          origin: null,
          localApiEnabled: false,
          discovery: unavailableDiscovery(),
          ports: { configured: [47821, 47822], attempted: [], bound: null },
          degraded: true,
          degradedReason: 'loopback-start-failed',
        }),
      ),
    ).toEqual([
      { id: 'mode', label: '运行模式', value: 'loopback 服务未启动' },
      { id: 'origin', label: '页面地址', value: '未启动' },
      { id: 'discovery', label: '本地发现面', value: '不可用' },
      { id: 'ports', label: '固定端口', value: '候选 47821, 47822；已尝试 未尝试' },
      { id: 'reason', label: '降级原因', value: 'loopback 服务启动失败' },
      { id: 'hints', label: '边界提示', value: HINTS },
    ])
  })

  it('五种端口 outcome 都有精确本地化文案', () => {
    expect(formatPortAttempt({ port: 47821, outcome: 'bound' })).toBe('47821（已绑定）')
    expect(formatPortAttempt({ port: 47821, outcome: 'in-use' })).toBe('47821（被占用）')
    expect(formatPortAttempt({ port: 47821, outcome: 'windows-excluded-range' })).toBe(
      '47821（Windows 排除段）',
    )
    expect(formatPortAttempt({ port: 47821, outcome: 'permission-denied' })).toBe('47821（无权限）')
    expect(formatPortAttempt({ port: 47821, outcome: 'error' })).toBe('47821（绑定失败）')

    expect(
      formatPortAttempts(
        status({
          ports: {
            configured: [47821, 47822, 47823, 47824, 47825],
            attempted: [
              { port: 47821, outcome: 'bound' },
              { port: 47822, outcome: 'in-use' },
              { port: 47823, outcome: 'windows-excluded-range' },
              { port: 47824, outcome: 'permission-denied' },
              { port: 47825, outcome: 'error' },
            ],
            bound: 47821,
          },
        }),
      ),
    ).toBe(
      '47821（已绑定）、47822（被占用）、47823（Windows 排除段）、47824（无权限）、47825（绑定失败）',
    )
  })

  it('formatPortAttempts 无尝试时返回「未尝试」', () => {
    expect(formatPortAttempts(status())).toBe('47821（已绑定）')
    expect(
      formatPortAttempts(status({ ports: { configured: [], attempted: [], bound: null } })),
    ).toBe('未尝试')
  })

  it('discovery 文案覆盖 helloUrl 缺失与不可用但带端口的兜底分支', () => {
    const noUrl = buildLoopbackStatusView(
      status({
        discovery: {
          available: true,
          port: 47821,
          helloPath: '/v1/desktop/hello',
          helloUrl: null,
          protocol: 'walnut-desktop-local-v1',
        },
      }),
    )
    expect(noUrl.find((item) => item.id === 'discovery')?.value).toBe('已启用 · /v1/desktop/hello')

    const unavailableWithPort = buildLoopbackStatusView(
      status({ discovery: { ...unavailableDiscovery(), port: 47821 } }),
    )
    expect(unavailableWithPort.find((item) => item.id === 'discovery')?.value).toBe(
      '不可用 · 端口 47821',
    )
  })
})
