import { Logger } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DBTransactionHooksStore,
  executeAfterCommitHooks,
  registerAfterCommitHook,
  runAfterCommit,
  withAfterCommitHooks,
} from '../db.hook'
import { withQueryRunnerTransaction } from '../tx.runner'

/**
 * after-commit 钩子 helper 的判据：
 * - 仅在成功提交后执行（回调/commit 失败丢弃全部钩子）；
 * - 每个 hook 恰好执行一次，hook 失败只记日志、不吞后续 hook、不顶替返回值；
 * - 嵌套收集域遮蔽外层（内层钩子不泄漏进外层队列，内层回滚不影响外层）；
 * - 钩子执行时脱离事务 Hook 上下文，钩子内再次 `runAfterCommit` 内联执行（不双跑）；
 * - `withQueryRunnerTransaction({ afterCommitHooks: true })` 提交并 release 后才跑钩子。
 */
interface IFakeRunnerScript {
  commitThrows?: boolean
  releaseThrows?: boolean
  rollbackThrows?: boolean
}

function createFakeRunner(script: IFakeRunnerScript = {}) {
  const calls: string[] = []
  const state = { active: false, released: false }
  const manager = {
    query: vi.fn(async (sql: string) => {
      calls.push(`query:${sql}`)
      return []
    }),
  }

  const runner = {
    get isTransactionActive() {
      return state.active
    },
    async connect() {
      calls.push('connect')
    },
    async startTransaction() {
      calls.push('start')
      state.active = true
    },
    async commitTransaction() {
      calls.push('commit')
      if (script.commitThrows === true) {
        throw new Error('commit boom')
      }
      state.active = false
    },
    async rollbackTransaction() {
      calls.push('rollback')
      if (script.rollbackThrows === true) {
        throw new Error('rollback boom')
      }
      state.active = false
    },
    async release() {
      calls.push('release')
      state.released = true
      if (script.releaseThrows === true) {
        throw new Error('release boom')
      }
    },
    async query(sql: string) {
      calls.push(`query:${sql}`)
    },
    manager,
  }

  return {
    runner,
    calls,
    manager,
    dataSource: { createQueryRunner: vi.fn(() => runner) } as never,
  }
}

describe('db.hook：runAfterCommit / strict register / withAfterCommitHooks', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('在事务上下文内入队且不立即执行；出队后按注册顺序执行一次', async () => {
    const order: string[] = []
    const hooks: Array<() => Promise<void>> = []

    await DBTransactionHooksStore.run(hooks, async () => {
      await runAfterCommit(async () => {
        order.push('first')
      })
      await runAfterCommit(async () => {
        order.push('second')
      })
      registerAfterCommitHook(async () => {
        order.push('strict')
      })
      expect(order).toEqual([])
      expect(hooks).toHaveLength(3)
    })

    expect(order).toEqual([])
    await executeAfterCommitHooks(hooks)
    expect(order).toEqual(['first', 'second', 'strict'])

    // 队列快照后清空并终结：重复执行是 no-op（防双跑），迟到 push 不再进入死队列
    expect(hooks).toHaveLength(0)
    await executeAfterCommitHooks(hooks)
    expect(order).toEqual(['first', 'second', 'strict'])
  })

  it('withAfterCommitHooks：成功执行钩子一次；失败丢弃钩子并原样抛出', async () => {
    const hook = vi.fn(async () => undefined)

    await expect(
      withAfterCommitHooks(async () => {
        await runAfterCommit(hook)
        return 'ok'
      }),
    ).resolves.toBe('ok')
    expect(hook).toHaveBeenCalledOnce()

    const failedHook = vi.fn(async () => undefined)
    await expect(
      withAfterCommitHooks(async () => {
        await runAfterCommit(failedHook)
        throw new Error('rollback')
      }),
    ).rejects.toThrow('rollback')
    expect(failedHook).not.toHaveBeenCalled()
  })

  it('strict registerAfterCommitHook 在无事务上下文时抛错；lenient runAfterCommit 内联执行', async () => {
    expect(() => registerAfterCommitHook(async () => undefined)).toThrow(
      /registerAfterCommitHook\(\) must be called within a transaction/,
    )

    const inline = vi.fn(async () => undefined)
    await runAfterCommit(inline)
    expect(inline).toHaveBeenCalledOnce()
  })

  it('钩子失败只记日志：后续钩子仍执行、结果仍返回、错误走 logger', async () => {
    const logger = { error: vi.fn() }
    const after = vi.fn(async () => undefined)

    await expect(
      withAfterCommitHooks(async () => {
        await runAfterCommit(async () => {
          throw new Error('hook boom')
        })
        await runAfterCommit(after)
        return 'value'
      }, logger),
    ).resolves.toBe('value')

    expect(logger.error).toHaveBeenCalledOnce()
    expect(after).toHaveBeenCalledOnce()
  })

  it('钩子执行期间脱离事务 ALS：钩子内 runAfterCommit 内联执行，不双跑/不悬挂', async () => {
    const order: string[] = []
    const outerHooks: Array<() => Promise<void>> = []
    let storeInsideHook: unknown = 'unset'

    await DBTransactionHooksStore.run(outerHooks, async () => {
      const innerHooks: Array<() => Promise<void>> = []
      await DBTransactionHooksStore.run(innerHooks, async () => {
        await runAfterCommit(async () => {
          order.push('hook-start')
          storeInsideHook = DBTransactionHooksStore.getStore()
          await runAfterCommit(async () => {
            order.push('inline-nested')
          })
          order.push('hook-end')
        })
      })
      await executeAfterCommitHooks(innerHooks)
    })

    expect(order).toEqual(['hook-start', 'inline-nested', 'hook-end'])
    expect(storeInsideHook).toBeUndefined()
    expect(outerHooks).toHaveLength(0)
  })

  it('嵌套收集域 compose：内层成功合并进外层队列（外层提交后才跑）；内层回滚丢弃自己的钩子', async () => {
    const order: string[] = []
    const outerHooks: Array<() => Promise<void>> = []

    await DBTransactionHooksStore.run(outerHooks, async () => {
      await runAfterCommit(async () => {
        order.push('outer')
      })

      await withAfterCommitHooks(async () => {
        await runAfterCommit(async () => {
          order.push('inner-success')
        })
      })
      // 外层提交前不执行内层钩子（旧实现会在这里提前跑）
      expect(order).toEqual([])
      expect(outerHooks).toHaveLength(2)

      await expect(
        withAfterCommitHooks(async () => {
          await runAfterCommit(async () => {
            order.push('inner-rollback')
          })
          throw new Error('inner rollback')
        }),
      ).rejects.toThrow('inner rollback')
    })

    expect(order).toEqual([])
    expect(outerHooks).toHaveLength(2)
    await executeAfterCommitHooks(outerHooks)
    expect(order).toEqual(['outer', 'inner-success'])
  })

  it('外层回滚：内层 helper 的钩子已合并进外层队列，随外层丢弃不执行', async () => {
    const fake = createFakeRunner()
    const order: string[] = []
    const innerHook = vi.fn(async () => {
      order.push('inner')
    })

    await expect(
      withQueryRunnerTransaction(
        fake.dataSource,
        async () => {
          await runAfterCommit(async () => {
            order.push('outer')
          })
          await withAfterCommitHooks(async () => {
            await runAfterCommit(innerHook)
          })
          // 内层 helper 成功返回但外层事务失败 → 两者都不能执行
          expect(order).toEqual([])
          throw new Error('outer rollback')
        },
        { afterCommitHooks: true },
      ),
    ).rejects.toThrow('outer rollback')

    expect(order).toEqual([])
    expect(innerHook).not.toHaveBeenCalled()
    expect(fake.calls).toEqual(['connect', 'start', 'rollback', 'release'])
  })

  it('detached async 任务继承 store：队列终结后迟到 runAfterCommit 内联执行一次，不双跑/不悬挂', async () => {
    const immediate = vi.fn(async () => undefined)
    const late = vi.fn(async () => undefined)
    let detachedDone: Promise<void> | undefined

    await withAfterCommitHooks(async () => {
      await runAfterCommit(immediate)
      detachedDone = new Promise<void>((resolve) => {
        setTimeout(() => {
          void runAfterCommit(late).finally(resolve)
        }, 0)
      })
    })

    expect(immediate).toHaveBeenCalledOnce()
    await detachedDone
    expect(late).toHaveBeenCalledOnce()
    // 队列已清空；再次执行不会重放
    expect(immediate).toHaveBeenCalledOnce()
    expect(late).toHaveBeenCalledOnce()
  })

  it('detached strict register 在队列终结后视为无事务上下文并抛错', async () => {
    let detached: Promise<unknown> | undefined

    await withAfterCommitHooks(async () => {
      detached = new Promise((resolve) => {
        setTimeout(() => {
          try {
            registerAfterCommitHook(async () => undefined)
            resolve('no-throw')
          } catch (error) {
            resolve(error)
          }
        }, 0)
      })
    })

    await expect(detached).resolves.toBeInstanceOf(Error)
  })
})

describe('withQueryRunnerTransaction({ afterCommitHooks: true })：提交后执行语义', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('正常路径：connect/start/setup/fn/commit/release 之后才执行钩子一次', async () => {
    const fake = createFakeRunner()
    const order: string[] = []

    const result = await withQueryRunnerTransaction(
      fake.dataSource,
      async () => {
        await runAfterCommit(async () => {
          order.push(`hook:${fake.calls.join('>')}`)
        })
        order.push(`fn:${fake.calls.join('>')}`)
        return 'ok'
      },
      {
        afterCommitHooks: true,
        setup: async (manager) => {
          await manager.query('SELECT set_config(...)')
        },
      },
    )

    expect(result).toBe('ok')
    expect(order).toEqual([
      'fn:connect>start>query:SELECT set_config(...)',
      'hook:connect>start>query:SELECT set_config(...)>commit>release',
    ])
  })

  it('回调抛错：回滚丢弃钩子，钩子从未执行', async () => {
    const fake = createFakeRunner()
    const hook = vi.fn(async () => undefined)

    await expect(
      withQueryRunnerTransaction(
        fake.dataSource,
        async () => {
          await runAfterCommit(hook)
          throw new Error('handler boom')
        },
        { afterCommitHooks: true },
      ),
    ).rejects.toThrow('handler boom')

    expect(hook).not.toHaveBeenCalled()
    expect(fake.calls).toEqual(['connect', 'start', 'rollback', 'release'])
  })

  it('commit 失败：补 rollback + release 且丢弃钩子', async () => {
    const fake = createFakeRunner({ commitThrows: true })
    const hook = vi.fn(async () => undefined)

    await expect(
      withQueryRunnerTransaction(
        fake.dataSource,
        async () => {
          await runAfterCommit(hook)
          return 'never'
        },
        { afterCommitHooks: true },
      ),
    ).rejects.toThrow('commit boom')

    expect(hook).not.toHaveBeenCalled()
    expect(fake.calls).toEqual(['connect', 'start', 'commit', 'rollback', 'release'])
  })

  it('release 自身抛错只记日志：已提交事务的结果照常返回且钩子仍执行', async () => {
    const fake = createFakeRunner({ releaseThrows: true })
    const hook = vi.fn(async () => undefined)

    await expect(
      withQueryRunnerTransaction(
        fake.dataSource,
        async () => {
          await runAfterCommit(hook)
          return 'committed'
        },
        { afterCommitHooks: true },
      ),
    ).resolves.toBe('committed')

    expect(hook).toHaveBeenCalledOnce()
    expect(fake.calls).toEqual(['connect', 'start', 'commit', 'release'])
  })

  it('未开启选项：保持旧行为（runAfterCommit 在事务内就地执行）', async () => {
    const fake = createFakeRunner()
    const order: string[] = []

    await withQueryRunnerTransaction(fake.dataSource, async () => {
      await runAfterCommit(async () => {
        order.push(`hook:${fake.calls.join('>')}`)
      })
      order.push(`fn:${fake.calls.join('>')}`)
    })

    expect(order).toEqual(['hook:connect>start', 'fn:connect>start'])
  })
})
