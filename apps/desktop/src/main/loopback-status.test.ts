import {
  DESKTOP_LOCAL_PORTS,
  DESKTOP_LOCAL_PROTOCOL,
  WalnutAdminDesktopLocalPaths,
} from '@walnut/contract/desktop'
import { describe, expect, it } from 'vitest'
import {
  buildLoopbackStatus,
  classifyPortListenError,
  createUnavailableLoopbackStatus,
  describeLoopbackStatus,
  LOOPBACK_STATUS_SCHEMA_VERSION,
} from './loopback-status'

describe('buildLoopbackStatus', () => {
  it('discovery 模式：发现面可用、固定端口一致、无降级原因', () => {
    const status = buildLoopbackStatus({
      mode: 'discovery',
      port: 47822,
      discoveryPort: 47822,
      configuredPorts: [...DESKTOP_LOCAL_PORTS],
      attemptedPorts: [
        { port: 47821, outcome: 'in-use' },
        { port: 47822, outcome: 'bound' },
      ],
    })

    expect(status).toEqual({
      schemaVersion: LOOPBACK_STATUS_SCHEMA_VERSION,
      mode: 'discovery',
      host: '127.0.0.1',
      port: 47822,
      origin: 'http://127.0.0.1:47822',
      localApiEnabled: true,
      discovery: {
        available: true,
        port: 47822,
        helloPath: WalnutAdminDesktopLocalPaths.HELLO,
        helloUrl: `http://127.0.0.1:47822${WalnutAdminDesktopLocalPaths.HELLO}`,
        protocol: DESKTOP_LOCAL_PROTOCOL,
      },
      ports: {
        configured: [47821, 47822, 47823],
        attempted: [
          { port: 47821, outcome: 'in-use' },
          { port: 47822, outcome: 'bound' },
        ],
        bound: 47822,
      },
      degraded: false,
      degradedReason: 'none',
      hints: {
        loopbackOnly: true,
        lnaRequired: false,
        browserProbeMayRequireLna: true,
      },
    })
  })

  it('degraded 模式：随机端口承载页面，发现面关闭，记录端口尝试与原因', () => {
    const status = buildLoopbackStatus({
      mode: 'degraded',
      port: 51234,
      discoveryPort: null,
      configuredPorts: [47821, 47822, 47823],
      attemptedPorts: [
        { port: 47821, outcome: 'in-use' },
        { port: 47822, outcome: 'windows-excluded-range' },
        { port: 47823, outcome: 'permission-denied' },
      ],
    })

    expect(status.mode).toBe('degraded')
    expect(status.port).toBe(51234)
    expect(status.origin).toBe('http://127.0.0.1:51234')
    expect(status.localApiEnabled).toBe(false)
    expect(status.discovery.available).toBe(false)
    expect(status.discovery.port).toBeNull()
    expect(status.discovery.helloUrl).toBeNull()
    expect(status.ports.bound).toBeNull()
    expect(status.ports.attempted).toHaveLength(3)
    expect(status.degraded).toBe(true)
    expect(status.degradedReason).toBe('ports-unavailable')
  })

  it('disabled 模式：DESKTOP_LOCAL_API=0 不尝试固定端口，降级原因独立', () => {
    const status = buildLoopbackStatus({
      mode: 'disabled',
      port: 54321,
      discoveryPort: null,
      configuredPorts: [47821, 47822, 47823],
    })

    expect(status.localApiEnabled).toBe(false)
    expect(status.discovery.available).toBe(false)
    expect(status.ports.attempted).toEqual([])
    expect(status.discovery.helloUrl).toBeNull()
    expect(status.degraded).toBe(true)
    expect(status.degradedReason).toBe('local-api-disabled')
  })

  it('不可用兜底状态：port / origin / discovery 均为 null', () => {
    const status = createUnavailableLoopbackStatus([47821, 47822])

    expect(status.mode).toBe('unavailable')
    expect(status.port).toBeNull()
    expect(status.origin).toBeNull()
    expect(status.localApiEnabled).toBe(false)
    expect(status.discovery.available).toBe(false)
    expect(status.ports.configured).toEqual([47821, 47822])
    expect(status.ports.bound).toBeNull()
    expect(status.degraded).toBe(true)
    expect(status.degradedReason).toBe('loopback-start-failed')
  })

  it('快照是白名单形状：不含上游地址 / 路径 / 密钥 / 错误原文 / instanceId', () => {
    const status = buildLoopbackStatus({
      mode: 'degraded',
      port: 60000,
      discoveryPort: null,
      configuredPorts: [47821],
      attemptedPorts: [{ port: 47821, outcome: 'error' }],
    })
    const keys = Object.keys(status)
    expect(keys.sort()).toEqual(
      [
        'degraded',
        'degradedReason',
        'discovery',
        'hints',
        'host',
        'localApiEnabled',
        'mode',
        'origin',
        'port',
        'ports',
        'schemaVersion',
      ].sort(),
    )
    const serialized = JSON.stringify(status)
    expect(serialized).not.toContain('backend')
    expect(serialized).not.toContain('instanceId')
    expect(serialized).not.toContain('token')
    expect(serialized).not.toContain('key')
  })

  it('describeLoopbackStatus 输出单行可诊断摘要', () => {
    const discovery = buildLoopbackStatus({
      mode: 'discovery',
      port: 47821,
      discoveryPort: 47821,
      configuredPorts: [47821],
    })
    expect(describeLoopbackStatus(discovery)).toBe(
      'mode=discovery port=47821 discovery=47821 reason=none',
    )

    const unavailable = createUnavailableLoopbackStatus([47821])
    expect(describeLoopbackStatus(unavailable)).toBe(
      'mode=unavailable port=none discovery=unavailable reason=loopback-start-failed',
    )
  })
})

describe('classifyPortListenError', () => {
  it('按错误码归类，EACCES 在 Windows 归为排除段、其他平台归为权限拒绝', () => {
    expect(classifyPortListenError({ code: 'EADDRINUSE' })).toBe('in-use')
    expect(classifyPortListenError({ code: 'EACCES' }, 'win32')).toBe('windows-excluded-range')
    expect(classifyPortListenError({ code: 'EACCES' }, 'linux')).toBe('permission-denied')
    expect(classifyPortListenError({ code: 'EADDRNOTAVAIL' }, 'linux')).toBe('error')
    expect(classifyPortListenError(new Error('boom'), 'win32')).toBe('error')
    expect(classifyPortListenError(null, 'win32')).toBe('error')
  })
})
