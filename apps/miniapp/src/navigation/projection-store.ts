import type { ProjectionResult } from './menu-projection'
import { getRuntimeStateSlot } from '@/runtime-state'

/**
 * 导航投影的**跨 chunk 共享状态**（挂 AppService 全局对象上；共享命名空间见
 * `runtime-state.ts`）。
 *
 * 与 keep-alive / page-transition 同一理由：weapp-vite 可能把 navigation 模块内联到不同
 * chunk，模块级 `let` 不能保证「菜单加载写投影 / 页面守卫读投影 / 页面订阅刷新」看到同一份。
 * 本模块零 wx / wevu / axios 依赖，guard.ts 可以安全读取而不形成循环依赖。
 */
export interface AccessRedirectRecord {
  fromRoute: string
  toRoute: string
  at: number
}

export interface NavigationProjectionState {
  projection?: ProjectionResult
  listeners: Set<(projection: ProjectionResult) => void>
  /** 代数：登出 / 重新加载会自增，迟到的 /auth/permissions 响应据此丢弃。 */
  generation: number
  pendingRefresh?: Promise<ProjectionResult>
  /** 在途刷新对应的 AT 快照：token 变了必须发起新一轮（不能复用旧请求结果）。 */
  pendingToken?: string
  lastError?: string
  /** 最近一次成功 / 尝试加载 `/auth/permissions` 的时间（refresh 事件节流用）。 */
  lastRefreshAt?: number
  /** 最近一次访问守卫 reLaunch（防同一目标 / 反弹循环）。 */
  lastAccessRedirect?: AccessRedirectRecord
  /** 会话事件监听器只注册一次（冷启动 / 重新 init 幂等）。 */
  sessionListenerRegistered?: boolean
  sessionListenerUnsubscribe?: () => void
}

function isNavigationProjectionState(value: unknown): value is NavigationProjectionState {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as NavigationProjectionState).listeners instanceof Set
  )
}

export function getNavigationProjectionState(): NavigationProjectionState {
  return getRuntimeStateSlot('navigationProjection', isNavigationProjectionState, () => ({
    listeners: new Set<(projection: ProjectionResult) => void>(),
    generation: 0,
  }))
}

export function readStoredProjection(): ProjectionResult | undefined {
  return getNavigationProjectionState().projection
}

export function storeProjection(projection: ProjectionResult | undefined): void {
  getNavigationProjectionState().projection = projection
}

export function subscribeProjection(listener: (projection: ProjectionResult) => void): () => void {
  const state = getNavigationProjectionState()
  state.listeners.add(listener)
  return () => {
    state.listeners.delete(listener)
  }
}

export function notifyProjectionListeners(projection: ProjectionResult): void {
  const state = getNavigationProjectionState()
  for (const listener of [...state.listeners]) {
    try {
      listener(projection)
    } catch (error) {
      // 单个页面订阅者异常不能中断其它页面 / tabBar 同步。
      console.warn('[miniapp-navigation] projection listener failed', error)
    }
  }
}

export function getProjectionGeneration(): number {
  return getNavigationProjectionState().generation
}

export function nextProjectionGeneration(): number {
  const state = getNavigationProjectionState()
  state.generation += 1
  return state.generation
}

/** 仅测试 / 会话重置用：清空投影、订阅与会话监听，保留代数只增不减。 */
export function clearNavigationProjectionState(): void {
  const state = getNavigationProjectionState()
  state.generation += 1
  state.projection = undefined
  state.pendingRefresh = undefined
  state.pendingToken = undefined
  state.lastError = undefined
  state.lastRefreshAt = undefined
  state.lastAccessRedirect = undefined
  state.listeners.clear()
  state.sessionListenerUnsubscribe?.()
  state.sessionListenerUnsubscribe = undefined
  state.sessionListenerRegistered = false
}
