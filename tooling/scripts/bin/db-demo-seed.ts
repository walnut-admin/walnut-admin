#!/usr/bin/env node
/**
 * Demo 模板数据生成 / 校验 / 隔离库实测入口。
 *
 *   node tooling/scripts/bin/db-demo-seed.ts [--out apps/server/db/demo] [--as-of ISO] [--seed text]
 *   node tooling/scripts/bin/db-demo-seed.ts --apply --db walnut_demo_verify --yes [--report <file>]
 *   node tooling/scripts/bin/db-demo-seed.ts --verify-db --db walnut_demo_verify [--report <file>]
 *
 * 退出码由 runCli 统一：0 通过 / 1 查出违规 / 2 前置条件未满足。
 * 写库只允许 `walnut_demo_*` 隔离库，且必须显式 `--db` + `--yes`；绝不读默认 DATABASE_PG_NAME 作为写入目标。
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { Client } from 'pg'
import { buildDemoDataset } from '../src/db/demo-seed/build/dataset.ts'
import { diffAgainstFresh, readBundle, writeBundle } from '../src/db/demo-seed/bundle.ts'
import {
  BASE_SEED_DIR,
  DEFAULT_AS_OF,
  DEFAULT_OUT_DIR,
  DEMO_SEED,
  MIN_AS_OF,
  TABLE_SPECS,
} from '../src/db/demo-seed/constants.ts'
import {
  applyDemoBundle,
  assertIsolatedDbName,
  renderVerificationReport,
  verifyDemoDb,
} from '../src/db/demo-seed/db.ts'
import { composeBundle } from '../src/db/demo-seed/manifest.ts'
import { sha256Hex } from '../src/db/demo-seed/prng.ts'
import { parseIso } from '../src/db/demo-seed/time.ts'
import { loadBaseSeedRefs, validateDataset } from '../src/db/demo-seed/validate.ts'
import { resolvePgTarget } from '../src/db/pg-conn.ts'
import { runCli } from '../src/lib/cli.ts'
import { PreconditionError, ViolationError } from '../src/lib/errors.ts'
import { line, out } from '../src/lib/log.ts'

interface CliOptions {
  mode: 'generate' | 'check' | 'apply' | 'verify-db' | 'help'
  outDir: string
  asOf: string
  seed: string
  db?: string
  yes: boolean
  report?: string
}

const USAGE = `用法：
  node tooling/scripts/bin/db-demo-seed.ts [--out <dir>] [--as-of <ISO>] [--seed <text>]
      生成 bundle（默认 apps/server/db/demo：16 个表 JSON + manifest.json）
  ... --check [--out <dir>] [--as-of <ISO>] [--seed <text>]
      只读：重新生成并与磁盘逐字节比对 + manifest/hash/不变量校验
  ... --apply --db walnut_demo_xxx --yes [--report <file>] [--as-of <ISO>] [--seed <text>]
      仅在已迁移+已播 base seed 的隔离库事务内写入（幂等），随后校验并跑演示查询
  ... --verify-db --db walnut_demo_xxx [--report <file>]
      只读校验 + 演示查询
  ... --help

约定：
  --as-of 缺省 ${DEFAULT_AS_OF}（2026-12-18 22:30 +08:00），只能 ≥ ${MIN_AS_OF}
  --seed 缺省 ${DEMO_SEED}
  写库只允许 walnut_demo_*（如 walnut_demo_verify），绝不写 dev walnut_pg / Prod`

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    mode: 'generate',
    outDir: DEFAULT_OUT_DIR,
    asOf: DEFAULT_AS_OF,
    seed: DEMO_SEED,
    yes: false,
  }
  const modes = new Set<string>()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    const next = (): string => {
      const value = argv[++i]
      if (value === undefined) throw new PreconditionError(`${arg} 后面缺参数值`)
      return value
    }
    switch (arg) {
      case '--help':
      case '-h':
        modes.add('help')
        break
      case '--check':
        modes.add('check')
        break
      case '--apply':
        modes.add('apply')
        break
      case '--verify-db':
        modes.add('verify-db')
        break
      case '--out':
        options.outDir = next()
        break
      case '--as-of':
        options.asOf = next()
        break
      case '--seed':
        options.seed = next()
        break
      case '--db':
        options.db = next()
        break
      case '--yes':
        options.yes = true
        break
      case '--report':
        options.report = next()
        break
      default:
        throw new PreconditionError(
          `未知参数 ${arg}（--help 查看支持项：--out / --as-of / --seed / --check / --apply / --verify-db / --db / --yes / --report）`,
        )
    }
  }
  const modeList = [...modes]
  if (modeList.includes('help')) {
    options.mode = 'help'
    return options
  }
  if (modeList.length > 1) {
    throw new PreconditionError(
      `--check / --apply / --verify-db 只能三选一（收到 ${modeList.join(', ')}）`,
    )
  }
  if (modeList.length === 1) options.mode = modeList[0] as CliOptions['mode']
  return options
}

function validateOptions(options: CliOptions): void {
  let asOfMs: number
  try {
    asOfMs = parseIso(options.asOf, '--as-of').getTime()
  } catch (error) {
    throw new PreconditionError(error instanceof Error ? error.message : String(error))
  }
  if (asOfMs < parseIso(MIN_AS_OF, 'MIN_AS_OF').getTime()) {
    throw new PreconditionError(
      `--as-of 不能早于 ${MIN_AS_OF}（固定历史日期会落到锚点之后）；默认锚点是 ${DEFAULT_AS_OF}`,
    )
  }
  if (options.seed.trim() === '') throw new PreconditionError('--seed 不能为空')
}

function buildOptions(options: CliOptions): { seed: string; asOf: string } {
  return { seed: options.seed, asOf: parseIso(options.asOf, '--as-of').toISOString() }
}

function printStats(stats: ReturnType<typeof validateDataset>['stats']): void {
  out(
    `  登录日志：${stats.auth.total} 行（成功 ${stats.auth.success} / 失败 ${stats.auth.failure}），` +
      `${stats.auth.users} 个用户 / ${stats.auth.days} 天 / ${stats.auth.clients} 种客户端`,
  )
  out(
    `  操作日志：${stats.operate.total} 行（成功 ${stats.operate.success} / 失败 ${stats.operate.failure}），` +
      `${stats.operate.actors} 个操作者 / ${stats.operate.operations} 种 operation / ${stats.operate.titles} 种 title`,
  )
  out(
    `  设备：${stats.devices.total} 台（在线 ${stats.devices.active} / 锁定 ${stats.devices.locked} / 封禁 ${stats.devices.banned}），${stats.devices.cities} 个城市`,
  )
  out(
    `  在线会话：${stats.monitor.total}（在线 ${stats.monitor.online} / 匿名 ${stats.monitor.anon}）；异常日志：${stats.errors}`,
  )
  out(
    `  业务演示：${stats.business.total} 条（auditor 可见 ${stats.business.auditorVisible} / hr-specialist 可见 ${stats.business.hrVisible}）`,
  )
}

function assertValid(result: ReturnType<typeof validateDataset>, context: string): void {
  if (result.ok) {
    out(`校验通过：${context}（${result.stats.tables} 表 / ${result.stats.rows} 行）`)
    return
  }
  const preview = result.errors.slice(0, 20).join('\n  - ')
  throw new ViolationError(
    `${context} 校验失败（${result.errors.length} 项）：\n  - ${preview}${result.errors.length > 20 ? '\n  - …（其余略）' : ''}`,
  )
}

function printTableCounts(rowCounts: Record<string, number>): void {
  for (const spec of TABLE_SPECS) {
    out(
      `  ${spec.name.padEnd(20)} ${String(rowCounts[spec.name] ?? 0).padStart(4)}  ${spec.writeMode}`,
    )
  }
}

async function runGenerate(options: CliOptions, repoRoot: string): Promise<void> {
  const dataset = buildDemoDataset(buildOptions(options))
  const refs = loadBaseSeedRefs(resolve(repoRoot, BASE_SEED_DIR))
  const composed = composeBundle(dataset)
  const validation = validateDataset(dataset.tables, composed.manifest, refs)
  assertValid(validation, '生成前校验')

  const outDir = resolve(repoRoot, options.outDir)
  writeBundle(outDir, dataset)
  out(`已生成 demo bundle：${outDir}`)
  printTableCounts(dataset.rowCounts)
  out(`合计 ${dataset.totalRows} 行；manifest sha256=${sha256Hex(composed.manifestText)}`)
  printStats(validation.stats)
  line('ok', '生成完成（16 表 JSON + manifest.json）')
}

async function runCheck(options: CliOptions, repoRoot: string): Promise<void> {
  const outDir = resolve(repoRoot, options.outDir)
  if (!existsSync(outDir)) {
    throw new PreconditionError(`输出目录不存在：${outDir}（先运行生成器）`)
  }
  const fresh = diffAgainstFresh(outDir, buildOptions(options))
  const refs = loadBaseSeedRefs(resolve(repoRoot, BASE_SEED_DIR))
  const validation = validateDataset(fresh.dataset.tables, fresh.manifest, refs)
  assertValid(validation, '内容校验')
  if (fresh.diffs.length > 0) {
    throw new ViolationError(
      `磁盘 bundle 与当前生成器输出不一致（${fresh.diffs.length} 处）：\n  - ${fresh.diffs.slice(0, 12).join('\n  - ')}`,
    )
  }
  // 反向读一遍：manifest/hash/列序自洽
  const read = readBundle(outDir)
  if (read.manifest.tables.length !== fresh.manifest.tables.length) {
    throw new ViolationError('readBundle 表数量与 fresh 不一致')
  }
  printStats(validation.stats)
  out(
    `字节级比对通过（${read.manifest.tables.length} 表 / ${read.manifest.summary.rows} 行，与重新生成一致）`,
  )
  line('ok', 'bundle 校验通过')
}

async function runDb(
  options: CliOptions,
  repoRoot: string,
  mode: 'apply' | 'verify-db',
): Promise<void> {
  if (options.db === undefined || options.db.trim() === '') {
    throw new PreconditionError(
      `${mode === 'apply' ? '--apply' : '--verify-db'} 必须配 --db walnut_demo_xxx`,
    )
  }
  if (mode === 'apply' && !options.yes) {
    throw new PreconditionError('--apply 会写隔离库，必须显式 --yes 确认')
  }
  try {
    assertIsolatedDbName(options.db)
  } catch (error) {
    throw new PreconditionError(error instanceof Error ? error.message : String(error))
  }
  const dataset = buildDemoDataset(buildOptions(options))
  const { manifest } = composeBundle(dataset)
  const refs = loadBaseSeedRefs(resolve(repoRoot, BASE_SEED_DIR))
  const validation = validateDataset(dataset.tables, manifest, refs)
  assertValid(validation, '写库前校验')

  const { target } = resolvePgTarget(repoRoot, undefined, options.db)
  out(
    `目标 PG 库：${target.database}（仅隔离库；${mode === 'apply' ? '事务内写入并校验' : '只读校验'}）`,
  )
  const client = new Client(target)
  await client.connect()
  try {
    let applied: Awaited<ReturnType<typeof applyDemoBundle>> | undefined
    if (mode === 'apply') {
      applied = await applyDemoBundle(client, manifest, dataset.tables)
      out(
        `写入完成：inserted ${applied.totalInserted} / updated ${applied.totalUpdated} / skipped ${applied.totalSkipped}`,
      )
      for (const item of applied.tables) {
        out(
          `  ${item.table.padEnd(20)} 行 ${String(item.rows).padStart(4)} | inserted ${String(item.inserted).padStart(4)} | updated ${String(item.updated).padStart(4)} | skipped ${String(item.skipped).padStart(4)}`,
        )
      }
    }
    const verification = await verifyDemoDb(client, manifest, dataset.tables)
    const failed = verification.checks.filter((check) => !check.ok)
    const passed = verification.checks.length - failed.length
    out(`校验项：${passed}/${verification.checks.length} 通过`)
    if (failed.length > 0) {
      for (const item of failed) out(`  ❌ ${item.name}：${item.detail}`)
    }
    out(`摘要：${JSON.stringify(verification.summary)}`)
    if (options.report !== undefined) {
      const reportPath = resolve(repoRoot, options.report)
      mkdirSync(dirname(reportPath), { recursive: true })
      writeFileSync(reportPath, renderVerificationReport(manifest, verification, applied), 'utf8')
      out(`报告已写入：${reportPath}`)
    }
    if (failed.length > 0) {
      throw new ViolationError(`隔离库校验有 ${failed.length} 项未通过（见上）`)
    }
    line('ok', mode === 'apply' ? '隔离库写入 + 校验通过' : '隔离库只读校验通过')
  } finally {
    await client.end().catch(() => undefined)
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  if (options.mode === 'help') {
    out(USAGE)
    return
  }
  validateOptions(options)
  const repoRoot = process.cwd()
  if (!existsSync(resolve(repoRoot, BASE_SEED_DIR))) {
    throw new PreconditionError(
      `当前目录不是仓库根（找不到 ${BASE_SEED_DIR}）：请在仓库根运行（cwd=${repoRoot}）`,
    )
  }
  if (options.mode === 'generate') await runGenerate(options, repoRoot)
  else if (options.mode === 'check') await runCheck(options, repoRoot)
  else await runDb(options, repoRoot, options.mode)
}

await runCli(main)
