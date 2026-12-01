#!/usr/bin/env node
/**
 * spec 路由覆盖率门禁（扫描出的 controller 路由 ⊆ `apps/server/openapi.json` paths）。
 *
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出违规 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
 */
import { main } from '../src/ci/contract-coverage.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
