/**
 * `pnpm check`（bin `walnut-check`）—— 「本地完整检查」的组合入口。
 *
 * ## 它补的是哪条缝
 *
 * `pnpm lint` 只是 **ESLint 一条轨**（turbo run lint）；`lint:oxlint` 与 `format:check` 是命令表
 * 里另外两条，`types:check` / `test` 又各自是根脚本。于是「本地全绿」没有一个可执行的名字：
 * 人要么记一串命令，要么直接跳到 `pnpm prepush`（还把架构边界、依赖一致性、锁步一起带上）。
 * 这条命令把**静态检查的完整面**拼成一条，判据是「等价于 prepush 的静态面，但不含架构边界 /
 */

import { ChildRunError, runArgs } from '../lib/child-run.ts'
import { resolveCommandArgv } from '../lib/commands.ts'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { out } from '../lib/log.ts'
import { getPnpmBin } from '../lib/pnpm-launcher.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** 单步缺省预算：30 分钟（冷缓存下 turbo 三段加起来是分钟级；只作兜底，不作判据） */
const CHECK_BUDGET_MS = 30 * 60_000

/** 覆盖单步预算的环境变量名 */
export const CHECK_BUDGET_ENV = 'CHECK_BUDGET_MS'

export interface CheckStep {
  /** 短 id（报错与跳过后的回放用） */
  id: string
  /** 这一步在干什么（打印给人看） */
  label: string
  /** 写在可执行名字上的 argv（`lint:oxlint` 这类命令表 id 由 resolveCommandArgv 解析） */
  argv: readonly string[]
}

/**
 * 步骤表 —— **顺序即执行顺序**，第一个失败即止。
 *
 * 为什么 `turbo run lint types:check test` 合成一条 `exec turbo` 而不是三段 `run <id>`：
 * 一次 turbo 进程同时建三张任务图，少两次启动与两次缓存索引；三段任务的覆盖面与
 * `pnpm lint` / `pnpm types:check` / `pnpm test` 完全相同。
 */
export const CHECK_STEPS: readonly CheckStep[] = [
  {
    id: 'turbo',
    label: 'ESLint 轨 + 类型检查 + 测试（turbo run lint types:check test）',
    argv: ['exec', 'turbo', 'run', 'lint', 'types:check', 'test'],
  },
  {
    id: 'oxlint',
    label: 'oxlint 快速通道（correctness 兜底 + server 类型感知）',
    argv: ['lint:oxlint'],
  },
  {
    id: 'format',
    label: '格式检查（oxfmt --check，唯一真源）',
    argv: ['format:check'],
  },
]

/**
 * 跑完整检查。
 *
 * 失败口径：子进程非零 / 超时 → `ChildRunError`（`exitCode` 1）；本机没有 pnpm → `PreconditionError`。
 * 前者是「检出问题」，后者是「环境没准备好」，与 prepush 同一套四态口径（见 `lib/errors.ts`）。
 */
export async function main(): Promise<void> {
  let bin: string
  try {
    bin = getPnpmBin()
  } catch (error) {
    throw new PreconditionError(
      `找不到 pnpm 可执行文件：${error instanceof Error ? error.message : String(error)}`,
    )
  }

  for (const [index, step] of CHECK_STEPS.entries()) {
    out(`第 ${index + 1}/${CHECK_STEPS.length} 步：${step.label}`)
    try {
      await runArgs(bin, resolveCommandArgv(step.argv), {
        cwd: REPO_ROOT,
        budgetDefaultMs: CHECK_BUDGET_MS,
        budgetEnv: CHECK_BUDGET_ENV,
      })
    } catch (error) {
      if (error instanceof ChildRunError) {
        throw new ViolationError(`第 ${index + 1} 步失败（${step.id}）：${error.message}`)
      }
      throw error
    }
  }

  out(`\n${CHECK_STEPS.length} 步全部通过。`)
}
