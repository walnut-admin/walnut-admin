import type {
  IWalnutAdminDesktopLoopbackDegradedReason,
  IWalnutAdminDesktopLoopbackMode,
  IWalnutAdminDesktopLoopbackStatus,
  IWalnutAdminDesktopPortAttempt,
  IWalnutAdminDesktopPortAttemptOutcome,
} from '@walnut/contract/desktop'
import process from 'node:process'
import { DESKTOP_LOCAL_PROTOCOL, WalnutAdminDesktopLocalPaths } from '@walnut/contract/desktop'

/**
 * loopback 诊断状态快照（ADR 0042 Decision 1 / 3）。
 *
 * 只把壳内可公开的运行事实整理成一份白名单形状（端口 / 模式 / 降级原因 / 出现过的跳过原因），
 * 不携带上游 origin、环境变量原文、静态根目录、错误堆栈或任何密钥。主进程每轮启动生成一份，
 * 通过只读 IPC 暴露给壳内 renderer 与兜底页；外部浏览器只能通过固定端口的 `/v1/desktop/**`
 * 只读握手探测（不读取这份状态）。
 */

export const LOOPBACK_STATUS_SCHEMA_VERSION = 1 as const

const DEGRADED_REASON_BY_MODE: Record<
  IWalnutAdminDesktopLoopbackMode,
  IWalnutAdminDesktopLoopbackDegradedReason
> = {
  discovery: 'none',
  degraded: 'ports-unavailable',
  disabled: 'local-api-disabled',
  unavailable: 'loopback-start-failed',
}

export interface BuildLoopbackStatusInput {
  mode: IWalnutAdminDesktopLoopbackMode
  /** 实际承载页面的 loopback 端口；unavailable 时为 null */
  port: number | null
  /** 成功绑定的固定发现端口；非 discovery 模式传 null */
  discoveryPort: number | null
  configuredPorts: readonly number[]
  attemptedPorts?: readonly IWalnutAdminDesktopPortAttempt[]
}

/** 固定端口绑定失败原因分类；只输出枚举，不泄露底层错误对象 / 文本。 */
export function classifyPortListenError(
  error: unknown,
  platform: NodeJS.Platform = process.platform,
): IWalnutAdminDesktopPortAttemptOutcome {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : 'unknown'
  if (code === 'EADDRINUSE') return 'in-use'
  if (code === 'EACCES') {
    return platform === 'win32' ? 'windows-excluded-range' : 'permission-denied'
  }
  return 'error'
}

/**
 * 构造 loopback 状态快照（纯函数）。
 *
 * 从 `mode` 推导 `localApiEnabled` / `discovery.available` / `ports.bound` / `degraded`，
 * 避免调用方传入互相矛盾的组合；数组做浅拷贝，调用方后续修改不会污染快照。
 */
export function buildLoopbackStatus(
  input: BuildLoopbackStatusInput,
): IWalnutAdminDesktopLoopbackStatus {
  const isDiscovery = input.mode === 'discovery'
  const port = Number.isInteger(input.port) ? input.port : null
  const discoveryPort =
    isDiscovery && Number.isInteger(input.discoveryPort) ? input.discoveryPort : null
  const origin = port !== null ? `http://127.0.0.1:${port}` : null
  const helloUrl =
    discoveryPort !== null
      ? `http://127.0.0.1:${discoveryPort}${WalnutAdminDesktopLocalPaths.HELLO}`
      : null

  return {
    schemaVersion: LOOPBACK_STATUS_SCHEMA_VERSION,
    mode: input.mode,
    host: '127.0.0.1',
    port,
    origin,
    localApiEnabled: isDiscovery,
    discovery: {
      available: isDiscovery && discoveryPort !== null,
      port: discoveryPort,
      helloPath: WalnutAdminDesktopLocalPaths.HELLO,
      helloUrl,
      protocol: DESKTOP_LOCAL_PROTOCOL,
    },
    ports: {
      configured: [...input.configuredPorts],
      attempted: (input.attemptedPorts ?? []).map((attempt) => ({
        port: attempt.port,
        outcome: attempt.outcome,
      })),
      bound: discoveryPort,
    },
    degraded: input.mode !== 'discovery',
    degradedReason: DEGRADED_REASON_BY_MODE[input.mode],
    hints: {
      loopbackOnly: true,
      lnaRequired: false,
      browserProbeMayRequireLna: true,
    },
  }
}

/** loopback 启动失败 / 未启动时的兜底状态（壳回退内置壳页时展示）。 */
export function createUnavailableLoopbackStatus(
  configuredPorts: readonly number[],
): IWalnutAdminDesktopLoopbackStatus {
  return buildLoopbackStatus({
    mode: 'unavailable',
    port: null,
    discoveryPort: null,
    configuredPorts,
  })
}

/** 供日志 / 单测使用的单行摘要（不含任何敏感信息）。 */
export function describeLoopbackStatus(status: IWalnutAdminDesktopLoopbackStatus): string {
  const port = status.port === null ? 'none' : String(status.port)
  const discovery = status.discovery.available ? String(status.discovery.port) : 'unavailable'
  return `mode=${status.mode} port=${port} discovery=${discovery} reason=${status.degradedReason}`
}
