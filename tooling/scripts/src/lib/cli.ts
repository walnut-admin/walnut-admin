/**
 * CLI 入口的**唯一形态**：bins 只写 `await runCli(main)`，别的什么都不写。
 *
 * ## 它收敛的是什么
 *
 * 在这之前，每个 bin 都是一行 `process.exit(main())`，而每个 `main()` 各自
 * `console.error(...)` + `return 1` / `return 2` —— 于是**「哪一类失败 → 哪个退出码」这件事
 * 被抄了十几遍**，且抄法还不一致（有的地方 catch 住自己算，有的地方直接把 2 当返回值）。
 * 现在（**四态**：通过 / 违规 / 前置未满足 / **未验证**）：
 */

import process from 'node:process'

import { PreconditionError, SKIPPED_EXIT_CODE, SkippedError, ViolationError } from './errors.ts'
import { line, lineErr } from './log.ts'

/** 一个 CLI 命令的主体：正常返回即通过；失败**抛**，不要自己定退出码 */
export type CliMain = () => number | void | Promise<number | void>

/** 跑一个 CLI 命令，把结果映射成退出码（映射规则见文件头那张表） */
export async function runCli(main: CliMain): Promise<void> {
  try {
    const returned = await main()
    // 兼容「main 返回 0」的老写法；返回非 0 的写法已被淘汰（失败要抛）
    process.exitCode = typeof returned === 'number' ? returned : 0
  } catch (error) {
    if (error instanceof PreconditionError) {
      lineErr('violation', `前置条件未满足：${error.message}`)
      process.exitCode = 2
      return
    }
    if (error instanceof ViolationError) {
      lineErr('violation', error.message)
      process.exitCode = 1
      return
    }
    // 「未验证」走 **stdout**：它是正常叙述（这一步按设计没跑），不是出事了的诊断。
    // 但退出码必须区别于 0 —— 否则「跳过」在机器眼里就是「通过」。
    if (error instanceof SkippedError) {
      line('skipped', error.message)
      process.exitCode = SKIPPED_EXIT_CODE
      return
    }
    // 其余一律 1：这是**脚本自己**出问题，不是让人去修前置条件
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
    lineErr('violation', `脚本自己出错了（这不是检出违规，是本工具的问题）：\n${message}`)
    process.exitCode = 1
  }
}
