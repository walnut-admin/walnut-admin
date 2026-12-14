#!/usr/bin/env node
/**
 * 只读审计：列出绑定到 `root` / `developer` 角色的非内置账号 junction。
 *
 * 退出码由 `runCli` 统一（0 无遗留 / 1 发现需要人工复核的行 / 2 前置条件未满足）。
 * 本命令不生成 DELETE、不写库；人工复核后按权限 runbook 处理。
 */
import { main } from '../src/db/junction-audit.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
