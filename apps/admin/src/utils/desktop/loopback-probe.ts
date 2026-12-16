import type { IWalnutAdminDesktopHello, IWalnutAdminDesktopIntentAccepted } from '@walnut/contract'
import {
  DESKTOP_LOCAL_PORTS,
  DESKTOP_LOCAL_PROTOCOL,
  WalnutAdminDesktopLocalClient,
  WalnutAdminDesktopLocalPaths,
} from '@walnut/contract'

/**
 * D4b · 浏览器侧本机桌面端 loopback 探测（计划 §4.4 / §4.9，ADR 0042 Decision 2 / 3）。
 *
 * 红线：
 * - 只探测 contract 固定端口（默认 47821–47823），不扫端口、不访问 LAN；
 * - hello 必须逐字核对协议名，多个端口实例 id 不一致视为不可信、不发送 intent；
 * - 只把公开的 `intentId + challenge` POST 给 loopback（verifier 永不进入此模块）；
 * - LNA 不可用 / 被拒 / 端口不通都返回可分类结果，由调用方降级深链，不在这里循环重试；
 * - 页面加载时不自动调用任何探测函数（必须由用户点击触发）。
 */

/** 单端口 hello 探测超时（计划 §4.3：约 700ms）。 */
export const LOOPBACK_PROBE_PER_PORT_TIMEOUT_MS = 700
/** 固定端口并行探测总预算（计划 §4.3：1.5s 内必须给出「未发现」）。 */
export const LOOPBACK_PROBE_TOTAL_BUDGET_MS = 1_500
/** POST /v1/desktop/intent 超时。 */
export const LOOPBACK_INTENT_TIMEOUT_MS = 800

/** Chromium 145+ 细粒度权限名；旧名 `local-network-access` 作为兼容别名。 */
export const LOOPBACK_PERMISSION_NAMES = ['loopback-network', 'local-network-access'] as const

export type LoopbackLnaState = 'granted' | 'prompt' | 'denied' | 'unsupported' | 'unknown'

export type LoopbackPortProbeOutcome =
  | 'found'
  | 'unreachable'
  | 'timeout'
  | 'http-error'
  | 'wrong-protocol'
  | 'invalid-response'

export interface LoopbackPortProbeResult {
  port: number
  outcome: LoopbackPortProbeOutcome
  /** 仅 `found` 时存在的公开 hello 实例 id（不落盘、不进日志） */
  instanceId?: string
  /** 仅 `http-error` 时保留的 HTTP 状态码 */
  httpStatus?: number
}

export type DesktopLoopbackDiscoveryResult =
  | {
      status: 'found'
      port: number
      instanceId: string
      attempted: LoopbackPortProbeResult[]
    }
  | {
      status: 'not-found'
      attempted: LoopbackPortProbeResult[]
    }
  | {
      /** 多个端口响应但 instanceId 不一致：视为不可信，不得发送 intentId */
      status: 'conflict'
      ports: number[]
      attempted: LoopbackPortProbeResult[]
    }

export type LoopbackIntentDeliveryOutcome =
  | 'accepted'
  | 'rejected'
  | 'timeout'
  | 'unreachable'
  | 'invalid-response'

export interface LoopbackIntentDeliveryResult {
  outcome: LoopbackIntentDeliveryOutcome
  port: number
  httpStatus?: number
}

export interface LoopbackProbeAndDeliverResult {
  discovery: DesktopLoopbackDiscoveryResult
  delivery: LoopbackIntentDeliveryResult | null
  /** 仅当 202 `{ accepted: true }` 时为 true */
  accepted: boolean
}

/** loopback fetch 的最小响应面（便于纯逻辑单测，不依赖真实浏览器 fetch）。 */
export interface LoopbackFetchResponse {
  status: number
  json: () => Promise<unknown>
}

/** `targetAddressSpace` 是 LNA 的 fetch 选项，TypeScript DOM 类型尚未内置。 */
export interface LoopbackFetchInit extends RequestInit {
  targetAddressSpace?: 'loopback'
}

export type LoopbackFetch = (
  input: string,
  init: LoopbackFetchInit,
) => Promise<LoopbackFetchResponse>

export interface LoopbackProbeOptions {
  ports?: readonly number[]
  perPortTimeoutMs?: number
  totalBudgetMs?: number
  fetchImpl?: LoopbackFetch
}

export interface LoopbackIntentOptions {
  intentTimeoutMs?: number
  fetchImpl?: LoopbackFetch
}

export interface LoopbackPermissionSource {
  query: (descriptor: { name: string }) => Promise<{ state: string }>
}

function defaultFetch(): LoopbackFetch {
  return (input, init) => fetch(input, init) as unknown as Promise<LoopbackFetchResponse>
}

function isPermissionState(value: unknown): value is 'granted' | 'prompt' | 'denied' {
  return value === 'granted' || value === 'prompt' || value === 'denied'
}

function isUnsupportedPermissionError(error: unknown): boolean {
  if (error instanceof TypeError) return true
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'NotSupportedError'
  )
}

/**
 * 查询浏览器 LNA / loopback 权限态（只做 UX 判断，不触发弹窗）。
 *
 * Firefox / Safari / 旧 Chromium 没有该权限名时会抛 TypeError 或直接没有 permissions API ——
 * 这些都必须归为 `unsupported`，不能误判成 `denied`（否则会错误隐藏探测/深链入口）。
 */
export async function queryLoopbackLnaState(
  permissions?: LoopbackPermissionSource | null,
): Promise<LoopbackLnaState> {
  const source =
    permissions ??
    (typeof navigator !== 'undefined' && 'permissions' in navigator
      ? (navigator.permissions as unknown as LoopbackPermissionSource | undefined)
      : undefined)

  if (!source || typeof source.query !== 'function') return 'unsupported'

  let sawUnknownError = false
  for (const name of LOOPBACK_PERMISSION_NAMES) {
    try {
      const status = await source.query({ name })
      if (isPermissionState(status?.state)) return status.state
    } catch (error) {
      if (!isUnsupportedPermissionError(error)) sawUnknownError = true
    }
  }

  return sawUnknownError ? 'unknown' : 'unsupported'
}

/** LNA 权限态是否允许在用户点击后尝试 loopback 探测（`denied` 不自动探测）。 */
export function canAttemptLoopbackProbe(state: LoopbackLnaState): boolean {
  return state !== 'denied'
}

function loopbackFetchInit(
  method: 'GET' | 'POST',
  signal: AbortSignal,
  extra: Partial<LoopbackFetchInit> = {},
): LoopbackFetchInit {
  return {
    method,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    targetAddressSpace: 'loopback',
    signal,
    ...extra,
  }
}

function withTimeout<T>(
  run: () => Promise<T>,
  timeoutMs: number,
  onTimeout: () => T,
  controller: AbortController,
): Promise<T> {
  return new Promise<T>((resolvePromise, rejectPromise) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (settle: () => void) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      settle()
    }

    timer = setTimeout(() => {
      controller.abort()
      finish(() => resolvePromise(onTimeout()))
    }, timeoutMs)

    void run().then(
      (value) => finish(() => resolvePromise(value)),
      (error: unknown) => {
        if (controller.signal.aborted) {
          finish(() => resolvePromise(onTimeout()))
        } else {
          finish(() => rejectPromise(error))
        }
      },
    )
  })
}

function isHelloPayload(value: unknown): value is IWalnutAdminDesktopHello {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    record.protocol === DESKTOP_LOCAL_PROTOCOL &&
    typeof record.instanceId === 'string' &&
    record.instanceId.length > 0 &&
    record.instanceId.length <= 128 &&
    typeof record.ts === 'number' &&
    Number.isFinite(record.ts)
  )
}

async function readJsonSafe(response: LoopbackFetchResponse): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

async function probePort(
  port: number,
  options: Required<Pick<LoopbackProbeOptions, 'perPortTimeoutMs'>> & {
    fetchImpl: LoopbackFetch
    controller: AbortController
  },
): Promise<LoopbackPortProbeResult> {
  const url = `http://127.0.0.1:${port}${WalnutAdminDesktopLocalPaths.HELLO}`
  const init = loopbackFetchInit('GET', options.controller.signal, {
    headers: { accept: 'application/json' },
  })

  return withTimeout<LoopbackPortProbeResult>(
    async () => {
      let response: LoopbackFetchResponse
      try {
        response = await options.fetchImpl(url, init)
      } catch {
        if (options.controller.signal.aborted) return { port, outcome: 'timeout' as const }
        return { port, outcome: 'unreachable' as const }
      }

      if (response.status !== 200) {
        return { port, outcome: 'http-error', httpStatus: response.status }
      }

      const body = await readJsonSafe(response)
      if (isHelloPayload(body)) {
        return { port, outcome: 'found', instanceId: body.instanceId }
      }

      if (
        typeof body === 'object' &&
        body !== null &&
        'protocol' in body &&
        typeof (body as { protocol?: unknown }).protocol === 'string' &&
        (body as { protocol: string }).protocol !== DESKTOP_LOCAL_PROTOCOL
      ) {
        return { port, outcome: 'wrong-protocol' }
      }

      return { port, outcome: 'invalid-response' }
    },
    options.perPortTimeoutMs,
    () => ({ port, outcome: 'timeout' }),
    options.controller,
  )
}

function normalizeProbePorts(ports: readonly number[] | undefined): number[] {
  const source = ports ?? DESKTOP_LOCAL_PORTS
  const result: number[] = []
  for (const port of source) {
    if (!Number.isInteger(port) || port <= 0 || port > 65535) continue
    if (result.includes(port)) continue
    result.push(port)
  }
  return result
}

/**
 * 并行探测固定端口的 `/v1/desktop/hello`（只读、无副作用）。
 *
 * 总预算内没完成的端口标记为 `timeout`；多个端口协议合法但 `instanceId` 不一致时返回
 * `conflict`，调用方必须放弃 loopback 并降级深链（不得向任一端口发送 intent）。
 */
export async function discoverDesktopLoopback(
  options: LoopbackProbeOptions = {},
): Promise<DesktopLoopbackDiscoveryResult> {
  const ports = normalizeProbePorts(options.ports)
  const perPortTimeoutMs = options.perPortTimeoutMs ?? LOOPBACK_PROBE_PER_PORT_TIMEOUT_MS
  const totalBudgetMs = options.totalBudgetMs ?? LOOPBACK_PROBE_TOTAL_BUDGET_MS
  const fetchImpl = options.fetchImpl ?? defaultFetch()

  if (ports.length === 0) return { status: 'not-found', attempted: [] }

  const controllers = ports.map(() => new AbortController())
  const results = new Map<number, LoopbackPortProbeResult>()

  const probes = ports.map((port, index) => {
    const controller = controllers[index]!
    return probePort(port, {
      perPortTimeoutMs,
      fetchImpl,
      controller,
    }).then((result) => {
      results.set(port, result)
      return result
    })
  })

  let budgetTimer: ReturnType<typeof setTimeout> | null = null
  const budget = new Promise<void>((resolvePromise) => {
    budgetTimer = setTimeout(() => {
      for (const controller of controllers) controller.abort()
      resolvePromise()
    }, totalBudgetMs)
  })

  await Promise.race([Promise.all(probes), budget])
  if (budgetTimer !== null) clearTimeout(budgetTimer)

  // 给已 abort 的 fetch 一个微任务机会把 timeout 写进 results；仍未完成的直接记 timeout。
  const attempted: LoopbackPortProbeResult[] = ports.map(
    (port) => results.get(port) ?? { port, outcome: 'timeout' },
  )

  const found = attempted.filter(
    (item): item is LoopbackPortProbeResult & { instanceId: string } =>
      item.outcome === 'found' && typeof item.instanceId === 'string',
  )

  if (found.length === 0) return { status: 'not-found', attempted }

  const instanceIds = new Set(found.map((item) => item.instanceId))
  if (instanceIds.size > 1) {
    return {
      status: 'conflict',
      ports: found.map((item) => item.port),
      attempted,
    }
  }

  const first = found[0]!
  return {
    status: 'found',
    port: first.port,
    instanceId: first.instanceId,
    attempted,
  }
}

/**
 * 向已发现的固定端口 POST `/v1/desktop/intent`，只发送公开的 intentId + challenge。
 * 202 + `{ accepted: true }` 才视为唤醒成功；其它任何状态都按失败返回给调用方降级深链。
 */
export async function sendDesktopIntent(
  port: number,
  intentId: string,
  challenge: string,
  options: LoopbackIntentOptions = {},
): Promise<LoopbackIntentDeliveryResult> {
  const timeoutMs = options.intentTimeoutMs ?? LOOPBACK_INTENT_TIMEOUT_MS
  const fetchImpl = options.fetchImpl ?? defaultFetch()
  const controller = new AbortController()
  const url = `http://127.0.0.1:${port}${WalnutAdminDesktopLocalPaths.INTENT}`
  const init = loopbackFetchInit('POST', controller.signal, {
    headers: {
      'content-type': 'application/json',
      [WalnutAdminDesktopLocalClient.HEADER]: WalnutAdminDesktopLocalClient.VALUE,
    },
    body: JSON.stringify({ intentId, challenge }),
  })

  return withTimeout<LoopbackIntentDeliveryResult>(
    async () => {
      let response: LoopbackFetchResponse
      try {
        response = await fetchImpl(url, init)
      } catch {
        if (controller.signal.aborted) return { port, outcome: 'timeout' }
        return { port, outcome: 'unreachable' }
      }

      if (response.status !== 202) {
        return { port, outcome: 'rejected', httpStatus: response.status }
      }

      const body = await readJsonSafe(response)
      if (
        typeof body === 'object' &&
        body !== null &&
        !Array.isArray(body) &&
        (body as Partial<IWalnutAdminDesktopIntentAccepted>).accepted === true
      ) {
        return { port, outcome: 'accepted', httpStatus: 202 }
      }

      return { port, outcome: 'invalid-response', httpStatus: 202 }
    },
    timeoutMs,
    () => ({ port, outcome: 'timeout' }),
    controller,
  )
}

/** 发现并唤醒：hello 校验通过后发送 intent；任一步失败返回可诊断结果，由调用方降级深链。 */
export async function probeAndDeliverDesktopIntent(
  intentId: string,
  challenge: string,
  options: LoopbackProbeOptions & LoopbackIntentOptions = {},
): Promise<LoopbackProbeAndDeliverResult> {
  const discovery = await discoverDesktopLoopback(options)
  if (discovery.status !== 'found') {
    return { discovery, delivery: null, accepted: false }
  }

  const delivery = await sendDesktopIntent(discovery.port, intentId, challenge, options)
  return {
    discovery,
    delivery,
    accepted: delivery.outcome === 'accepted',
  }
}
