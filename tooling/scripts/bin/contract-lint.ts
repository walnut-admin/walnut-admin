#!/usr/bin/env node
/**
 * 契约 lint：对 `apps/server/openapi.json` 跑 Spectral（`contract/spectral.yaml`），
 * finding 不在 `contract/allowlist.json` 里即判红。
 *
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 有未批准的 finding / 2 前置条件未满足 / 3 未安装 Spectral）——
 * 见 `src/lib/cli.ts`。
 */
import { main } from '../src/ci/contract-lint.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
