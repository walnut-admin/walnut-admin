import { AsyncLocalStorage } from 'node:async_hooks'
import { Logger } from '@nestjs/common'

export type TransactionHook = () => Promise<void>

/** 仅消费清理/后置钩子失败的日志落点（业务错误不经过这里） */
export interface IWalnutTransactionHookLogger {
  error: (message: unknown) => void
}

export const DBTransactionHooksStore = new AsyncLocalStorage<TransactionHook[]>()

/**
 * 已终结（已提交执行 / 已回滚丢弃）的钩子队列。队列快照后立即清空并登记于此：
 * - 迟到的 `runAfterCommit`（脱离主流程的 async 任务仍继承同一 store）看到终结态时
 *   按「无事务上下文」内联执行一次，不再塞进不会再被消费的队列（也不会双跑）；
 * - 迟到的 strict `registerAfterCommitHook` 视为没有活跃事务上下文并抛错。
 */
const finalizedHookQueues = new WeakSet<TransactionHook[]>()

function resolveHookLogger(logger?: IWalnutTransactionHookLogger): IWalnutTransactionHookLogger {
  return logger ?? new Logger('WalnutTransactionHooks')
}

/** 当前活跃（未终结）的事务钩子队列；无上下文或已终结返回 undefined */
function activeHookQueue(): TransactionHook[] | undefined {
  const hooks = DBTransactionHooksStore.getStore()
  if (hooks === undefined || finalizedHookQueues.has(hooks)) return undefined
  return hooks
}

/**
 * 在脱离事务 Hook ALS 上下文的环境里依次执行 after-commit 钩子（仅提交成功后调用）：
 * 每个钩子独立 try/catch（失败只记日志、不阻断后续）；`exit` 避免钩子内 `runAfterCommit`
 * 被收集进已执行完/等待释放的队列（防双跑/悬挂）。
 * 执行前先快照并清空/终结输入队列：重复调用不会重放同一批钩子，迟到 push 不会再被消费。
 */
export async function executeAfterCommitHooks(
  hooks: readonly TransactionHook[],
  logger?: IWalnutTransactionHookLogger,
): Promise<void> {
  const pending = [...hooks]
  // 清空原队列并标记终结（调用方传进来的数组若被 detached async 任务持有也不再生效）
  ;(hooks as TransactionHook[]).length = 0
  finalizedHookQueues.add(hooks as TransactionHook[])

  if (pending.length === 0) {
    return
  }

  const log = resolveHookLogger(logger)

  await DBTransactionHooksStore.exit(async () => {
    for (const hook of pending) {
      try {
        await hook()
      } catch (error) {
        log.error(error)
      }
    }
  })
}

/** 丢弃（回滚语义）并终结钩子队列：已收集钩子不执行，迟到 push 不再进入死队列。 */
export function discardAfterCommitHooks(hooks: readonly TransactionHook[]): void {
  ;(hooks as TransactionHook[]).length = 0
  finalizedHookQueues.add(hooks as TransactionHook[])
}

/**
 * 建立 after-commit 钩子收集域：回调内收集，回调失败丢弃；无外层队列时提交后立即执行；
 * 有外层活跃队列时合并进外层（随外层提交执行 / 回滚丢弃），不遮蔽外层、不提前执行。
 */
export async function withAfterCommitHooks<T>(
  fn: () => Promise<T>,
  logger?: IWalnutTransactionHookLogger,
): Promise<T> {
  const outer = activeHookQueue()
  const hooks: TransactionHook[] = []

  let result: T
  try {
    result = await DBTransactionHooksStore.run(hooks, fn)
  } catch (error) {
    discardAfterCommitHooks(hooks)
    throw error
  }

  if (outer !== undefined && !finalizedHookQueues.has(outer)) {
    // 合并到外层队列：由外层提交出口统一执行/丢弃
    outer.push(...hooks)
    hooks.length = 0
    return result
  }

  await executeAfterCommitHooks(hooks, logger)
  return result
}

/**
 * Registers a hook to be executed after the current database transaction commits.；This is the **strict** variant — it assumes the caller is guaranteed to be running inside a transaction interceptor context. If no transaction context is found, it throws immediately to surface the misuse as early as possible.
 * Use this when the hook MUST be deferred until after commit and running it outside a transaction would be a programming error (e.g., sending an event that must only fire after data is durably persisted).
 * @param hook - Async callback to invoke after the transaction successfully commits.
 * @throws {Error} If called outside of a transaction interceptor context.
 */
export function registerAfterCommitHook(hook: TransactionHook): void {
  const hooks = activeHookQueue()
  if (!hooks) {
    throw new Error(
      'registerAfterCommitHook() must be called within a transaction interceptor context. ' +
        'If the transaction context is optional, use runAfterCommit() instead.',
    )
  }
  hooks.push(hook)
}

/**
 * Schedules a hook to run after the current transaction commits, or runs it immediately if no transaction context is active.
 * This is the **lenient** variant designed for service-layer code that may be invoked both within and outside a transaction (e.g., called directly from a scheduled job, a non-transactional endpoint, or nested inside a transactional one).；Behavior:
 * **Inside a transaction**: the hook is pushed onto the commit queue and will be executed by the interceptor after the transaction successfully commits.The current call returns immediately without blocking.；**Outside a transaction**: the hook is awaited inline before returning.
 * @param hook - Async callback to invoke after commit, or immediately if no transaction is active.
 */
export async function runAfterCommit(hook: TransactionHook): Promise<void> {
  const hooks = activeHookQueue()
  if (hooks) {
    hooks.push(hook)
  } else {
    await hook()
  }
}
