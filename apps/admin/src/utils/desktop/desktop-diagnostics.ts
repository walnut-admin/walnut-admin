import type { IWalnutAdminDesktopLoopbackStatus } from '@walnut/contract'
import type {
  DesktopLoopbackDiscoveryResult,
  LoopbackLnaState,
  LoopbackPortProbeResult,
} from '@/utils/desktop/loopback-probe'

/**
 * 桌面端诊断面板的结构化读取辅助（AU-17 / D4b）。
 *
 * 与 `device-login.ts` 一样，admin 不 import `apps/desktop`，只按结构类型消费 preload
 * `window.desktop`；桥不存在时诊断页仍可作为纯浏览器探测面板使用。
 */

export interface IDesktopLoopbackBridge {
  getLoopbackStatus: () => Promise<IWalnutAdminDesktopLoopbackStatus>
}

interface DesktopLoopbackWindow extends Window {
  desktop?: Partial<IDesktopLoopbackBridge>
}

export function getDesktopLoopbackBridge(): IDesktopLoopbackBridge | null {
  if (typeof window === 'undefined') return null
  const bridge = (window as DesktopLoopbackWindow).desktop
  if (bridge === null || bridge === undefined) return null
  if (typeof bridge.getLoopbackStatus !== 'function') return null
  return bridge as IDesktopLoopbackBridge
}

export type LnaStateTextKey =
  | 'lnaGranted'
  | 'lnaPrompt'
  | 'lnaDenied'
  | 'lnaUnsupported'
  | 'lnaUnknown'

export function lnaStateTextKey(state: LoopbackLnaState): LnaStateTextKey {
  switch (state) {
    case 'granted':
      return 'lnaGranted'
    case 'prompt':
      return 'lnaPrompt'
    case 'denied':
      return 'lnaDenied'
    case 'unsupported':
      return 'lnaUnsupported'
    default:
      return 'lnaUnknown'
  }
}

export type ProbeOutcomeTextKey =
  | 'outcomeFound'
  | 'outcomeUnreachable'
  | 'outcomeTimeout'
  | 'outcomeHttpError'
  | 'outcomeWrongProtocol'
  | 'outcomeInvalidResponse'

export function probeOutcomeTextKey(
  result: Pick<LoopbackPortProbeResult, 'outcome'>,
): ProbeOutcomeTextKey {
  switch (result.outcome) {
    case 'found':
      return 'outcomeFound'
    case 'unreachable':
      return 'outcomeUnreachable'
    case 'timeout':
      return 'outcomeTimeout'
    case 'http-error':
      return 'outcomeHttpError'
    case 'wrong-protocol':
      return 'outcomeWrongProtocol'
    default:
      return 'outcomeInvalidResponse'
  }
}

export function discoveryConflictPorts(result: DesktopLoopbackDiscoveryResult): number[] {
  return result.status === 'conflict' ? result.ports : []
}

/** 诊断页状态字段（port / attempts 只来自白名单快照，不含上游 / 路径 / 密钥）。 */
export function statusPortsSummary(status: IWalnutAdminDesktopLoopbackStatus): string {
  const configured = status.ports.configured.join(', ') || '-'
  const attempted = status.ports.attempted.map((item) => `${item.port}:${item.outcome}`).join(', ')
  return `${configured} / ${attempted || '-'}`
}
