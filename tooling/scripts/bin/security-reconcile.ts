#!/usr/bin/env node
/**
 * GitHub Dependabot open alerts 只读对账：可 dismiss / 应关注 / 新增欠账三张清单。
 *
 * 不执行 dismiss（处置理由要人看着清单写到告警上）；方法与理由映射见文档站 dependency-security 页。
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出问题 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
 */
import { main } from '../src/ci/security-reconcile.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
