#!/usr/bin/env node
// 生成 K6 准入覆盖清单：`pnpm walnut auth:manifest [--out <path>]`。
// 退出码与输出由 runCli 统一（0 通过 / 1 查出问题 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
import { main } from '../src/auth/manifest.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(() => main())
