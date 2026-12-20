#!/usr/bin/env node
/**
 * 文档站规范门禁：docType / 历史字眼 / 文字墙 / 巨表 / 页长 / 代码块 / 可达性 / plans 回潮。
 *
 * 用法：
 *   walnut-check-doc-norm                    硬检查（baseline 棘轮：只拦新增违规）
 *   walnut-check-doc-norm --report           只读统计，不判红
 *   walnut-check-doc-norm --write-baseline   收紧 / 重建 `doc-norm-baseline.json`
 *
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出违规 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
 */
import { main } from '../src/ci/check-doc-norm.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
