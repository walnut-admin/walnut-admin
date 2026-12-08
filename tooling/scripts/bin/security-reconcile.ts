#!/usr/bin/env node
/**
 * GitHub Dependabot 告警三向对账（open + auto_dismissed）：可 dismiss / 应关注 / 新增欠账 /
 * 规则漂移四张清单。
 *
 * 用法：`pnpm walnut security:reconcile [--emit-triage-rule] [--emit-osv-config]`
 * - 不给旗标：只读对账并输出四桶与不变量（不执行 dismiss；处置理由要人看着清单写到告警上）；
 * - `--emit-triage-rule`：离线生成 auto-triage 规则内容
 *   （`tooling/scripts/src/ci/dependabot-triage-rule.txt`，进仓、与真源锁步），
 *   规则只能在 GitHub 网页创建，文件只作复制源；
 * - `--emit-osv-config`：离线生成根目录 `osv-scanner.toml`（第二审计源的投影；真源仍是
 *   `audit.ignore` + audit 快照，到期后扫描复红触发季度复核）。
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出问题 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
 */
import process from 'node:process'
import { main } from '../src/ci/security-reconcile.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(() => main(process.argv.slice(2)))
