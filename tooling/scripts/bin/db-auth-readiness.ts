#!/usr/bin/env node
/**
 * 只读登录 readiness 门禁：DB 可达 + sys_user_identity 非空 + password 凭证可解密/自洽 +
 * root/developer/admin 账号与生效角色 + root email/phone login+security 身份齐全。
 * 默认严格（fail-closed）；`--allow-bootstrap` 只放行「identity 0 行且 root/developer 不存在」
 * 的干净新库首装态。退出码由 `runCli` 统一（0 通过 / 1 readiness 违规 / 2 前置条件不满足）。
 */
import { main } from '../src/db/auth-readiness.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
