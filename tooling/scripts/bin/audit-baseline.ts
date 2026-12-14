#!/usr/bin/env node
/**
 * 生成依赖审计快照（`pnpm audit --json` → `tooling/scripts/src/ci/audit-baseline.json`）。
 *
 * 用法：`pnpm walnut audit:baseline [--reason "<指向 dependency-exceptions.yaml / 残余注释 / 处置决定的指针>"]`
 * 快照已存在时保留逐条 reason；新条目在交互终端里提示输入一次，非交互环境必须给 --reason。
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出问题 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
 */
import process from 'node:process'
import { mainBaseline } from '../src/ci/audit-gate.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(() => mainBaseline(process.argv.slice(2)))
