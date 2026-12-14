#!/usr/bin/env node
/**
 * 一次性迁移：admin 存量登录手机号 / 邮箱（`purpose='login'`）重写成 canonical。
 *
 * 默认 dry-run；`--apply --yes` 才在单事务里重写 `value` / `value_hash` / `masked_value`。
 * 重复组 / 无法处理行 / 写失败 / 审计后数据变化都 abort（回滚），不静默挑一行；password 行不动。
 *
 * 退出码由 `runCli` 统一（0 成功或无变化 / 1 检出重复组或写失败 / 2 前置条件未满足）。
 */
import { main } from '../src/db/login-identifier-migrate.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
