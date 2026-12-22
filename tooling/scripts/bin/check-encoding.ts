#!/usr/bin/env node
/**
 * 文本编码完整性：扫 tracked ∪ untracked（未忽略）文本文件，拦非法 UTF-8 / BOM / NUL / U+FFFD / 典型 mojibake。
 *
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出违规 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
 */
import { main } from '../src/ci/check-encoding.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
