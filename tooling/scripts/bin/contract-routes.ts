#!/usr/bin/env node
/**
 * 路由目录 parity 门禁（controller 路由 ↔ `@walnut/contract` 路由常量；纯 fs + 正则）。
 *
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出违规 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
 */
import { main } from '../src/ci/contract-routes.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
