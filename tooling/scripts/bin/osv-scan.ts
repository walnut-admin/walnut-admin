#!/usr/bin/env node
/**
 * 第二审计源：用 osv-scanner 扫根 `pnpm-lock.yaml`（配置 = 根 `osv-scanner.toml` 投影）。
 *
 * 安装通道 / 缺失工具时的 SKIP 口径 / 为什么不扫递归目录，见 `src/ci/osv-scan.ts` 头注释。
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 未忽略的漏洞 / 2 前置条件未满足 / 3 本机没装而跳过）。
 */
import { main } from '../src/ci/osv-scan.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
