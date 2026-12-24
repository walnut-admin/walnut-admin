#!/usr/bin/env node
/**
 * `pnpm walnut deps:policy` 的 bin（离线静态门禁）。
 *
 * 退出码与输出由 `runCli` 统一：通过 / 违规 1 / 前置条件 2。
 */
import { main } from '../src/ci/deps-policy.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
