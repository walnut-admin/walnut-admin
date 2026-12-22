#!/usr/bin/env node
/**
 * 验证证据覆盖：错误码矩阵 ↔ docs 引用 ↔ 策略键 / Guard 文件；死链 / 孤儿媒体 / 可达性。
 *
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出违规 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
 */
import { main } from '../src/ci/check-verification-evidence.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
