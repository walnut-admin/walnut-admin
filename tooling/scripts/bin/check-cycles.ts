#!/usr/bin/env node
/**
 * 前端循环依赖门禁：`apps/admin/src` + `packages/platform-web/{client,http}/src` 的运行时环必须
 * 等于 `check-cycles.ts` 里的基线（已知架构债，禁止新增）。
 *
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出违规 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
 */
import { main } from '../src/ci/check-cycles.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
