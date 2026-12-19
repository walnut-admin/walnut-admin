import type { IWalnutAdminDesktopLoopbackStatus } from '@walnut/contract'
import type { DesktopDiagnosticsTextKey } from './messages'
import {
  degradedReasonTextKey,
  loopbackModeTextKey,
  portOutcomeTextKey,
  statusPortsSummary,
} from '@/utils/desktop/desktop-diagnostics'

export type DesktopDiagnosticsTx = (
  key: DesktopDiagnosticsTextKey,
  params?: Record<string, unknown>,
) => string

export interface DesktopDiagnosticsStatusRow {
  id: string
  label: string
  value: string
}

/**
 * 诊断页状态行（纯函数，可单测）：把 loopback 白名单快照的枚举（mode / degradedReason /
 * port outcome）映射为本地化文案，不直接把 `discovery` / `none` / `in-use` 等原始枚举值
 * 暴露到界面。
 */
export function buildDesktopDiagnosticsStatusRows(
  status: IWalnutAdminDesktopLoopbackStatus,
  tx: DesktopDiagnosticsTx,
): DesktopDiagnosticsStatusRow[] {
  const discoveryText = status.discovery.available
    ? `${status.discovery.port ?? '-'} · ${status.discovery.helloUrl ?? status.discovery.helloPath}`
    : tx('disabled')
  const stateText = status.degraded ? tx('degraded') : tx('healthy')

  return [
    { id: 'mode', label: tx('fieldMode'), value: tx(loopbackModeTextKey(status.mode)) },
    { id: 'origin', label: tx('fieldOrigin'), value: status.origin ?? '-' },
    {
      id: 'localApi',
      label: tx('fieldLocalApi'),
      value: status.localApiEnabled ? tx('enabled') : tx('disabled'),
    },
    { id: 'discovery', label: tx('fieldDiscovery'), value: discoveryText },
    {
      id: 'ports',
      label: tx('fieldPorts'),
      value: statusPortsSummary(status, (outcome) => tx(portOutcomeTextKey(outcome))),
    },
    {
      id: 'reason',
      label: tx('fieldReason'),
      value: `${stateText} · ${tx(degradedReasonTextKey(status.degradedReason))}`,
    },
    {
      id: 'hints',
      label: tx('fieldHints'),
      value: `${tx('loopbackOnly')} · ${tx('lnaNotNeededShell')} · ${tx('lnaMayNeededBrowser')}`,
    },
  ]
}
