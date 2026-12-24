#!/usr/bin/env node
/**
 * 本地核心投影同步：重建根 `osv-scanner.toml`（离线，不读 token、不发起网络请求）。
 *
 * 用法：`pnpm walnut security:sync`（lead 负责把 `walnut-security-sync` bin 与命令表 id 接上）。
 * 旧入口 `pnpm walnut security:reconcile --emit-osv-config` 仍可用并委托到这里。
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出问题 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
 */
import process from 'node:process'
import { main } from '../src/ci/security-sync.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(() => main(process.argv.slice(2)))
