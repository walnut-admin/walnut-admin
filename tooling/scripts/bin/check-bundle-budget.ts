#!/usr/bin/env node
/**
 * 首屏载荷预算门禁：校验 `apps/admin/dist` 初始闭包的 gzip 总量与 sourcemap 残留。
 *
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出违规 / 2 前置条件未满足 —— 后者就是「dist 还没构建」）
 * —— 见 `src/lib/cli.ts`。
 */
import { main } from '../src/ci/check-bundle-budget.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
