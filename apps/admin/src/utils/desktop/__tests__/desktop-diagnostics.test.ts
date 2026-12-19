import type { IWalnutAdminDesktopLoopbackStatus } from '@walnut/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_DIAGNOSTICS_TEXTS } from '@/views/desktop/diagnostics/messages'
import {
  degradedReasonTextKey,
  discoveryConflictPorts,
  getDesktopLoopbackBridge,
  lnaStateTextKey,
  loopbackModeTextKey,
  portOutcomeTextKey,
  probeOutcomeTextKey,
  statusPortsSummary,
} from '../desktop-diagnostics'

const originalDesktop = (window as { desktop?: unknown }).desktop

afterEach(() => {
  if (originalDesktop === undefined) {
    delete (window as { desktop?: unknown }).desktop
  } else {
    ;(window as { desktop?: unknown }).desktop = originalDesktop
  }
})

function status(
  overrides: Partial<IWalnutAdminDesktopLoopbackStatus> = {},
): IWalnutAdminDesktopLoopbackStatus {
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
      configured: [47821, 47822],
      attempted: [
        { port: 47821, outcome: 'in-use' },
        { port: 47822, outcome: 'bound' },
      ],
      bound: 47822,
    },
    degraded: false,
    degradedReason: 'none',
    hints: { loopbackOnly: true, lnaRequired: false, browserProbeMayRequireLna: true },
    ...overrides,
  }
}

describe('desktop diagnostics bridge', () => {
  it('只在 preload 暴露 getLoopbackStatus 函数时返回桥', () => {
    delete (window as { desktop?: unknown }).desktop
    expect(getDesktopLoopbackBridge()).toBeNull()

    ;(window as { desktop?: unknown }).desktop = {}
    expect(getDesktopLoopbackBridge()).toBeNull()

    ;(window as { desktop?: unknown }).desktop = { getLoopbackStatus: 'nope' }
    expect(getDesktopLoopbackBridge()).toBeNull()

    const getLoopbackStatus = vi.fn(async () => status())
    ;(window as { desktop?: unknown }).desktop = { getLoopbackStatus }
    expect(getDesktopLoopbackBridge()?.getLoopbackStatus).toBe(getLoopbackStatus)
  })
})

describe('desktop diagnostics helpers', () => {
  it('映射 LNA 状态与探测结果文案 key', () => {
    expect(lnaStateTextKey('granted')).toBe('lnaGranted')
    expect(lnaStateTextKey('prompt')).toBe('lnaPrompt')
    expect(lnaStateTextKey('denied')).toBe('lnaDenied')
    expect(lnaStateTextKey('unsupported')).toBe('lnaUnsupported')
    expect(lnaStateTextKey('unknown')).toBe('lnaUnknown')

    expect(probeOutcomeTextKey({ outcome: 'found' })).toBe('outcomeFound')
    expect(probeOutcomeTextKey({ outcome: 'unreachable' })).toBe('outcomeUnreachable')
    expect(probeOutcomeTextKey({ outcome: 'timeout' })).toBe('outcomeTimeout')
    expect(probeOutcomeTextKey({ outcome: 'http-error' })).toBe('outcomeHttpError')
    expect(probeOutcomeTextKey({ outcome: 'wrong-protocol' })).toBe('outcomeWrongProtocol')
    expect(probeOutcomeTextKey({ outcome: 'invalid-response' })).toBe('outcomeInvalidResponse')
  })

  it('mode / degradedReason / portOutcome 映射到本地化文案 key，不展示原始枚举', () => {
    expect(loopbackModeTextKey('discovery')).toBe('modeDiscovery')
    expect(loopbackModeTextKey('degraded')).toBe('modeDegraded')
    expect(loopbackModeTextKey('disabled')).toBe('modeDisabled')
    expect(loopbackModeTextKey('unavailable')).toBe('modeUnavailable')

    expect(degradedReasonTextKey('none')).toBe('reasonNone')
    expect(degradedReasonTextKey('local-api-disabled')).toBe('reasonLocalApiDisabled')
    expect(degradedReasonTextKey('ports-unavailable')).toBe('reasonPortsUnavailable')
    expect(degradedReasonTextKey('loopback-start-failed')).toBe('reasonLoopbackStartFailed')

    expect(portOutcomeTextKey('bound')).toBe('portOutcomeBound')
    expect(portOutcomeTextKey('in-use')).toBe('portOutcomeInUse')
    expect(portOutcomeTextKey('windows-excluded-range')).toBe('portOutcomeWindowsExcludedRange')
    expect(portOutcomeTextKey('permission-denied')).toBe('portOutcomePermissionDenied')
    expect(portOutcomeTextKey('error')).toBe('portOutcomeError')

    // 每个映射结果都有中英文兜底文案，且文案不等于原始枚举值
    for (const key of [
      loopbackModeTextKey('discovery'),
      loopbackModeTextKey('degraded'),
      loopbackModeTextKey('disabled'),
      loopbackModeTextKey('unavailable'),
      degradedReasonTextKey('none'),
      degradedReasonTextKey('local-api-disabled'),
      degradedReasonTextKey('ports-unavailable'),
      degradedReasonTextKey('loopback-start-failed'),
      portOutcomeTextKey('bound'),
      portOutcomeTextKey('in-use'),
      portOutcomeTextKey('windows-excluded-range'),
      portOutcomeTextKey('permission-denied'),
      portOutcomeTextKey('error'),
    ]) {
      const entry = DESKTOP_DIAGNOSTICS_TEXTS[key]
      expect(entry, `缺少文案 ${key}`).toBeDefined()
      expect(entry[1]).not.toBe(entry[0])
      expect(entry[2]).not.toBe(entry[0])
    }
    expect(DESKTOP_DIAGNOSTICS_TEXTS[degradedReasonTextKey('none')][1]).toBe('无')
    expect(DESKTOP_DIAGNOSTICS_TEXTS[portOutcomeTextKey('in-use')][1]).toBe('被占用')
  })

  it('statusPortsSummary 只汇总固定端口 / 尝试原因，可注入本地化结果标签', () => {
    expect(statusPortsSummary(status())).toBe('47821, 47822 / 47821:in-use, 47822:bound')
    expect(
      statusPortsSummary(
        status(),
        (outcome) => DESKTOP_DIAGNOSTICS_TEXTS[portOutcomeTextKey(outcome)][1],
      ),
    ).toBe('47821, 47822 / 47821:被占用, 47822:已绑定')
    expect(
      statusPortsSummary(status({ ports: { configured: [], attempted: [], bound: null } })),
    ).toBe('- / -')
  })

  it('discoveryConflictPorts 仅 conflict 时返回端口', () => {
    expect(
      discoveryConflictPorts({
        status: 'conflict',
        ports: [47821, 47822],
        attempted: [],
      }),
    ).toEqual([47821, 47822])
    expect(discoveryConflictPorts({ status: 'not-found', attempted: [] })).toEqual([])
  })
})
