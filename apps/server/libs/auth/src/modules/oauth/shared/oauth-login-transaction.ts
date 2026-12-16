import { DBTransactionHooksStore } from '@walnut-server/db'

/**
 * 为 service 自管显式事务补齐 @WalnutTx 的 after-commit 钩子：回调内 `runAfterCommit`
 * 收集到当前 ALS，提交成功后逐个执行（失败只记日志），回滚则不执行。
 * `withQueryRunnerTransaction` 不建 `DBTransactionHooksStore`，故需本包装；消费者是
 * Google / Gitee / GitHub 的 service 自有 system RLS 登录事务（guard 只验签/换 profile）。
 */
export async function runWithAfterCommitHooks<T>(
  fn: () => Promise<T>,
  logger: { error: (message: unknown) => void },
): Promise<T> {
  const hooks: Array<() => Promise<void>> = []

  const result = await DBTransactionHooksStore.run(hooks, fn)

  await DBTransactionHooksStore.exit(async () => {
    for (const hook of hooks) {
      try {
        await hook()
      } catch (error) {
        logger.error(error)
      }
    }
  })

  return result
}
