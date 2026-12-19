import type { SessionEndReason } from './types'

/**
 * 端 wrapper 的默认 refresh 超时（毫秒）：防半死连接长期占用单飞 / Web Lock。
 * 三端组合根在 `RefreshOptions.timeoutMs` 缺省时注入；调用方仍可显式传 `timeoutMs: 0`
 * 关闭（或更大的值），SDK 本身不设默认（机制保持中立）。
 */
export const DEFAULT_REFRESH_TIMEOUT_MS = 15_000

/**
 * 刷新失败分类器（从 `@walnut/auth-sdk` 迁出的端口形状）：
 * 返回清态原因，或 `null` 表示保留会话。错误码判定归端 adapter / 本包策略，SDK 不内置码表。
 */
export type RefreshFailureClassifier = (
  error: unknown,
  context: { clearOnFailure: boolean },
) => SessionEndReason | null

/** 一次 refresh 的陈旧守卫快照：version / 起始 AT 被新登录或清理改变 → 不再重试 / 不再清态。 */
export interface RefreshGuard {
  version: number
  accessToken: string
}

export interface RefreshWithPolicyOptions<TResult> {
  /**
   * 发起**一次** SDK refresh（单飞 / 锁 / 版本 / 陈旧守卫 / 落盘 / 事件在 SDK）。
   * `afterCommit` 由本层包装后传入，用于区分「刷新失败」与「成功后副作用失败」。
   */
  refresh: (afterCommit?: (snapshot: TResult) => Promise<void> | void) => Promise<TResult>
  /** 成功提交后的端侧副作用；抛错不参与重试 / 失败分类。 */
  afterCommit?: (snapshot: TResult) => Promise<void> | void
  /** 读取当前会话 guard（`{ version, accessToken }`）；重试前 / 清态前比较。 */
  readGuard: () => RefreshGuard
  /** 陈旧窗口里返回「当前快照」而不是抛错（对齐旧 SDK 在等待重试期间被新登录作废的行为）。 */
  readSnapshot?: () => TResult
  /** 显式清本地会话（通常是 `client.clearSession(reason)`）；不发 HTTP / 不导航。 */
  clearSession: (reason: SessionEndReason) => Promise<void>
  /** 是否重试：如 `isRotateRaceError`。最多重试 1 次（预算由本层固定）。 */
  shouldRetry?: (error: unknown) => boolean
  /** 重试前等待（ms；admin 旧语义 60）。 */
  retryDelayMs?: number
  /** 重试前回调（遥测；旧 SDK 的 `refresh:rotate-race` 事件可由端转成自己的观测）。 */
  onRetry?: (attempt: number) => void
  /** 失败 → 是否清态 / 清态原因；不提供时 `clearOnFailure:true` → `'expired'`，否则保留。 */
  classifyFailure?: RefreshFailureClassifier
  clearOnFailure?: boolean
  /** 测试注入；默认 `setTimeout`。 */
  sleep?: (ms: number) => Promise<void>
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/**
 * 成功副作用抛错的全局标记：`afterCommit` 在 SDK 单飞内只由首个调用方执行，错误会同时抛给
 * 所有等待同一 flight 的 `refreshWithPolicy` 调用；共享标记确保其它包装层也不重试 / 不分类。
 */
const AFTER_COMMIT_FAILURES = new WeakSet<object>()

/**
 * refresh 的业务策略外壳（从 auth-sdk 迁出）：重试一次（会话陈旧则返回当前快照）、
 * 失败按 classifier 清态（会话陈旧则不碰新会话）、afterCommit 抛错不重试 / 不分类。
 * SDK 只做一次 issue + merge + 版本 / 陈旧守卫 + 单飞；三端组合根包在 `client.refresh` 外层。
 */
export async function refreshWithPolicy<TResult>(
  options: RefreshWithPolicyOptions<TResult>,
): Promise<TResult> {
  const guard = options.readGuard()
  const isStale = (): boolean => {
    try {
      const current = options.readGuard()
      return current.version !== guard.version || current.accessToken !== guard.accessToken
    } catch {
      return false
    }
  }

  const isHookFailure = (error: unknown): boolean =>
    typeof error === 'object' && error !== null && AFTER_COMMIT_FAILURES.has(error)

  const runOnce = (): Promise<TResult> => {
    if (options.afterCommit === undefined) return options.refresh()
    const afterCommit = options.afterCommit
    return options.refresh(async (snapshot) => {
      try {
        await afterCommit(snapshot)
      } catch (error) {
        if (typeof error === 'object' && error !== null) AFTER_COMMIT_FAILURES.add(error)
        throw error
      }
    })
  }

  let attempt = 0
  for (;;) {
    try {
      return await runOnce()
    } catch (error) {
      if (isHookFailure(error)) throw error

      if (attempt === 0 && options.shouldRetry?.(error) === true) {
        attempt += 1
        options.onRetry?.(attempt)
        const delayMs = options.retryDelayMs ?? 0
        if (delayMs > 0) await (options.sleep ?? defaultSleep)(delayMs)
        if (isStale()) {
          if (options.readSnapshot !== undefined) return options.readSnapshot()
          throw error
        }
        continue
      }

      if (isStale()) throw error

      const reason = options.classifyFailure
        ? options.classifyFailure(error, { clearOnFailure: options.clearOnFailure === true })
        : options.clearOnFailure === true
          ? 'refresh-expired'
          : null
      if (reason !== null) await options.clearSession(reason)
      throw error
    }
  }
}
