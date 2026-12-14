#!/usr/bin/env node
/**
 * 只读审计：admin 存量登录手机号 / 邮箱（`purpose='login'`）的 canonical 化状态。
 *
 * 输出总 / 待改 / 无变化 / 无法处理、重复组（同一 canonical hash 挂多行）与冲突摘要；
 * 只打印 user id / realm / hash 前 12 位，不打印明文。本命令不写库。
 *
 * 退出码由 `runCli` 统一（0 可迁移 / 1 有重复组或脏行 / 2 前置条件未满足）。
 */
import { main } from '../src/db/login-identifier-audit.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
