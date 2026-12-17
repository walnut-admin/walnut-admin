import type { IWalnutAdminDesktopLoopbackStatus } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { interpolateFallbackMessage } from '@/locales/fallback'
import { DESKTOP_DIAGNOSTICS_TEXTS } from '../messages'
import { buildDesktopDiagnosticsStatusRows } from '../status-rows'

function makeTx(locale: 'zh_CN' | 'en_US') {
  return (
    key: keyof typeof DESKTOP_DIAGNOSTICS_TEXTS,
    params?: Record<string, unknown>,
  ): string => {
    const [, zh, en] = DESKTOP_DIAGNOSTICS_TEXTS[key]
    return interpolateFallbackMessage(locale === 'zh_CN' ? zh : en, params)
  }
}

function makeStatus(
  overrides: Partial<IWalnutAdminDesktopLoopbackStatus> = {},
): IWalnutAdminDesktopLoopbackStatus {
  return {
    schemaVersion: 1,
    mode: 'degraded',
    host: '127.0.0.1',
    port: 47822,
    origin: 'http://127.0.0.1:47822',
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
    hints: { loopbackOnly: true, lnaRequired: false, browserProbeMayRequireLna: true },
    ...overrides,
  }
}

function rowValue(
  rows: ReturnType<typeof buildDesktopDiagnosticsStatusRows>,
  id: string,
): string | undefined {
  return rows.find((row) => row.id === id)?.value
}

describe('desktop diagnostics status rows 本地化', () => {
  it('中文：mode / degradedReason / port outcomes 展示文案而非原始枚举', () => {
    const rows = buildDesktopDiagnosticsStatusRows(makeStatus(), makeTx('zh_CN'))

    expect(rowValue(rows, 'mode')).toBe('降级：固定端口不可用，随机端口承载')
    expect(rowValue(rows, 'ports')).toBe('47821, 47822 / 47821:被占用, 47822:Windows 排除段')
    expect(rowValue(rows, 'reason')).toBe('降级 · 固定发现端口整组不可用')

    const rendered = rows.map((row) => row.value).join(' ')
    for (const raw of ['degraded', 'ports-unavailable', 'in-use', 'windows-excluded-range']) {
      expect(rendered).not.toContain(raw)
    }
  })

  it('英文：同样的字段走英文兜底文案', () => {
    const rows = buildDesktopDiagnosticsStatusRows(makeStatus(), makeTx('en_US'))

    expect(rowValue(rows, 'mode')).toBe('Degraded: fixed ports unavailable, random port in use')
    expect(rowValue(rows, 'ports')).toBe(
      '47821, 47822 / 47821:In use, 47822:Windows excluded range',
    )
    expect(rowValue(rows, 'reason')).toBe('Degraded · All fixed discovery ports unavailable')
  })

  it('正常状态：reason 显示「正常 · 无」，不显示 none', () => {
    const rows = buildDesktopDiagnosticsStatusRows(
      makeStatus({
        mode: 'discovery',
        degraded: false,
        degradedReason: 'none',
        localApiEnabled: true,
        discovery: {
          available: true,
          port: 47821,
          helloPath: '/v1/desktop/hello',
          helloUrl: 'http://127.0.0.1:47821/v1/desktop/hello',
          protocol: 'walnut-desktop-local-v1',
        },
        ports: {
          configured: [47821],
          attempted: [{ port: 47821, outcome: 'bound' }],
          bound: 47821,
        },
      }),
      makeTx('zh_CN'),
    )

    expect(rowValue(rows, 'mode')).toBe('固定发现端口（正常）')
    expect(rowValue(rows, 'ports')).toBe('47821 / 47821:已绑定')
    expect(rowValue(rows, 'reason')).toBe('正常 · 无')
  })
})
