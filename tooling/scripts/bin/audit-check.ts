#!/usr/bin/env node
/**
 * 依赖审计快照门禁：当前 `pnpm audit` 命中集合必须是快照的子集（新增 (GHSA, pkg) 即红）。
 *
 * 快照缺失时给出「先跑 pnpm walnut audit:baseline 生成」的前置条件提示（退出码 2），不是 crash。
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出违规 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
 */
import { mainCheck } from '../src/ci/audit-gate.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(mainCheck)
