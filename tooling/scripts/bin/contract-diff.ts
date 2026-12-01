#!/usr/bin/env node
/**
 * 契约 breaking diff：`git show <origin/main|main>:apps/server/openapi.json` 与当前
 * `apps/server/openapi.json` 各落临时文件，跑 `oasdiff breaking --fail-on ERR`。
 *
 * oasdiff 获取按环境分派（本机二进制 → docker → 本地跳过 / CI 判红）；已批准的 breaking 由
 * `contract/oasdiff-approved-breakings.txt` 逐条放行。加 `--verbose` 打印完整清单。
 *
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 有未批准的 breaking / 2 前置条件未满足 / 3 本机
 * 不可用而跳过）—— 见 `src/lib/cli.ts`。
 */
import { main } from '../src/ci/contract-diff.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
