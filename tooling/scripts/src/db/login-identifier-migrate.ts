/**
 * `db:migrate:login-identifiers` —— 一次性把 admin 存量登录身份重写成 canonical。
 *
 * 默认 dry-run；`--apply` 只打印将改写的行数并要求 `--yes`，`--apply --yes` 才写库。
 * 重复组 / 无法处理行在进事务前 abort；事务内加表锁重读重算，与审计快照不一致也 abort。
 * password 行不在 SELECT / UPDATE 的范围内。退出码由 `runCli` 统一（0 / 1 / 2）。
 */
import process from 'node:process'
import { Client } from 'pg'
import { PreconditionError } from '../lib/errors.ts'
import { line, out } from '../lib/log.ts'
import { readIdentityCryptoKeys } from './credential-check.ts'
import {
  analyzeLoginIdentities,
  applyLoginIdentityMigration,
  assertMigrationSafe,
  formatLoginIdentityAuditReport,
  parseLoginIdentifierMigrateArgs,
  readLoginIdentityRows,
} from './login-identifier-migration.ts'
import { resolvePgTarget } from './pg-conn.ts'

export async function main(): Promise<void> {
  const opts = parseLoginIdentifierMigrateArgs(process.argv.slice(2))
  const { target, envFile } = resolvePgTarget(
    process.cwd(),
    opts.envFile === '' ? undefined : opts.envFile,
    opts.pgDbName,
  )
  const keys = readIdentityCryptoKeys(envFile)

  out(
    `目标 PG 库：${target.database}（env：${envFile}；模式：${
      opts.apply ? 'apply' : 'dry-run'
    }，password 行不动）`,
  )

  const pg = new Client(target)
  await pg.connect()

  try {
    const report = analyzeLoginIdentities(await readLoginIdentityRows(pg), keys)

    for (const reportLine of formatLoginIdentityAuditReport(report)) out(reportLine)

    assertMigrationSafe(report)

    if (report.changed === 0) {
      line('ok', `全部登录身份已是 canonical（${report.total} 行，无需迁移）`)
      return
    }

    if (!opts.apply) {
      line(
        'warning',
        `dry-run：将重写 ${report.changed} 行。确认目标库后加 --apply --yes 才会写库。`,
      )
      return
    }

    if (!opts.yes) {
      throw new PreconditionError(
        `--apply 需要 --yes 显式确认（将重写 ${report.changed} 行；未写库）`,
      )
    }

    out(`开始迁移 ${report.changed} 行（单事务 + SHARE ROW EXCLUSIVE 表锁）`)

    const applied = await applyLoginIdentityMigration(pg, keys, report)

    line('ok', `已迁移 ${applied} 行。请重跑 db:audit:login-identifiers 确认「待改」为 0。`)
  } finally {
    await pg.end()
  }
}
