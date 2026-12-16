import { AsyncLocalStorage } from 'node:async_hooks'
import { Logger } from '@nestjs/common'

export type TransactionHook = () => Promise<void>

/** 仅消费清理/后置钩子失败的日志落点（业务错误不经过这里） */
export interface IWalnutTransactionHookLogger {
  error: (message: unknown) => void
}

export const DBTransactionHooksStore = new AsyncLocalStorage<TransactionHook[]>()

function resolveHookLogger(logger?: IWalnutTransactionHookLogger): IWalnutTransactionHookLogger {
  return logger ?? new Logger('WalnutTransactionHooks')
}

/**
 * 在脱离事务 Hook ALS 上下文的环境里依次执行 after-commit 钩子（仅提交成功后调用）：
 * 每个钩子独立 try/catch（失败只记日志、不阻断后续）；`exit` 避免钩子内 `runAfterCommit`
 * 被收集进已执行完/等待释放的队列（防双跑/悬挂）。
 */
export async function executeAfterCommitHooks(
  hooks: readonly TransactionHook[],
  logger?: IWalnutTransactionHookLogger,
): Promise<void> {
  if (hooks.length === 0) {
    return
  }

  const log = resolveHookLogger(logger)

  await DBTransactionHooksStore.exit(async () => {
    for (const hook of hooks) {
      try {
        await hook()
      } catch (error) {
        log.error(error)
      }
    }
  })
}

/**
 * 为一段同步/异步回调建立独立的 after-commit 钩子收集域：回调内 `runAfterCommit`
 * / `registerAfterCommitHook` 收集到队列；回调成功返回后按提交成功语义执行钩子，
 * 回调抛错则丢弃全部钩子（模拟回滚）。若外层已有事务 Hook 上下文，本域会遮蔽
 * 外层（内层钩子不泄漏进外层队列）；钩子执行时显式 `exit`，不与任何外层队列混淆。
 */
export async function withAfterCommitHooks<T>(
  fn: () => Promise<T>,
  logger?: IWalnutTransactionHookLogger,
): Promise<T> {
  const hooks: TransactionHook[] = []

  const result = await DBTransactionHooksStore.run(hooks, fn)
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
  const hooks = DBTransactionHooksStore.getStore()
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
  const hooks = DBTransactionHooksStore.getStore()
  if (hooks) {
    hooks.push(hook)
  } else {
    await hook()
  }
}
