#!/usr/bin/env node
/**
 * 仓库自己的可执行面不许出现 `npx` / `npm <子命令>`：只许 `pnpm exec` / `pnpm dlx` / `node <abs path>`。
 *
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出违规 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
 */
import { main } from '../src/ci/check-no-npx.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
