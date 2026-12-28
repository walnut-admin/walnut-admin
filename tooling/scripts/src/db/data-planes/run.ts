import type { Client } from 'pg'
import type { RestorePlanResult } from './apply.ts'
import type { ConnectSelector, PgConnSpec } from './connection.ts'
import type { PrivacyContext } from './privacy.ts'
import type { TableRuntimeMeta } from './schema.ts'
import type {
  DataPlan,
  DataPlaneOptions,
  NaturalKey,
  RunReport,
  SchemaDiffResult,
  SchemaSnapshot,
  SourceData,
  SourceTableData,
  TableReport,
  TargetState,
} from './types.ts'
/**
 * 数据平面方向编排：参数/连接解析、bundle 或源库读取、可加性 schema、事务写入、报告输出。
 * CLI 入口在 `main.ts`；本文件不做 process.exit（由 runCli 统一映射退出码）。
 */
import { appendFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PreconditionError, ViolationError } from '../../lib/errors.ts'
import { err, line, out } from '../../lib/log.ts'
import { resolvePath } from '../seed.ts'
import {
  beginTransaction,
  buildBackup,
  executeAdditiveAfterData,
  executeAdditiveBeforeData,
  executeDataPlan,
  executeRestorePlan,
  planRestore,
  readBackupFile,
  rollbackQuietly,
  verifyWrittenRows,
  writeBackupFile,
} from './apply.ts'
import { checkMigrationBoundary } from './boundary.ts'
import {
  CLASSIFICATION_LABEL,
  demoToProdMode,
  isKnownTable,
  isUnsafeNewTableName,
  KNOWN_TABLES,
  naturalKeysOf,
  prodToDemoMode,
  tablesForDirection,
  tableSpec,
} from './catalog.ts'
import { datasetDigest, pkKeyOf } from './checksum.ts'
import {
  connectPg,
  isProductionSpec,
  parseDsn,
  resolveConnSpec,
  samePhysicalTarget,
} from './connection.ts'
import {
  DEFAULT_DEMO_DIR,
  findBundleSchemaFile,
  loadBundles,
  loadedToSourceData,
} from './manifest.ts'
import { buildDataPlan } from './planner.ts'
import { createPrivacyContext, resolvePseudonymKey, sanitizeRowStrict } from './privacy.ts'
import {
  applyAdditiveToSnapshot,
  describeSchemaDiff,
  loadSchemaSnapshotFile,
  planAdditiveSchema,
  readSchemaSnapshot,
  serializeSchemaSnapshot,
  tableRuntimeMeta,
  validateDataCompatibility,
} from './schema.ts'
import { readDatabaseTables } from './source-db.ts'
import { collectTargetState } from './state.ts'

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

export function makeRunId(direction: string, now = new Date()): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')
  return `${stamp}-${direction}`
}

function resolveOutDir(repoRoot: string, options: DataPlaneOptions, runId: string): string {
  const dir = options.outDir ?? join('apps/server/.tmp/db-data-plane', runId)
  return resolvePath(repoRoot, dir)
}

/** 可加性 DDL 支持面（写进 report.schema；破坏性一律拒绝自动 apply）。 */
export const DDL_SUPPORTED: readonly string[] = [
  'CREATE TABLE：缺表（列/类型/默认值/NOT NULL + 主键 + UNIQUE + CHECK + 独立索引，FK 数据写入后添加）',
  'ALTER TABLE ADD COLUMN：可空列、带 DEFAULT 的列；目标表为空时允许 NOT NULL 无默认列',
  'ALTER TABLE ADD CONSTRAINT：缺失的 PK / UNIQUE / CHECK（数据前）、FK（数据后）',
  'CREATE [UNIQUE] INDEX：缺失的独立索引（数据后；约束支撑的索引随约束）',
  '全部 DDL 与数据写入同一事务：任一步失败整笔回滚（含已执行 DDL）',
]

export const DDL_REJECTED: readonly string[] = [
  '既有列的类型 / 可空性 / 默认值 / identity / generated 变更（column-mismatch）',
  '主键定义不一致（primary-key-mismatch）',
  '同名约束或索引定义不一致（constraint-mismatch / index-mismatch）',
  '排他约束（unsupported-exclusion-constraint）与 identity/generated 新列',
  '非空表上新增 NOT NULL 且无默认值的列（请用 migration 或给默认值）',
  '任何 DROP TABLE / DROP COLUMN / 收回约束或索引（目标多出对象只报告，需 migration / 人工）',
  'prod-to-demo 方向的任何 DDL（回灌不建表/不改结构；目标 schema 落后先 migration:run）',
]

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function makeAudit(outDir: string): (event: string, data?: Record<string, unknown>) => void {
  const file = join(outDir, 'audit.jsonl')
  return (event, data = {}) => {
    appendFileSync(
      file,
      `${JSON.stringify({ at: new Date().toISOString(), event, ...data })}\n`,
      'utf8',
    )
  }
}

function sourceSelectorOf(options: DataPlaneOptions): ConnectSelector {
  return { env: options.sourceEnv, envFile: options.sourceEnvFile, dsn: options.sourceDsn }
}

function targetSelectorOf(options: DataPlaneOptions): ConnectSelector {
  return { env: options.targetEnv, envFile: options.targetEnvFile, dsn: options.targetDsn }
}

function requireTarget(repoRoot: string, options: DataPlaneOptions): PgConnSpec {
  const spec = resolveConnSpec(repoRoot, targetSelectorOf(options), 'target')
  if (spec === undefined)
    throw new PreconditionError(
      '必须显式指定目标库：--target-env <profile> / --target-env-file <path> / --target-dsn <postgres://...>（target 无默认，避免误写）',
    )
  return spec
}

function metaMap(
  snapshot: SchemaSnapshot,
  tables: readonly string[],
): Map<string, TableRuntimeMeta> {
  const metas = new Map<string, TableRuntimeMeta>()
  for (const table of tables) {
    const def = snapshot.tables[table]
    if (def !== undefined) metas.set(table, tableRuntimeMeta(def))
  }
  return metas
}

function naturalKeyMap(tables: readonly string[]): Map<string, readonly NaturalKey[]> {
  const map = new Map<string, readonly NaturalKey[]>()
  for (const table of tables) map.set(table, naturalKeysOf(table))
  return map
}

function reportBase(runId: string, options: DataPlaneOptions, startedAt: string): RunReport {
  return {
    reportVersion: 1,
    runId,
    direction: options.direction,
    mode: options.apply
      ? 'apply'
      : options.direction === 'schema-diff' ||
          options.direction === 'check-bundle' ||
          options.direction === 'check-migrations' ||
          options.direction === 'schema-snapshot'
        ? 'read-only'
        : 'dry-run',
    ok: false,
    startedAt,
    finishedAt: startedAt,
    source: { kind: 'static', description: '-' },
    tables: [],
    skipped: [],
    summary: {
      tables: 0,
      sourceRows: 0,
      inserts: 0,
      updates: 0,
      unchanged: 0,
      skipped: 0,
      conflicts: 0,
      missingParents: 0,
      batches: 0,
      schemaObjects: 0,
    },
    warnings: [],
  }
}

function countSchemaObjects(diff: SchemaDiffResult | undefined): number {
  if (diff === undefined) return 0
  return (
    diff.additive.createTables.length +
    diff.additive.addColumns.length +
    diff.additive.addConstraints.length +
    diff.additive.createIndexes.length
  )
}

function printPlan(plan: DataPlan, options: DataPlaneOptions): void {
  out('')
  out(
    `  ${'表'.padEnd(22)} ${'行数'.padStart(6)} ${'insert'.padStart(7)} ${'update'.padStart(7)} ${'same'.padStart(6)} ${'skip'.padStart(5)}  mode`,
  )
  for (const table of plan.tables) {
    out(
      `  ${table.table.padEnd(22)} ${String(table.sourceRows).padStart(6)} ${String(table.inserts).padStart(7)} ${String(table.updates).padStart(7)} ${String(table.unchanged).padStart(6)} ${String(table.skipped).padStart(5)}  ${table.mode}`,
    )
  }
  out(
    `  合计：${plan.summary.tables} 表 / 源 ${plan.summary.sourceRows} 行 → insert ${plan.summary.inserts} / update ${plan.summary.updates} / unchanged ${plan.summary.unchanged} / skip ${plan.summary.skipped}（冲突 ${plan.summary.conflicts}，缺父行 ${plan.summary.missingParents}）`,
  )
  if (plan.skipped.length > 0) {
    for (const item of plan.skipped.slice(0, 30)) {
      const pk = JSON.stringify(item.pk)
      err(`  ! ${item.table} ${pk} [${item.reason}] ${item.detail}`)
    }
    if (plan.skipped.length > 30)
      err(`  … 另有 ${plan.skipped.length - 30} 条跳过明细（见 plan.json）`)
  }
  if (options.strict && plan.summary.skipped > 0)
    err(`  --strict：存在 ${plan.summary.skipped} 条跳过/冲突 → 退出码 1（未写入）`)
}

// ---------------------------------------------------------------------------
// schema-snapshot / schema-diff
// ---------------------------------------------------------------------------

async function runSchemaSnapshot(
  repoRoot: string,
  options: DataPlaneOptions,
): Promise<Partial<RunReport>> {
  const sourceSpec = resolveConnSpec(repoRoot, sourceSelectorOf(options), 'source')
  if (sourceSpec === undefined)
    throw new PreconditionError(
      'schema-snapshot 需要 --source-env / --source-env-file / --source-dsn 指定要抓取 schema 的库',
    )
  const source = await connectPg(sourceSpec)
  let snapshot: SchemaSnapshot
  try {
    snapshot = await readSchemaSnapshot(source)
  } finally {
    await source.end()
  }
  const outPath = resolvePath(repoRoot, options.schemaOut ?? 'apps/server/db/demo/schema.json')
  mkdirSync(join(outPath, '..'), { recursive: true })
  writeFileSync(outPath, serializeSchemaSnapshot(snapshot), 'utf8')
  console.log(
    `schema 快照已写出：${outPath}（${Object.keys(snapshot.tables).length} 表，fingerprint ${snapshot.fingerprint.slice(0, 16)}…）`,
  )
  return {
    source: {
      kind: 'database',
      description: sourceSpec.description,
      database: snapshot.database,
      migrations: snapshot.migrations,
    },
    warnings: [],
  }
}

async function runSchemaDiff(
  repoRoot: string,
  options: DataPlaneOptions,
  audit: (event: string, data?: Record<string, unknown>) => void,
): Promise<Partial<RunReport>> {
  // source：--schema-file 或 source 库
  let sourceSnapshot: SchemaSnapshot
  let sourceDesc = ''
  if (options.schemaFile !== undefined) {
    sourceSnapshot = loadSchemaSnapshotFile(resolvePath(repoRoot, options.schemaFile))
    sourceDesc = `schema-file:${options.schemaFile}`
  } else {
    const sourceSpec = resolveConnSpec(repoRoot, sourceSelectorOf(options), 'source')
    if (sourceSpec === undefined)
      throw new PreconditionError(
        'schema-diff 需要 --source-env/--source-file 或 --schema-file 提供期望 schema',
      )
    const source = await connectPg(sourceSpec)
    try {
      sourceSnapshot = await readSchemaSnapshot(source)
    } finally {
      await source.end()
    }
    sourceDesc = sourceSpec.description
  }
  const targetSpec = requireTarget(repoRoot, options)
  const target = await connectPg(targetSpec)
  let targetSnapshot: SchemaSnapshot
  try {
    targetSnapshot = await readSchemaSnapshot(target)
  } finally {
    await target.end()
  }
  const diff = planAdditiveSchema(sourceSnapshot, targetSnapshot)
  diff.sourceKind = options.schemaFile !== undefined ? 'schema-file' : 'database'
  audit('schema.diffed', {
    additive: countSchemaObjects(diff),
    conflicts: diff.conflicts.length,
    pendingMigrations: diff.pendingMigrations.length,
  })
  const lines = describeSchemaDiff(diff)
  for (const text of lines) out(`  ${text}`)
  const warnings: string[] = []
  if (diff.pendingMigrations.length > 0)
    warnings.push(
      `源已应用、目标未应用的 migration：${diff.pendingMigrations.join(', ')}（migration:run 执行；若只需可加性 schema 也可由 demo-to-prod 补）`,
    )
  const partial: Partial<RunReport> = {
    source: {
      kind: options.schemaFile !== undefined ? 'schema-file' : 'database',
      description: sourceDesc,
      database: sourceSnapshot.database,
      migrations: sourceSnapshot.migrations,
    },
    target: {
      description: targetSpec.description,
      database: targetSnapshot.database,
      schemaFingerprint: targetSnapshot.fingerprint,
    },
    schema: {
      planned: diff.hasAdditive,
      applied: false,
      sourceFingerprint: diff.sourceFingerprint,
      targetFingerprint: diff.targetFingerprint,
      createTables: diff.additive.createTables,
      addColumns: diff.additive.addColumns.map((item) => `${item.table}.${item.column.name}`),
      addConstraints: diff.additive.addConstraints.map(
        (item) => `${item.table}.${item.constraint.name}`,
      ),
      createIndexes: diff.additive.createIndexes.map((item) => `${item.table}.${item.index.name}`),
      conflicts: diff.conflicts,
      extras: diff.extras,
      pendingMigrations: diff.pendingMigrations,
      extraMigrationsOnTarget: diff.extraMigrationsOnTarget,
      executedDdl: [],
      supportedDdl: DDL_SUPPORTED,
      rejectedDdl: DDL_REJECTED,
    },
    warnings,
    summary: {
      tables: 0,
      sourceRows: 0,
      inserts: 0,
      updates: 0,
      unchanged: 0,
      skipped: 0,
      conflicts: diff.conflicts.length,
      missingParents: 0,
      batches: 0,
      schemaObjects: countSchemaObjects(diff),
    },
    ok: diff.conflicts.length === 0,
  }
  if (diff.conflicts.length > 0)
    partial.error = `schema-diff 发现 ${diff.conflicts.length} 项破坏性/不兼容变更（需 migration 或人工处理）：\n${diff.conflicts.map((item) => `  · ${item.table} [${item.kind}] ${item.detail}`).join('\n')}`
  return partial
}

// ---------------------------------------------------------------------------
// check-bundle / check-migrations
// ---------------------------------------------------------------------------

async function runCheckBundle(
  repoRoot: string,
  options: DataPlaneOptions,
): Promise<Partial<RunReport>> {
  const dirs =
    options.sourceDirs.length > 0
      ? options.sourceDirs.map((dir) => resolvePath(repoRoot, dir))
      : [resolvePath(repoRoot, DEFAULT_DEMO_DIR)]
  const loaded = loadBundles({ dirs, direction: 'demo-to-prod', offline: true })
  const warnings = [...loaded.warnings]
  let schema: SchemaSnapshot | undefined
  const schemaPath =
    options.schemaFile !== undefined
      ? resolvePath(repoRoot, options.schemaFile)
      : findBundleSchemaFile(dirs)
  if (schemaPath !== undefined) {
    schema = loadSchemaSnapshotFile(schemaPath)
    for (const table of loaded.tables.keys()) {
      if (schema.tables[table] === undefined)
        throw new ViolationError(
          `schema 快照（${schemaPath}）缺表 ${table} —— 重新运行 db-data-plane schema-snapshot 或补 migration`,
        )
    }
    if (loaded.hasUnclassifiedTables)
      out('  新表需要 schema 快照建表：已提供 schema，dry-run/apply 时将走可加性建表。')
  } else if (loaded.hasUnclassifiedTables) {
    warnings.push(
      'bundle 含 catalog 外新表；check-bundle 不连库：apply 前需要 --schema-file 或 bundle 内 schema.json 才能建表',
    )
  }
  out(
    `  bundle：${loaded.bundles.map((bundle) => `${bundle.dir}（${bundle.tables.length} 表，${bundle.datasetVersion ?? 'no-version'}）`).join('；')}`,
  )
  for (const table of [...loaded.tables.values()].sort((a, b) => (a.table < b.table ? -1 : 1))) {
    const spec = tableSpec(table.table)
    const label =
      spec === undefined
        ? CLASSIFICATION_LABEL['unclassified-new-table']
        : CLASSIFICATION_LABEL[spec.classification]
    out(
      `  ${table.table.padEnd(22)} ${String(table.rows.length).padStart(5)} 行  ${table.mode.padEnd(7)} ${label}  sha=${table.rowsSha256.slice(0, 12)}…`,
    )
  }
  for (const warning of warnings) err(`  ⚠ ${warning}`)
  return {
    source: {
      kind: 'bundle',
      description: dirs.join(', '),
      bundles: loaded.bundles.map((bundle) => ({
        dir: bundle.dir,
        datasetVersion: bundle.datasetVersion,
        manifestDigest: bundle.manifestDigest,
      })),
      schemaSource: schemaPath,
    },
    warnings,
    ok: true,
  }
}

async function runCheckMigrations(
  repoRoot: string,
  options: DataPlaneOptions,
): Promise<Partial<RunReport>> {
  const dir = resolvePath(repoRoot, options.migrationsDir ?? 'apps/server/apps/api/migrations')
  const report = checkMigrationBoundary(dir)
  out(`  migration 目录：${dir}`)
  out(`  legacy（冻结账本，按内容 hash 认）：${report.legacyCount} 个；新增：${report.newCount} 个`)
  for (const warning of report.warnings) err(`  ⚠ ${warning}`)
  out(
    `  规则：历史 ${report.legacyCount} 个 migration 按冻结账本只读（不改内容；改名需保持内容 hash；Round18 已按最终全局模型一次性重基线）；新增 migration 只做结构、禁止 DML；文件名必须 YYYYMMDD-Name.ts 或 YYYYMMDDHHmmss-Name.ts，类名最后 13 位 = 文件名前缀按 TypeORM 13 位 timestamp 归一。`,
  )
  if (report.violations.length > 0) {
    for (const violation of report.violations)
      err(`  ✖ [${violation.rule}] ${violation.file}: ${violation.message}`)
    return {
      source: { kind: 'static', description: dir },
      warnings: report.warnings,
      ok: false,
      error: `migration 边界检查失败：${report.violations.length} 项违规（${report.violations.map((item) => `${item.file}:${item.rule}`).join('；')}）`,
    }
  }
  line('ok', 'migration 边界检查通过（无新增数据 migration / 历史未改动 / 命名合规）')
  return {
    source: { kind: 'static', description: dir },
    warnings: report.warnings,
    ok: true,
  }
}

// ---------------------------------------------------------------------------
// restore
// ---------------------------------------------------------------------------

function resolveBackupPath(repoRoot: string, raw: string): string {
  const path = resolvePath(repoRoot, raw)
  if (existsSync(path) && statSync(path).isDirectory()) return join(path, 'backup.json')
  return path
}

async function runRestore(
  repoRoot: string,
  options: DataPlaneOptions,
  audit: (event: string, data?: Record<string, unknown>) => void,
): Promise<Partial<RunReport>> {
  if (options.backup === undefined)
    throw new PreconditionError('restore 需要 --backup <runDir|backup.json>')
  const backupPath = resolveBackupPath(repoRoot, options.backup)
  if (!existsSync(backupPath)) throw new PreconditionError(`备份文件不存在：${backupPath}`)
  const backup = readBackupFile(backupPath)
  const targetSpec = requireTarget(repoRoot, options)
  if (isProductionSpec(targetSpec) && !options.apply)
    out('  注意：目标是 production；当前为 dry-run（只读，不写）。')
  const target = await connectPg(targetSpec)
  let plan: RestorePlanResult | undefined
  try {
    const targetSchema = await readSchemaSnapshot(target)
    await beginTransaction(target, !options.apply)
    try {
      plan = await planRestore(target, backup, targetSchema, {
        apply: options.apply,
        force: options.force,
        strict: options.strict,
        allowDifferentTarget: options.allowDifferentTarget,
        targetDatabase: targetSchema.database,
      })
      plan.summary.backupPath = backupPath
      audit('restore.planned', {
        backupRunId: backup.runId,
        deletes: plan.summary.tables.reduce((s, t) => s + t.deletes, 0),
        restores: plan.summary.tables.reduce((s, t) => s + t.restores, 0),
        skipped: plan.summary.skipped,
      })
      for (const table of plan.summary.tables) {
        if (table.deletes + table.restores + table.reinserts + table.skipped === 0) continue
        out(
          `  ${table.table.padEnd(22)} delete ${String(table.deletes).padStart(4)} / restore ${String(table.restores).padStart(4)} / reinsert ${String(table.reinserts).padStart(3)} / skip ${String(table.skipped).padStart(3)}`,
        )
      }
      if (plan.summary.schemaActions.length > 0)
        out(
          `  schema 逆操作：${plan.summary.schemaActions.length} 条（DROP 约束/索引/列/表；见 report）`,
        )
      for (const conflict of plan.summary.conflicts.slice(0, 20))
        err(`  ! ${conflict.table} ${JSON.stringify(conflict.pk)} ${conflict.detail}`)
      if (options.strict && plan.summary.skipped > 0)
        throw new ViolationError(
          `restore --strict：存在 ${plan.summary.skipped} 条冲突/跳过 → 中止（未写入）`,
        )
      if (options.apply) {
        const executed = await executeRestorePlan(target, plan, targetSchema)
        plan.summary.schemaRestored = executed.schemaRestored
        await target.query('COMMIT')
        audit('restore.committed', { schemaRestored: executed.schemaRestored })
        line(
          'ok',
          `restore 完成：${plan.summary.tables.reduce((s, t) => s + t.deletes, 0)} 行删除 / ${plan.summary.tables.reduce((s, t) => s + t.restores, 0)} 行恢复 / ${plan.summary.tables.reduce((s, t) => s + t.reinserts, 0)} 行重插${executed.schemaRestored ? ' / schema 逆操作已执行' : ''}`,
        )
      } else {
        await rollbackQuietly(target)
        line('ok', `restore dry-run 完成（未写入；加 --apply 才执行）`)
      }
    } catch (error) {
      await rollbackQuietly(target)
      if (!(error instanceof PreconditionError) && !(error instanceof ViolationError)) {
        throw new ViolationError(
          `restore 失败并已回滚：${error instanceof Error ? error.message : String(error)}`,
        )
      }
      throw error
    }
  } finally {
    await target.end()
  }
  return {
    source: { kind: 'backup', description: backupPath },
    target: {
      description: targetSpec.description,
      database: backup.target.database,
      schemaFingerprint: backup.target.schemaFingerprint,
    },
    restore: plan?.summary,
    warnings: [],
    ok: true,
  }
}

// ---------------------------------------------------------------------------
// demo-to-prod / prod-to-demo
// ---------------------------------------------------------------------------

interface SyncRunResult {
  partial: Partial<RunReport>
}

async function runSync(
  repoRoot: string,
  options: DataPlaneOptions,
  audit: (event: string, data?: Record<string, unknown>) => void,
  runId: string,
  outDir: string,
): Promise<SyncRunResult> {
  const isDemoToProd = options.direction === 'demo-to-prod'
  const direction = isDemoToProd ? ('demo-to-prod' as const) : ('prod-to-demo' as const)
  if (isDemoToProd && options.since !== undefined)
    throw new PreconditionError('--since 仅支持 prod-to-demo（事件表增量）')
  if (!isDemoToProd && options.sourceDirs.length > 0)
    throw new PreconditionError(
      'prod-to-demo 的 source 必须是库：--source-env / --source-env-file / --source-dsn（不支持 --source-dir）',
    )

  const warnings: string[] = []
  const targetSpec = requireTarget(repoRoot, options)
  const sourceSpec = resolveConnSpec(repoRoot, sourceSelectorOf(options), 'source')
  if (sourceSpec !== undefined && samePhysicalTarget(sourceSpec, targetSpec))
    throw new PreconditionError(
      'source 与 target 指向同一个库 —— 拒绝同库自同步（检查 --*-env / --*-dsn）',
    )

  const target = await connectPg(targetSpec)
  let sourceClient: Client | undefined
  let sourceTables: Map<string, SourceTableData>
  let sourceSchema: SchemaSnapshot | undefined
  let schemaSource: SourceData['schemaSource']
  let sourceMigrations: string[] = []
  let sourceOrigin: SourceData['origin'] = isDemoToProd ? 'bundle' : 'database'
  let sourceDescription = ''
  let bundlesInfo: RunReport['source']['bundles']
  let privacyCtx: PrivacyContext | undefined

  try {
    const targetBefore = await readSchemaSnapshot(target)

    if (isDemoToProd) {
      let dirs = options.sourceDirs.map((dir) => resolvePath(repoRoot, dir))
      if (dirs.length === 0 && sourceSpec === undefined) {
        const fallback = resolvePath(repoRoot, DEFAULT_DEMO_DIR)
        if (!existsSync(fallback))
          throw new PreconditionError(
            `没有 --source-dir 且默认 demo 目录不存在（${fallback}）—— 用 --source-dir 指定 bundle，或 --source-env/--source-dsn 指定 Demo/Dev 库`,
          )
        dirs = [fallback]
      }
      if (dirs.length > 0) {
        // bundle 源
        const loaded = loadBundles({ dirs, direction, offline: false })
        const source = loadedToSourceData(loaded)
        sourceTables = source.tables
        bundlesInfo = loaded.bundles.map((bundle) => ({
          dir: bundle.dir,
          datasetVersion: bundle.datasetVersion,
          manifestDigest: bundle.manifestDigest,
        }))
        sourceDescription = dirs.join(', ')
        warnings.push(...loaded.warnings)
        // schema 来源：--schema-file > bundle 内 schema.json > source DB（仅取 schema）
        const schemaFile =
          options.schemaFile !== undefined
            ? resolvePath(repoRoot, options.schemaFile)
            : findBundleSchemaFile(dirs)
        if (schemaFile !== undefined) {
          sourceSchema = loadSchemaSnapshotFile(schemaFile)
          schemaSource = options.schemaFile !== undefined ? 'schema-file' : 'bundle-schema'
          sourceMigrations = sourceSchema.migrations
          sourceDescription += `（schema: ${schemaFile}）`
        } else if (sourceSpec !== undefined) {
          sourceClient = await connectPg(sourceSpec)
          sourceSchema = await readSchemaSnapshot(sourceClient)
          schemaSource = 'database'
          sourceMigrations = sourceSchema.migrations
          sourceDescription += `（schema 来自 ${sourceSpec.description}；数据来自 bundle）`
        }
        if (sourceSchema !== undefined) {
          for (const table of sourceTables.keys()) {
            if (sourceSchema.tables[table] === undefined)
              throw new ViolationError(
                `schema 来源（${schemaSource}）里没有 bundle 表 ${table} —— 重新运行 schema-snapshot 或补齐 schema`,
              )
          }
        }
        // --only
        if (options.only !== undefined && options.only.length > 0) {
          const picked = new Map<string, SourceTableData>()
          for (const name of options.only) {
            const item = sourceTables.get(name)
            if (item === undefined)
              throw new PreconditionError(
                `--only 表 ${name} 不在 bundle 里（bundle 表：${[...sourceTables.keys()].sort().join(', ')}）`,
              )
            picked.set(name, item)
          }
          sourceTables = picked
        }
        sourceOrigin = 'bundle'
      } else {
        // DB 源
        if (sourceSpec === undefined) throw new PreconditionError('缺少 source（内部错误）')
        sourceClient = await connectPg(sourceSpec)
        const sourceSnapshot = await readSchemaSnapshot(sourceClient)
        sourceSchema = sourceSnapshot
        schemaSource = 'database'
        sourceMigrations = sourceSnapshot.migrations
        sourceOrigin = 'database'
        sourceDescription = sourceSpec.description
        const selected: string[] = []
        for (const table of KNOWN_TABLES) {
          if (demoToProdMode(table) === undefined) continue
          if (sourceSnapshot.tables[table] !== undefined) selected.push(table)
        }
        // catalog 外新表（可加性：Demo→Prod 默认支持，用户与 ADR-0050 口径）：
        // - 目标缺失 + 非敏感名 → 默认纳入可加性建表 + 写入默认数据（--only 可收窄）
        // - 目标已存在但未登记 → 默认跳过；显式 --allow-new-tables / --only 才按 upsert 同步
        for (const table of Object.keys(sourceSnapshot.tables).sort()) {
          if (isKnownTable(table)) continue
          if (isUnsafeNewTableName(table)) {
            warnings.push(`表 ${table} 命中敏感/环境私有/基础设施 denylist —— 拒绝自动建表/同步`)
            continue
          }
          if (targetBefore.tables[table] !== undefined) {
            if (options.allowNewTables === true || options.only?.includes(table) === true) {
              selected.push(table)
            } else {
              warnings.push(
                `表 ${table} 未在 catalog 登记但目标库已存在 —— 默认跳过；如确认按 upsert 同步默认数据，请加 --allow-new-tables 或 --only ${table}`,
              )
            }
            continue
          }
          selected.push(table)
          warnings.push(
            `catalog 外新表 ${table}（目标缺失）→ 可加性建表 + 写入默认数据（--only 可收窄）`,
          )
        }
        if (options.only !== undefined && options.only.length > 0) {
          for (const name of options.only)
            if (!selected.includes(name))
              throw new PreconditionError(
                `--only 表 ${name} 不可同步（未在 catalog 允许面 / 源库缺表 / 未登记新表需 --allow-new-tables）`,
              )
        }
        const filtered =
          options.only !== undefined && options.only.length > 0
            ? selected.filter((table) => options.only!.includes(table))
            : selected
        if (filtered.length === 0)
          throw new PreconditionError('源库里没有可同步的 demo-to-prod 表（catalog 允许面为空？）')
        const modes = new Map<string, 'upsert' | 'insert' | 'append'>()
        for (const table of filtered) modes.set(table, demoToProdMode(table) ?? 'upsert')
        // DB 源 demo→prod 没有「来源标记」：共享表会整表读取；若 Demo 库之前被 Prod→Demo 回灌过，
        // 真实运行态行也可能被读出来再写回 Prod（反射）。发版路径必须走 bundle（固定 ID 模板行），
        // 这里只做显式告警，不改变 DB 源对 Demo/Dev 模板库的既有能力。
        const refillable = filtered.filter((table) => prodToDemoMode(table) !== undefined)
        if (refillable.length > 0)
          warnings.push(
            `DB 源 demo-to-prod 会读取共享表全部行（${refillable.join(', ')}），可能包含此前 Prod→Demo 回灌的真实运行态行并反射回 Prod；发版请用 --source-dir bundle（只写固定 ID 模板行），如确需 DB 源请确认源库未回灌真实数据`,
          )
        sourceTables = await readDatabaseTables(sourceClient, sourceSnapshot, filtered, { modes })
        // 新表标记
        for (const [table, data] of sourceTables) {
          if (!isKnownTable(table)) data.unclassified = true
        }
      }
    } else {
      // ── prod-to-demo ──
      if (sourceSpec === undefined)
        throw new PreconditionError(
          'prod-to-demo 需要 --source-env / --source-env-file / --source-dsn 指定 Prod（源库）',
        )
      if (isProductionSpec(targetSpec))
        throw new PreconditionError(
          'prod-to-demo 的目标不能识别为 production（拒绝把 Prod 数据回灌回 Prod）',
        )
      sourceClient = await connectPg(sourceSpec)
      const sourceSnapshot = await readSchemaSnapshot(sourceClient)
      sourceSchema = sourceSnapshot
      schemaSource = 'database'
      sourceMigrations = sourceSnapshot.migrations
      sourceOrigin = 'database'
      sourceDescription = sourceSpec.description
      const { key, fingerprint } = resolvePseudonymKey(options.pseudonymKey)
      privacyCtx = createPrivacyContext(options.privacy, options.pseudonymKey)
      privacyCtx.key = key
      privacyCtx.keyFingerprint = fingerprint
      let selected = tablesForDirection('prod-to-demo').filter(
        (table) => sourceSnapshot.tables[table] !== undefined,
      )
      for (const table of tablesForDirection('prod-to-demo')) {
        if (sourceSnapshot.tables[table] === undefined)
          warnings.push(`源库缺表 ${table} —— 跳过该运行态表（Demo schema 可能更新？）`)
      }
      if (options.only !== undefined && options.only.length > 0) {
        const allowed = new Set(tablesForDirection('prod-to-demo'))
        for (const name of options.only) {
          if (!allowed.has(name))
            throw new PreconditionError(
              `--only 表 ${name} 不在 prod-to-demo 运行态允许面（${[...allowed].join(', ')}）`,
            )
          if (!sourceSnapshot.tables[name])
            throw new PreconditionError(`--only 表 ${name} 在源库不存在`)
        }
        selected = selected.filter((table) => options.only!.includes(table))
      }
      if (selected.length === 0)
        throw new PreconditionError('源库里没有可回灌的 prod-to-demo 运行态表')
      let since: Date | undefined
      if (options.since !== undefined) {
        since = new Date(options.since)
        if (Number.isNaN(since.getTime()))
          throw new PreconditionError(`--since 不是合法 ISO 时间：${options.since}`)
      }
      const sinceColumns = new Map<string, string>()
      for (const table of selected) {
        const column = tableSpec(table)?.sinceColumn
        if (column !== undefined) sinceColumns.set(table, column)
      }
      const modes = new Map<string, 'upsert' | 'insert' | 'append'>()
      for (const table of selected) modes.set(table, prodToDemoMode(table)!)
      sourceTables = await readDatabaseTables(sourceClient, sourceSnapshot, selected, {
        modes,
        since,
        sinceColumns,
        privacy: privacyCtx,
      })
    }

    // ── 选择源 schema / 可加性计划 / 有效 schema ──
    const scope = [...sourceTables.keys()].sort()
    let schemaPlan: SchemaDiffResult | undefined
    let effectiveSchema = targetBefore
    if (isDemoToProd && sourceSchema !== undefined) {
      schemaPlan = planAdditiveSchema(sourceSchema, targetBefore, {
        scope,
        includeTargetExtras: false,
      })
      schemaPlan.sourceKind = schemaSource ?? 'database'
      audit('schema.planned', {
        additive: countSchemaObjects(schemaPlan),
        conflicts: schemaPlan.conflicts.length,
        pendingMigrations: schemaPlan.pendingMigrations.length,
      })
      if (schemaPlan.conflicts.length > 0) {
        throw new ViolationError(
          `检测到 ${schemaPlan.conflicts.length} 项破坏性/不兼容 schema 变更 —— additive 拒绝自动处理，请走 migration 或人工：\n${schemaPlan.conflicts.map((item) => `  · ${item.table} [${item.kind}] ${item.detail}`).join('\n')}`,
        )
      }
      if (schemaPlan.pendingMigrations.length > 0 && !options.allowSchemaDrift)
        warnings.push(
          `源库已应用、目标未应用的 migration：${schemaPlan.pendingMigrations.join(', ')} —— 数据平面将按可加性 schema 补齐；若这些 migration 后续还会在目标执行，请先 migration:run 避免重复建对象（--allow-schema-drift 可静默此提示）`,
        )
      effectiveSchema = applyAdditiveToSnapshot(
        targetBefore,
        sourceSchema,
        schemaPlan.additive,
        scope,
      )
    } else if (isDemoToProd && sourceSchema === undefined) {
      // bundle 无 schema 来源：仅能写目标库已有结构
      const targetSet = new Set(Object.keys(targetBefore.tables))
      const missing = scope.filter((table) => !targetSet.has(table))
      if (missing.length > 0)
        throw new PreconditionError(
          `bundle 含目标库不存在的表（${missing.join(', ')}），但没有 schema 来源无法建表 —— 提供 --schema-file / bundle 内 schema.json（db-data-plane schema-snapshot 生成），或先 migration:run`,
        )
    } else if (!isDemoToProd) {
      const pending = sourceMigrations.filter((name) => !targetBefore.migrations.includes(name))
      if (pending.length > 0 && !options.allowSchemaDrift)
        warnings.push(
          `源库已应用、目标未应用的 migration：${pending.join(', ')} —— 目标 schema 可能落后；若缺列会在此后兼容校验失败（先 migration:run）`,
        )
    }

    const effectiveMetas = metaMap(effectiveSchema, scope)
    const naturalKeys = naturalKeyMap(scope)
    // 数据兼容校验（写入前 fail-fast；即使 dry-run 也检查）
    const compat = validateDataCompatibility(sourceTables, effectiveMetas)
    if (compat.length > 0) {
      throw new PreconditionError(
        `源数据与目标（有效）schema 不兼容：\n${compat.map((item) => `  · ${item.table}: ${item.problems.join('；')}`).join('\n')}`,
      )
    }

    const hasAdditive = schemaPlan !== undefined && schemaPlan.hasAdditive
    let plan: DataPlan | undefined
    let targetState: TargetState | undefined
    let executedDdl: string[] = []
    const backupPath = join(outDir, 'backup.json')
    let batchesByTable = new Map<string, number>()
    let schemaApplied = false

    // ── 事务：计划 → 备份 → 写入 → 校验 → 提交 / 回滚 ──
    await beginTransaction(target, !options.apply)
    try {
      if (options.apply && schemaPlan !== undefined && hasAdditive) {
        executedDdl = await executeAdditiveBeforeData(target, schemaPlan.additive, sourceSchema!)
        audit('schema.ddl_before_data', { statements: executedDdl.length })
      }
      const actualTarget =
        options.apply && hasAdditive ? await readSchemaSnapshot(target) : targetBefore
      targetState = await collectTargetState(target, {
        sourceTables,
        metas: effectiveMetas,
        naturalKeys,
        targetSnapshot: actualTarget,
        withRowCounts: true,
      })
      plan = buildDataPlanSafe({
        direction,
        sourceTables,
        metas: effectiveMetas,
        naturalKeys,
        targetState,
      })
      writeJson(
        join(outDir, 'plan.json'),
        planReportJson(runId, options, plan, schemaPlan, executedDdl),
      )
      audit('plan.built', {
        planDigest: plan.planDigest,
        inserts: plan.summary.inserts,
        updates: plan.summary.updates,
        unchanged: plan.summary.unchanged,
        skipped: plan.summary.skipped,
      })
      printPlan(plan, options)
      if (options.strict && plan.summary.skipped > 0)
        throw new ViolationError(
          `--strict：存在 ${plan.summary.skipped} 条跳过/冲突 → 中止（未写入）`,
        )

      if (options.apply) {
        const backupSkeleton = buildBackup({
          runId,
          direction,
          sourceManifestDigest: sourceManifestDigest(sourceTables),
          targetSchemaBefore: targetBefore,
          targetDatabase: targetBefore.database,
          targetSchemaFingerprint: effectiveSchema.fingerprint,
          plan,
          targetState: { existingByPk: targetState.existingByPk, rowCounts: targetState.rowCounts },
          executableSchemaPlan: schemaPlan?.additive,
          executedDdl,
        })
        writeBackupFile(backupPath, backupSkeleton.backup)
        audit('backup.written', { path: backupPath, tables: backupSkeleton.backup.tables.length })
        line(
          'ok',
          `写前备份已落盘：${backupPath}（行级：inserted ${backupSkeleton.backup.tables.reduce((s, t) => s + t.inserted.length, 0)} / updated ${backupSkeleton.backup.tables.reduce((s, t) => s + t.updated.length, 0)}）`,
        )
        audit('apply.started', {
          tables: plan.tables.filter((table) => table.writeRows.length > 0).length,
        })
        const executed = await executeDataPlan(
          target,
          plan,
          sourceTables,
          effectiveMetas,
          options.batchSize,
        )
        batchesByTable = executed.batchesByTable
        if (schemaPlan !== undefined && hasAdditive) {
          executedDdl = [
            ...executedDdl,
            ...(await executeAdditiveAfterData(target, schemaPlan.additive)),
          ]
          schemaApplied = true
          audit('schema.ddl_after_data', { totalStatements: executedDdl.length })
        }
        const verify = await verifyWrittenRows(
          target,
          plan,
          sourceTables,
          effectiveMetas,
          effectiveSchema,
          backupSkeleton.restoreColumnsByTable,
        )
        if (verify.mismatches.length > 0)
          throw new ViolationError(
            `写后校验失败（${verify.mismatches.length} 项）：\n${verify.mismatches
              .slice(0, 20)
              .map((item) => `  · ${item}`)
              .join('\n')}`,
          )
        // 填 afterSha 后重写 backup
        for (const tableBackup of backupSkeleton.backup.tables) {
          const digests = verify.afterDigests.get(tableBackup.table) ?? new Map<string, string>()
          for (const ref of tableBackup.inserted)
            ref.afterSha = digests.get(pkKeyOf(ref.pk, tableBackup.pkColumns))
          for (const ref of tableBackup.updated)
            ref.afterSha = digests.get(pkKeyOf(ref.pk, tableBackup.pkColumns))
        }
        writeBackupFile(backupPath, backupSkeleton.backup)
        await target.query('COMMIT')
        audit('apply.committed', { rowsWritten: executed.rowsWritten, schemaApplied })
        line(
          'ok',
          `写入已提交：${executed.rowsWritten} 行${schemaApplied ? '；可加性 schema 已应用' : ''}（单事务）`,
        )
      } else {
        await rollbackQuietly(target)
        line('ok', 'dry-run 完成（只读事务已回滚，未写入；加 --apply 才执行）')
      }
    } catch (error) {
      await rollbackQuietly(target)
      audit('apply.rolled_back', { error: error instanceof Error ? error.message : String(error) })
      if (!(error instanceof PreconditionError) && !(error instanceof ViolationError)) {
        throw new ViolationError(
          `apply 失败并已整笔回滚（schema + 数据）：${error instanceof Error ? error.message : String(error)}`,
        )
      }
      throw error
    }

    // ── 报告 ──
    const tablesReport: TableReport[] = plan!.tables.map((tablePlan) => {
      const spec = tableSpec(tablePlan.table)
      const pre = targetState?.rowCounts.get(tablePlan.table) ?? 0
      return {
        table: tablePlan.table,
        classification: spec?.classification ?? 'unclassified-new-table',
        mode: tablePlan.mode,
        sourceRows: tablePlan.sourceRows,
        inserts: tablePlan.inserts,
        updates: tablePlan.updates,
        unchanged: tablePlan.unchanged,
        skipped: tablePlan.skipped,
        batches: batchesByTable.get(tablePlan.table) ?? 0,
        rowsSha256: tablePlan.rowsSha256,
        targetPreRows: pre,
        targetPostRows: options.apply ? pre + tablePlan.inserts : pre,
      }
    })
    const summary = {
      ...plan!.summary,
      batches: [...batchesByTable.values()].reduce((sum, value) => sum + value, 0),
      schemaObjects: countSchemaObjects(schemaPlan),
    }
    const partial: Partial<RunReport> = {
      source: {
        kind: sourceOrigin,
        description: sourceDescription,
        database: sourceSchema?.database,
        bundles: bundlesInfo,
        schemaSource,
        manifestDigest: sourceManifestDigest(sourceTables),
        migrations: sourceMigrations,
      },
      target: {
        description: targetSpec.description,
        database: targetBefore.database,
        schemaFingerprint: effectiveSchema.fingerprint,
      },
      privacy: isDemoToProd
        ? undefined
        : {
            mode: options.privacy,
            containsRealValues: options.privacy === 'keep',
            pseudonymKeyFingerprint: privacyCtx?.keyFingerprint,
            note:
              options.privacy === 'keep'
                ? 'keep（默认，用户 2026-12-18 拍板）：Demo 本地库保留真实业务值；不落 git、不反射回 Prod；报告/审计只写计数/哈希/ID 摘要；凭据/密钥/会话/环境私有表永不跨环境；backup 为 gitignored 本地敏感文件、不得上传 artifact'
                : 'redact（可选脱敏导出）：引用保持 HMAC 假名 + 邮箱/手机/IP/姓名/自由文本掩码；凭据/密钥/会话/环境私有表永不跨环境',
          },
      schema:
        schemaPlan === undefined
          ? undefined
          : {
              planned: hasAdditive,
              applied: schemaApplied,
              sourceFingerprint: schemaPlan.sourceFingerprint,
              targetFingerprint: effectiveSchema.fingerprint,
              createTables: schemaPlan.additive.createTables,
              addColumns: schemaPlan.additive.addColumns.map(
                (item) => `${item.table}.${item.column.name}`,
              ),
              addConstraints: schemaPlan.additive.addConstraints.map(
                (item) => `${item.table}.${item.constraint.name} (${item.when})`,
              ),
              createIndexes: schemaPlan.additive.createIndexes.map(
                (item) => `${item.table}.${item.index.name}`,
              ),
              conflicts: schemaPlan.conflicts,
              extras: schemaPlan.extras,
              pendingMigrations: schemaPlan.pendingMigrations,
              extraMigrationsOnTarget: schemaPlan.extraMigrationsOnTarget,
              executedDdl,
              restoredDdl: undefined,
              supportedDdl: DDL_SUPPORTED,
              rejectedDdl: DDL_REJECTED,
            },
      tables: tablesReport,
      skipped: plan!.skipped,
      summary,
      planDigest: plan!.planDigest,
      backupPath: options.apply ? backupPath : undefined,
      warnings,
      ok: true,
    }
    if (schemaPlan !== undefined && hasAdditive) {
      out('')
      for (const text of describeSchemaDiff(schemaPlan)) out(`  schema: ${text}`)
    }
    return { partial }
  } finally {
    if (sourceClient !== undefined) await sourceClient.end().catch(() => undefined)
    await target.end().catch(() => undefined)
  }
}

function buildDataPlanSafe(input: Parameters<typeof buildDataPlan>[0]): DataPlan {
  return buildDataPlan(input)
}

function sourceManifestDigest(sourceTables: ReadonlyMap<string, SourceTableData>): string {
  return datasetDigest(
    [...sourceTables.values()]
      .map((table) => ({
        table: table.table,
        rowCount: table.rows.length,
        rowsSha256: table.rowsSha256,
      }))
      .sort((a, b) => (a.table < b.table ? -1 : 1)),
  )
}

function planReportJson(
  runId: string,
  options: DataPlaneOptions,
  plan: DataPlan,
  schemaPlan: SchemaDiffResult | undefined,
  executedDdl: readonly string[],
): Record<string, unknown> {
  return {
    runId,
    direction: options.direction,
    planDigest: plan.planDigest,
    mode: options.apply ? 'apply' : 'dry-run',
    summary: plan.summary,
    tables: plan.tables.map((table) => ({
      table: table.table,
      mode: table.mode,
      sourceRows: table.sourceRows,
      inserts: table.inserts,
      updates: table.updates,
      unchanged: table.unchanged,
      skipped: table.skipped,
      rowsSha256: table.rowsSha256,
      writePks: table.writeRows
        .map((row, index) => ({ kind: table.writeKinds[index], pk: row }))
        .map((item) => ({
          kind: item.kind,
          pk: Object.fromEntries(
            table.pkColumns.map((column) => [column, item.pk[column] ?? null]),
          ),
        })),
    })),
    skipped: plan.skipped,
    schema:
      schemaPlan === undefined
        ? undefined
        : {
            createTables: schemaPlan.additive.createTables,
            addColumns: schemaPlan.additive.addColumns.map((item) => ({
              table: item.table,
              column: item.column.name,
              sqlType: item.column.sqlType,
              nullable: item.column.nullable,
              default: item.column.default,
            })),
            addConstraints: schemaPlan.additive.addConstraints.map((item) => ({
              table: item.table,
              name: item.constraint.name,
              type: item.constraint.type,
              when: item.when,
            })),
            createIndexes: schemaPlan.additive.createIndexes.map((item) => ({
              table: item.table,
              name: item.index.name,
            })),
            conflicts: schemaPlan.conflicts,
            pendingMigrations: schemaPlan.pendingMigrations,
            executedDdl,
          },
  }
}

// ---------------------------------------------------------------------------
// 入口：写 report / audit，打印结论
// ---------------------------------------------------------------------------

export async function executeDataPlane(
  repoRoot: string,
  options: DataPlaneOptions,
): Promise<RunReport> {
  const startedAt = new Date().toISOString()
  const runId = makeRunId(options.direction)
  const outDir = resolveOutDir(repoRoot, options, runId)
  mkdirSync(outDir, { recursive: true })
  const audit = makeAudit(outDir)
  const report = reportBase(runId, options, startedAt)
  report.source = { kind: 'static', description: '-' }
  writeJson(join(outDir, 'plan.json'), { runId, direction: options.direction, status: 'running' })
  audit('run.start', {
    direction: options.direction,
    apply: options.apply,
    privacy: options.privacy,
    sourceDirs: options.sourceDirs,
    strict: options.strict,
  })
  out('')
  out(
    `数据平面 · ${options.direction} · ${options.apply ? 'APPLY（会写入）' : 'dry-run（默认不写）'}`,
  )
  out(`runId=${runId}  outDir=${outDir}`)

  try {
    let partial: Partial<RunReport>
    switch (options.direction) {
      case 'check-migrations':
        partial = await runCheckMigrations(repoRoot, options)
        break
      case 'check-bundle':
        partial = await runCheckBundle(repoRoot, options)
        break
      case 'schema-snapshot':
        partial = await runSchemaSnapshot(repoRoot, options)
        break
      case 'schema-diff':
        partial = await runSchemaDiff(repoRoot, options, audit)
        break
      case 'restore':
        partial = await runRestore(repoRoot, options, audit)
        break
      case 'demo-to-prod':
      case 'prod-to-demo':
        partial = (await runSync(repoRoot, options, audit, runId, outDir)).partial
        break
      default:
        throw new PreconditionError(`未知 direction：${String(options.direction)}`)
    }
    Object.assign(report, partial, {
      reportVersion: 1,
      runId,
      direction: options.direction,
      mode: options.apply
        ? 'apply'
        : ['schema-diff', 'check-bundle', 'check-migrations', 'schema-snapshot'].includes(
              options.direction,
            )
          ? 'read-only'
          : 'dry-run',
      startedAt,
      finishedAt: new Date().toISOString(),
      ok: partial.ok ?? true,
    })
    if (report.ok === false) {
      audit('run.finished', { ok: false })
      writeJson(join(outDir, 'report.json'), report)
      throw new ViolationError(report.error ?? `${options.direction} 未通过`)
    }
    audit('run.finished', { ok: report.ok })
    writeJson(join(outDir, 'report.json'), report)
    line(
      'ok',
      `完成：${options.direction}（${report.mode}）${report.planDigest !== undefined ? ` planDigest=${report.planDigest.slice(0, 16)}…` : ''}`,
    )
    out(`报告：${join(outDir, 'report.json')}`)
    return report
  } catch (error) {
    report.ok = false
    report.error = error instanceof Error ? error.message : String(error)
    report.finishedAt = new Date().toISOString()
    audit('run.failed', { error: report.error })
    writeJson(join(outDir, 'report.json'), report)
    throw error
  }
}

export { parseDsn, sanitizeRowStrict }
