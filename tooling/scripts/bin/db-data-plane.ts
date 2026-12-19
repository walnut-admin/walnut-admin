#!/usr/bin/env node
/**
 * 数据库数据平面（Demo→Prod / Prod→Demo / schema-diff / restore / check-bundle / check-migrations）。
 *
 * 默认 dry-run；`--apply` 才写。协议见 ignored 的 `db-data-planes-plan.md`，决策见 ADR-0050 与 `backend/postgresql.md`。
 * 退出码沿用 `runCli`：0 通过 / 1 检出违规 / 2 前置条件未满足 / 3 未验证。
 */
import { main } from '../src/db/data-planes/main.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
