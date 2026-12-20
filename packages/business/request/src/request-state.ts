import type { RequestState, RetryKind } from './types'

export const DEFAULT_MAX_TOTAL_ATTEMPTS = 5
export const DEFAULT_MAX_ATTEMPTS_PER_KIND = 1

export interface SpendRetryOptions {
  maxPerKind?: number
  maxTotalAttempts?: number
}

export function createRequestState(initial: Partial<RequestState> = {}): RequestState {
  return {
    attempts: { ...(initial.attempts ?? {}) },
    sentAccessToken: initial.sentAccessToken ?? null,
    sentSessionVersion: initial.sentSessionVersion ?? null,
    ...(initial.sentSignVersion === undefined ? {} : { sentSignVersion: initial.sentSignVersion }),
    ...(initial.encrypted === undefined ? {} : { encrypted: initial.encrypted }),
    ...(initial.plainBody === undefined ? {} : { plainBody: initial.plainBody }),
    ...(initial.sensitiveTicket === undefined ? {} : { sensitiveTicket: initial.sensitiveTicket }),
    ...(initial.maxTotalAttempts === undefined
      ? {}
      : { maxTotalAttempts: initial.maxTotalAttempts }),
  }
}

/**
 * 克隆 state：`attempts` 每次都换新对象（不可变更新），其它字段浅拷贝。
 * response 拦截器入口必须克隆，绝不在共享 config 的 state 上原地改 ——
 * `@walnut/http` 的 cache / throttle 并发同 URL 会共享同一个 AxiosResponse / config
 * （admin R-D §3.4 的不变量在新层的泛化）。
 */
export function cloneRequestState(state?: RequestState): RequestState {
  if (!state) return createRequestState()
  return {
    ...state,
    attempts: { ...state.attempts },
  }
}

export function totalAttempts(state: RequestState): number {
  let total = 0
  for (const value of Object.values(state.attempts)) total += value ?? 0
  return total
}

/**
 * 扣一次某类自愈预算：成功返回**新 state**（attempts 已 +1），预算不足返回 `null`。
 * 每个 kind 每请求默认最多 1 次；所有 kind 合计默认最多 5 次（防畸形链）。
 */
export function spendRetry(
  state: RequestState,
  kind: RetryKind,
  options: SpendRetryOptions = {},
): RequestState | null {
  const maxPerKind = options.maxPerKind ?? DEFAULT_MAX_ATTEMPTS_PER_KIND
  const maxTotal = options.maxTotalAttempts ?? state.maxTotalAttempts ?? DEFAULT_MAX_TOTAL_ATTEMPTS
  const used = state.attempts[kind] ?? 0
  if (used >= maxPerKind) return null
  if (totalAttempts(state) >= maxTotal) return null
  return {
    ...state,
    attempts: { ...state.attempts, [kind]: used + 1 },
  }
}

/** 本次实际发出的会话信息（prepare 每次更新，重放后的重放不再被误判 stale）。 */
export function withSentSession(
  state: RequestState,
  sent: { accessToken: string | null; sessionVersion: number | null },
): RequestState {
  return { ...state, sentAccessToken: sent.accessToken, sentSessionVersion: sent.sessionVersion }
}

/**
 * 记录本次实际发出的签名版本（prepare 每次按本次 signer 返回重算）。
 * `undefined`（未签 / 无密钥空签）时移除上一轮残留值，避免重放降级回 v2 后被误判为 v3。
 */
export function withSentSignVersion(
  state: RequestState,
  version: '2' | '3' | undefined,
): RequestState {
  if (version !== undefined) return { ...state, sentSignVersion: version }
  if (!('sentSignVersion' in state)) return state
  const { sentSignVersion: _dropped, ...rest } = state
  return rest
}

export interface CurrentSessionIdentity {
  accessToken?: string | null
  version?: number | null
}

/**
 * 陈旧守卫：sent AT ≠ 当前 AT → stale（迟到响应不 refresh / 重放 / 清态 / toast）。
 * 匿名发出、当前已登录 → stale；发出 / 当前都匿名 → 不 stale（40109 自愈 / 恢复期 40102 仍处理）。
 * AT 相同才继续比 version（有则比；admin 首版用 AT + 递增版本近似）。
 */
export function isStaleAttempt(
  state: RequestState,
  current: CurrentSessionIdentity | null | undefined,
): boolean {
  const sent = state.sentAccessToken ?? ''
  const now = current?.accessToken ?? ''
  if (sent === '') return now !== ''
  if (sent !== now) return true
  if (
    state.sentSessionVersion !== null &&
    state.sentSessionVersion !== undefined &&
    current?.version !== null &&
    current?.version !== undefined &&
    state.sentSessionVersion !== current.version
  ) {
    return true
  }
  return false
}
