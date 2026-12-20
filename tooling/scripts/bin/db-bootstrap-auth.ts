#!/usr/bin/env node
/**
 * 新库首装收尾（随 seed-tooling 下发）：幂等创建 root / developer / admin 账号与角色绑定、
 * root 的 email/phone × login/security 联系身份，并用当前 env 写入 + 自验三个账号的 OPAQUE 口令。
 * `--dry-run` 只出计划；写库在单事务，写后 OPAQUE 握手与严格 readiness 均通过才提交。
 * 不打印口令 / 邮箱 / 手机号原文。退出码由 `runCli` 统一（0 通过 / 1 违规 / 2 前置条件未满足）。
 */
import { main } from '../src/db/bootstrap-auth.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
