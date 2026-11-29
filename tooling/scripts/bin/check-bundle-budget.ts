#!/usr/bin/env node
/**
 * 首屏载荷预算门禁：校验 `apps/admin/dist` 的入口闭包 / 登录页闭包 gzip 总量、重依赖黑名单
 * 与 sourcemap 残留。
 *
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出违规 / 2 前置条件未满足 —— 后者就是「dist 还没构建」
 * 或「登录 chunk 标记表过期」）—— 见 `src/lib/cli.ts`。
 *
 * **argv 必须转发**：`--report`（明细表）与位置参数（产物目录）都得进 `main`；
 * `runCli(main)` 会让 `main()` 收不到 `process.argv`，那些参数面就是死代码
 * （同 check-dist-secrets 的教训）。
 */
import process from 'node:process'
import { main } from '../src/ci/check-bundle-budget.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(() => main(process.argv.slice(2)))
