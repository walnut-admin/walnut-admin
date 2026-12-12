/**
 * `db:audit:login-identifiers` —— 只读审计 admin 存量登录身份是否需要 canonical 迁移。
 *
 * 退出码由 `runCli` 统一（0 可迁移 / 1 有重复组或脏行 / 2 参数或环境没准备好）。
 * 本命令只查询，不写库；输出只有 user id / realm / hash 前 12 位 / 计数。
 */
import process from 'node:process'
import { Client } from 'pg'
import { line, out } from '../lib/log.ts'
import { readIdentityCryptoKeys } from './credential-check.ts'
import {
  analyzeLoginIdentities,
  assertMigrationSafe,
  formatLoginIdentityAuditReport,
  parseLoginIdentifierAuditArgs,
  readLoginIdentityRows,
} from './login-identifier-migration.ts'
import { resolvePgTarget } from './pg-conn.ts'

export async function main(): Promise<void> {
  const opts = parseLoginIdentifierAuditArgs(process.argv.slice(2))
  const { target, envFile } = resolvePgTarget(
    process.cwd(),
    opts.envFile === '' ? undefined : opts.envFile,
    opts.pgDbName,
  )
  const keys = readIdentityCryptoKeys(envFile)

  out(`目标 PG 库：${target.database}（env：${envFile}；只读审计，不写库）`)

  const pg = new Client(target)
  await pg.connect()

  let report: ReturnType<typeof analyzeLoginIdentities>
  try {
    report = analyzeLoginIdentities(await readLoginIdentityRows(pg), keys)
  } finally {
    await pg.end()
  }

  for (const reportLine of formatLoginIdentityAuditReport(report)) out(reportLine)

  assertMigrationSafe(report)

  if (report.changed === 0) {
    line('ok', `全部登录身份已是 canonical（${report.total} 行，无需迁移）`)
    return
  }

  line(
    'warning',
    `有 ${report.changed} 行待迁移。确认目标库后跑 ` +
      '`pnpm walnut db:migrate:login-identifiers --pg-db <target> --apply --yes`（默认 dry-run）。',
  )
}
