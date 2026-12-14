#!/usr/bin/env node
/**
 * `pnpm walnut ci:local` 的入口：把 CI 的**构建类**步骤（server / admin 构建、产物冒烟、产物去密、
 * 文档死链、迁移、worker 冒烟、actionlint）按依赖顺序复刻到本机跑一遍。
 *
 * 参数原样转发：`--only=<id,...>` / `--skip=<id,...>` 从命令行直接进
 * `src/ci/local-ci.ts` 的 `main`（与 `bin/setup-env.ts` 同一个写法）。
 *
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出违规 / 2 前置条件未满足 / 3 未验证）——
 * 见 `src/lib/cli.ts`。第 3 态是「本机没装 actionlint ⇒ 那一步压根没跑」，
 */
import process from 'node:process'
import { main } from '../src/ci/local-ci.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(() => main(process.argv.slice(2)))
