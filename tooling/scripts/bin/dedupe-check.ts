#!/usr/bin/env node
/**
 * 锁文件去重卫生门禁：`pnpm dedupe --check` + 信息性重复统计。
 *
 * 退出码：0 没有可去重项；1 有可去重项（改锁文件即可）；2 前置条件未满足（pnpm / 锁文件缺失）。
 * 退出码与输出由 `runCli` 统一（见 `src/lib/cli.ts`）。
 */
import { mainDedupeCheck } from '../src/ci/dedupe-check.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(mainDedupeCheck)
