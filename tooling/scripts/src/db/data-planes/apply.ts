import type { Client } from 'pg'
import type { TableRuntimeMeta } from './schema.ts'
import type {
  AdditiveSchemaPlan,
  BackupFile,
  BackupPkRef,
  BackupTable,
  BackupUpdatedRow,
  DataPlan,
  RestoreSummary,
  RestoreTableReport,
  SchemaSnapshot,
  SkippedRow,
  SourceTableData,
} from './types.ts'
/**
 * 写入执行器：可加性 DDL、分批 DML、行级备份、写后校验、逆操作恢复。
 * 事务边界由调用方（run.ts）控制；本模块不 COMMIT/ROLLBACK。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { PreconditionError, ViolationError } from '../../lib/errors.ts'
import { keyValue, pickPk, pkKeyOf, rowDigest } from './checksum.ts'
import { orderTablesForPlan } from './planner.ts'
import {
  buildAddColumnSql,
  buildAddConstraintSql,
  buildCreateIndexSql,
  buildCreateTableSql,
  buildDropColumnSql,
  buildDropConstraintSql,
  buildDropIndexSql,
  buildDropTableSql,
  countTableRows,
  fkRefsOf,
  prepareWriteValue,
  quoteIdent,
  tableRuntimeMeta,
  valuesEqual,
} from './schema.ts'
import { fetchTargetRowsByPk } from './state.ts'

// ---------------------------------------------------------------------------
// 事务小工具
// ---------------------------------------------------------------------------

export const ADVISORY_LOCK_KEY = 'walnut-admin-data-plane'

export async function beginTransaction(client: Client, readOnly: boolean): Promise<void> {
  await client.query(readOnly ? 'BEGIN TRANSACTION READ ONLY' : 'BEGIN')
  if (!readOnly) {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('${ADVISORY_LOCK_KEY}'))`)
    await client.query("SET LOCAL lock_timeout = '5s'")
    await client.query("SET LOCAL statement_timeout = '600000'")
  }
}

export async function rollbackQuietly(client: Client): Promise<void> {
  try {
    await client.query('ROLLBACK')
  } catch {
    // 连接已坏时忽略；原始错误更重要
  }
}

// ---------------------------------------------------------------------------
// additive DDL
// ---------------------------------------------------------------------------

/** 数据写入前的 DDL：建表（列+PK/UQ/CHECK）、加列、加 p/u/c 约束。返回执行的 SQL 列表。 */
export async function executeAdditiveBeforeData(
  client: Client,
  plan: AdditiveSchemaPlan,
  sourceSchema: SchemaSnapshot,
): Promise<string[]> {
  const statements: string[] = []
  for (const table of plan.createTables) {
    const def = sourceSchema.tables[table]
    if (def === undefined) throw new PreconditionError(`可加性建表 ${table} 缺源 schema 定义`)
    statements.push(buildCreateTableSql(def))
  }
  for (const item of plan.addColumns) {
    const column = item.column
    if (!column.nullable && column.default === null) {
      const rows = await countTableRows(client, item.table)
      if (rows > 0)
        throw new PreconditionError(
          `表 ${item.table} 要新增 NOT NULL 无默认列 ${column.name}，但目标表已有 ${rows} 行 —— 无法自动回填；请用 migration（或给该列默认值）`,
        )
    }
    statements.push(buildAddColumnSql(item.table, column))
  }
  for (const item of plan.addConstraints) {
    if (item.when !== 'before-data') continue
    statements.push(buildAddConstraintSql(item.table, item.constraint))
  }
  for (const sql of statements) await client.query(sql)
  return statements
}

/** 数据写入后的 DDL：补 standalone 索引 + FK 约束（允许新行满足旧行引用）。返回执行的 SQL 列表。 */
export async function executeAdditiveAfterData(
  client: Client,
  plan: AdditiveSchemaPlan,
): Promise<string[]> {
  const statements: string[] = []
  for (const item of plan.createIndexes) statements.push(buildCreateIndexSql(item.index))
  for (const item of plan.addConstraints) {
    if (item.when !== 'after-data') continue
    statements.push(buildAddConstraintSql(item.table, item.constraint))
  }
  for (const sql of statements) await client.query(sql)
  return statements
}

/** 可加性 DDL 的逆操作 SQL（restore 用；按约束 → 索引 → 列 → 表）。 */
export function buildSchemaInverseSql(
  backup: BackupFile,
  skipTables: ReadonlySet<string> = new Set(),
): { constraints: string[]; indexes: string[]; columns: string[]; tables: string[] } {
  const constraints = backup.schema.addedConstraints.map((item) =>
    buildDropConstraintSql(item.table, item.name),
  )
  const indexes = backup.schema.createdIndexes.map((item) => buildDropIndexSql(item.name))
  const columns = backup.schema.addedColumns.map((item) =>
    buildDropColumnSql(item.table, item.column),
  )
  const tables = backup.schema.createdTables
    .filter((table) => !skipTables.has(table))
    .reverse()
    .map((table) => buildDropTableSql(table))
  return { constraints, indexes, columns, tables }
}

// ---------------------------------------------------------------------------
// DML
// ---------------------------------------------------------------------------

export function buildUpsertSql(
  table: string,
  columns: readonly string[],
  pkColumns: readonly string[],
  rowCount: number,
): string {
  const colList = columns.map(quoteIdent).join(', ')
  const values = Array.from({ length: rowCount }, (_, rowIndex) => {
    return `(${columns.map((_, columnIndex) => `$${rowIndex * columns.length + columnIndex + 1}`).join(', ')})`
  }).join(', ')
  const conflict = pkColumns.map(quoteIdent).join(', ')
  const nonPk = columns.filter((column) => !pkColumns.includes(column))
  if (nonPk.length === 0)
    return `INSERT INTO ${quoteIdent(table)} (${colList}) VALUES ${values} ON CONFLICT (${conflict}) DO NOTHING`
  const updates = nonPk
    .map((column) => `${quoteIdent(column)} = EXCLUDED.${quoteIdent(column)}`)
    .join(', ')
  return `INSERT INTO ${quoteIdent(table)} (${colList}) VALUES ${values} ON CONFLICT (${conflict}) DO UPDATE SET ${updates}`
}

export function buildInsertSql(
  table: string,
  columns: readonly string[],
  pkColumns: readonly string[],
  rowCount: number,
): string {
  const colList = columns.map(quoteIdent).join(', ')
  const values = Array.from({ length: rowCount }, (_, rowIndex) => {
    return `(${columns.map((_, columnIndex) => `$${rowIndex * columns.length + columnIndex + 1}`).join(', ')})`
  }).join(', ')
  const conflict = pkColumns.map(quoteIdent).join(', ')
  return `INSERT INTO ${quoteIdent(table)} (${colList}) VALUES ${values} ON CONFLICT (${conflict}) DO NOTHING`
}

export interface ApplyDataResult {
  batchesByTable: Map<string, number>
  rowsWritten: number
}

/** 按计划写入（表按 FK 拓扑序；每表按自引用深度排序；批大小受参数上限约束）。 */
export async function executeDataPlan(
  client: Client,
  plan: DataPlan,
  sourceTables: ReadonlyMap<string, SourceTableData>,
  metas: ReadonlyMap<string, TableRuntimeMeta>,
  batchSize: number,
): Promise<ApplyDataResult> {
  const batchesByTable = new Map<string, number>()
  let rowsWritten = 0
  for (const tablePlan of plan.tables) {
    if (tablePlan.writeRows.length === 0) {
      batchesByTable.set(tablePlan.table, 0)
      continue
    }
    const meta = metas.get(tablePlan.table)
    if (meta === undefined)
      throw new PreconditionError(`表 ${tablePlan.table} 缺失 meta（内部错误）`)
    const columns = tablePlan.columns
    const pkColumns = tablePlan.pkColumns
    const maxByParams = Math.max(1, Math.floor(60_000 / Math.max(1, columns.length)))
    const size = Math.max(1, Math.min(batchSize, maxByParams))
    let batches = 0
    for (let start = 0; start < tablePlan.writeRows.length; start += size) {
      const slice = tablePlan.writeRows.slice(start, start + size)
      const params = slice.flatMap((row) =>
        columns.map((column) => prepareWriteValue(row[column], meta.columnsByName.get(column))),
      )
      const sql =
        tablePlan.mode === 'upsert'
          ? buildUpsertSql(tablePlan.table, columns, pkColumns, slice.length)
          : buildInsertSql(tablePlan.table, columns, pkColumns, slice.length)
      await client.query(sql, params)
      batches++
      rowsWritten += slice.length
    }
    batchesByTable.set(tablePlan.table, batches)
  }
  return { batchesByTable, rowsWritten }
}

export interface VerifyResult {
  mismatches: string[]
  /** table → pkKey → rowDigest(restoreColumns)（用于 backup.afterSha） */
  afterDigests: Map<string, Map<string, string>>
}

/** 写后重读校验：每一行写入行必须存在，且源列与目标一致；同时算 afterSha。 */
export async function verifyWrittenRows(
  client: Client,
  plan: DataPlan,
  sourceTables: ReadonlyMap<string, SourceTableData>,
  metas: ReadonlyMap<string, TableRuntimeMeta>,
  targetSchema: SchemaSnapshot,
  restoreColumnsByTable: ReadonlyMap<string, readonly string[]>,
): Promise<VerifyResult> {
  const mismatches: string[] = []
  const afterDigests = new Map<string, Map<string, string>>()
  for (const tablePlan of plan.tables) {
    const digests = new Map<string, string>()
    afterDigests.set(tablePlan.table, digests)
    if (tablePlan.writeRows.length === 0) continue
    const meta = metas.get(tablePlan.table)
    const actual = targetSchema.tables[tablePlan.table]
    if (meta === undefined || actual === undefined) {
      mismatches.push(`${tablePlan.table}: 写后目标 schema 缺表/meta`)
      continue
    }
    const tuples = tablePlan.writeRows.map((row) =>
      tablePlan.pkColumns.map((column) => String(keyValue(row[column]) ?? '')),
    )
    const rows = await fetchTargetRowsByPk(client, tablePlan.table, tablePlan.pkColumns, tuples)
    const targetPk = actual.primaryKey.length > 0 ? actual.primaryKey : tablePlan.pkColumns
    const byPk = new Map(rows.map((row) => [pkKeyOf(row, targetPk), row] as const))
    for (const row of tablePlan.writeRows) {
      const pkKey = pkKeyOf(row, tablePlan.pkColumns)
      const targetRow = byPk.get(pkKey)
      if (targetRow === undefined) {
        mismatches.push(`${tablePlan.table} PK=${pkKey}: 写入后找不到行`)
        continue
      }
      for (const column of tablePlan.columns) {
        if (!valuesEqual(row[column], targetRow[column], meta.columnsByName.get(column))) {
          mismatches.push(`${tablePlan.table} PK=${pkKey} 列 ${column}: 写入值 ≠ 目标回读值`)
          break
        }
      }
      const restoreColumns = restoreColumnsByTable.get(tablePlan.table) ?? []
      digests.set(pkKey, rowDigest(targetRow, restoreColumns))
    }
  }
  return { mismatches, afterDigests }
}

// ---------------------------------------------------------------------------
// 备份
// ---------------------------------------------------------------------------

export interface BackupSkeletonInput {
  runId: string
  direction: 'demo-to-prod' | 'prod-to-demo'
  sourceManifestDigest: string
  targetSchemaBefore: SchemaSnapshot
  targetDatabase: string
  targetSchemaFingerprint: string
  plan: DataPlan
  targetState: {
    existingByPk: ReadonlyMap<string, ReadonlyMap<string, Record<string, unknown>>>
    rowCounts: ReadonlyMap<string, number>
  }
  executableSchemaPlan?: AdditiveSchemaPlan
  executedDdl: readonly string[]
}

/** 写前生成备份骨架：被更新行的旧值（restoreColumns）+ 被插入行的 PK + 已执行的 DDL 记录。 */
export function buildBackup(input: BackupSkeletonInput): {
  backup: BackupFile
  restoreColumnsByTable: Map<string, string[]>
} {
  const beforeTables = input.targetSchemaBefore.tables
  const tables: BackupTable[] = []
  const restoreColumnsByTable = new Map<string, string[]>()
  for (const tablePlan of input.plan.tables) {
    const before = beforeTables[tablePlan.table]
    const beforeColumns = new Set(before?.columns.map((column) => column.name) ?? [])
    const restoreColumns = tablePlan.columns.filter((column) => beforeColumns.has(column))
    restoreColumnsByTable.set(tablePlan.table, restoreColumns)
    const inserted: BackupPkRef[] = []
    const updated: BackupUpdatedRow[] = []
    const existing = input.targetState.existingByPk.get(tablePlan.table)
    tablePlan.writeRows.forEach((row, index) => {
      const pk = pickPk(row, tablePlan.pkColumns)
      const kind = tablePlan.writeKinds[index]
      if (kind === 'insert') {
        inserted.push({ pk })
      } else {
        const oldRow = existing?.get(pkKeyOf(row, tablePlan.pkColumns))
        const oldPicked: Record<string, unknown> = {}
        for (const column of restoreColumns) oldPicked[column] = oldRow?.[column] ?? null
        updated.push({ pk, before: oldPicked })
      }
    })
    tables.push({
      table: tablePlan.table,
      mode: tablePlan.mode,
      pkColumns: tablePlan.pkColumns,
      restoreColumns,
      inserted,
      updated,
    })
  }
  const schemaChanges = {
    createdTables: [...(input.executableSchemaPlan?.createTables ?? [])],
    addedColumns: (input.executableSchemaPlan?.addColumns ?? []).map((item) => ({
      table: item.table,
      column: item.column.name,
    })),
    addedConstraints: (input.executableSchemaPlan?.addConstraints ?? []).map((item) => ({
      table: item.table,
      name: item.constraint.name,
    })),
    createdIndexes: (input.executableSchemaPlan?.createIndexes ?? []).map((item) => ({
      name: item.index.name,
    })),
  }
  const preRowCounts: Record<string, number> = {}
  for (const tablePlan of input.plan.tables) {
    preRowCounts[tablePlan.table] = input.targetState.rowCounts.get(tablePlan.table) ?? 0
  }
  const backup: BackupFile = {
    kind: 'db-data-plane-backup',
    formatVersion: 1,
    runId: input.runId,
    direction: input.direction,
    createdAt: new Date().toISOString(),
    sourceManifestDigest: input.sourceManifestDigest,
    target: {
      database: input.targetDatabase,
      schemaFingerprint: input.targetSchemaFingerprint,
      schemaBeforeFingerprint: input.targetSchemaBefore.fingerprint,
    },
    schema: schemaChanges,
    tables,
    preRowCounts,
  }
  return { backup, restoreColumnsByTable }
}

export function writeBackupFile(path: string, backup: BackupFile): void {
  writeFileSync(path, `${JSON.stringify(backup, null, 2)}\n`, 'utf8')
}

export function readBackupFile(path: string): BackupFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new PreconditionError(
      `备份文件无法解析（${path}）：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new PreconditionError(`${path} 不是备份对象`)
  const backup = parsed as Partial<BackupFile>
  if (backup.kind !== 'db-data-plane-backup' || backup.formatVersion !== 1)
    throw new PreconditionError(`${path} 不是 db-data-plane-backup v1 备份`)
  if (!Array.isArray(backup.tables)) throw new PreconditionError(`${path} 缺 tables`)
  return backup as BackupFile
}

// ---------------------------------------------------------------------------
// 恢复（逆操作）
// ---------------------------------------------------------------------------

export interface RestoreOptions {
  apply: boolean
  force: boolean
  strict: boolean
  allowDifferentTarget: boolean
  targetDatabase: string
}

export interface RestorePlanResult {
  summary: RestoreSummary
  deletes: { table: string; pkColumns: string[]; pks: Record<string, unknown>[] }[]
  restores: { table: string; columns: string[]; rows: Record<string, unknown>[] }[]
  dropConstraints: string[]
  dropIndexes: string[]
  dropColumns: string[]
  dropTables: string[]
}

/**
 * 计算恢复计划（只读）：逆 FK 拓扑删除插入行 → 正 FK 拓扑写回旧值 → 逆 schema 操作。
 * 不执行写；调用方在 apply 时按计划执行。
 */
export async function planRestore(
  client: Client,
  backup: BackupFile,
  targetSchema: SchemaSnapshot,
  options: RestoreOptions,
): Promise<RestorePlanResult> {
  if (options.targetDatabase !== backup.target.database && !options.allowDifferentTarget)
    throw new PreconditionError(
      `恢复目标库 ${options.targetDatabase} 与备份记录 ${backup.target.database} 不一致；确认无误请加 --allow-different-target`,
    )
  const conflicts: SkippedRow[] = []
  const skippedDetail = (
    table: string,
    pk: Record<string, unknown>,
    reason: SkippedRow['reason'],
    detail: string,
  ): void => {
    conflicts.push({ table, pk, reason, detail })
  }
  const metas = new Map<string, TableRuntimeMeta>()
  for (const [name, table] of Object.entries(targetSchema.tables))
    metas.set(name, tableRuntimeMeta(table))
  const backupTables = backup.tables.filter(
    (table) => targetSchema.tables[table.table] !== undefined,
  )
  const order = orderTablesForPlan(
    backupTables.map((table) => table.table),
    metas,
  )
  const orderIndex = new Map(order.map((table, index) => [table, index] as const))
  const deletes: RestorePlanResult['deletes'] = []
  const restores: RestorePlanResult['restores'] = []
  const tableReports: RestoreTableReport[] = []
  const extraRowsByTable = new Map<string, number>()
  const createdTables = new Set(backup.schema.createdTables)

  // 1) 收集每张表的当前行与操作（按逆拓扑序处理删除、正拓扑序处理恢复）
  const reverseTables = [...backupTables].sort(
    (a, b) => (orderIndex.get(b.table) ?? 0) - (orderIndex.get(a.table) ?? 0),
  )
  const forwardTables = [...backupTables].sort(
    (a, b) => (orderIndex.get(a.table) ?? 0) - (orderIndex.get(b.table) ?? 0),
  )

  for (const tableEntry of reverseTables) {
    const table = tableEntry.table
    const actual = targetSchema.tables[table]!
    const actualCols = new Set(actual.columns.map((column) => column.name))
    const report: RestoreTableReport = { table, deletes: 0, restores: 0, reinserts: 0, skipped: 0 }
    tableReports.push(report)
    if (
      tableEntry.pkColumns.some((column) => !actualCols.has(column)) ||
      tableEntry.restoreColumns.some((column) => !actualCols.has(column))
    ) {
      skippedDetail(
        table,
        {},
        'natural-key-conflict',
        `目标表 ${table} 的列已变化，缺恢复所需列；无法自动恢复该表（请人工核对）`,
      )
      report.skipped += tableEntry.inserted.length + tableEntry.updated.length
      continue
    }
    const rows = await fetchTargetRowsByPk(
      client,
      table,
      tableEntry.pkColumns,
      [...tableEntry.inserted, ...tableEntry.updated].map((item) =>
        tableEntry.pkColumns.map((column) => String(keyValue(item.pk[column]) ?? '')),
      ),
    )
    const targetPk = actual.primaryKey.length > 0 ? actual.primaryKey : tableEntry.pkColumns
    const byPk = new Map(rows.map((row) => [pkKeyOf(row, targetPk), row] as const))
    const insertPks: Record<string, unknown>[] = []
    for (const ref of tableEntry.inserted) {
      const pkKey = pkKeyOf(ref.pk, tableEntry.pkColumns)
      const current = byPk.get(pkKey)
      if (current === undefined) continue
      const currentHash = rowDigest(current, tableEntry.restoreColumns)
      if (options.force || currentHash === ref.afterSha) insertPks.push(ref.pk)
      else {
        skippedDetail(
          table,
          ref.pk,
          'natural-key-conflict',
          '插入行在运行后已被修改；默认跳过删除（--force 才强删）',
        )
        report.skipped++
      }
    }
    if (insertPks.length > 0) {
      // 自引用 FK（sys_dept.parent_id / sys_menu.pid）：删除必须子行先于父行（RESTRICT）。
      const selfRef = actual.constraints.find(
        (constraint) =>
          constraint.type === 'f' &&
          constraint.refTable === table &&
          (constraint.refColumns?.[0] ?? '') === 'id' &&
          constraint.columns.length === 1,
      )?.columns[0]
      if (selfRef !== undefined) {
        const depthCache = new Map<string, number>()
        const depthOf = (pk: Record<string, unknown>, stack: Set<string>): number => {
          const pkKey = pkKeyOf(pk, tableEntry.pkColumns)
          const cached = depthCache.get(pkKey)
          if (cached !== undefined) return cached
          if (stack.has(pkKey)) return 0
          const row = byPk.get(pkKey)
          const parent = row?.[selfRef]
          let depth = 0
          if (parent !== null && parent !== undefined) {
            const parentKey = pkKeyOf({ id: parent }, tableEntry.pkColumns)
            const parentInDelete = insertPks.some(
              (item) => pkKeyOf(item, tableEntry.pkColumns) === parentKey,
            )
            if (parentInDelete && parentKey !== pkKey) {
              stack.add(pkKey)
              depth = 1 + depthOf({ id: parent }, stack)
              stack.delete(pkKey)
            }
          }
          depthCache.set(pkKey, depth)
          return depth
        }
        insertPks.sort((a, b) => depthOf(b, new Set()) - depthOf(a, new Set()))
      }
      deletes.push({ table, pkColumns: tableEntry.pkColumns, pks: insertPks })
      report.deletes = insertPks.length
    }
    // 新建表若运行后多出备份之外的行：默认不 DROP（避免误删 post-run 数据）。
    if (createdTables.has(table)) {
      const count = await countTableRows(client, table)
      const known = tableEntry.inserted.length
      if (count > known) {
        extraRowsByTable.set(table, count - known)
        skippedDetail(
          table,
          {},
          'natural-key-conflict',
          `数据平面新建表 ${table} 在运行后多出 ${count - known} 行；默认不 DROP TABLE（--force 才强删）`,
        )
        report.skipped += 1
      }
    }
    // 更新行：
    const restoreRows: Record<string, unknown>[] = []
    for (const ref of tableEntry.updated) {
      const pkKey = pkKeyOf(ref.pk, tableEntry.pkColumns)
      const current = byPk.get(pkKey)
      if (current === undefined) {
        // 旧行已不存在 → 按 before 重新插入（upsert）
        const row: Record<string, unknown> = { ...ref.pk, ...ref.before }
        restoreRows.push(row)
        report.reinserts++
        continue
      }
      const currentHash = rowDigest(current, tableEntry.restoreColumns)
      if (options.force || currentHash === ref.afterSha) {
        const row: Record<string, unknown> = { ...ref.pk, ...ref.before }
        restoreRows.push(row)
        report.restores++
      } else {
        skippedDetail(
          table,
          ref.pk,
          'natural-key-conflict',
          '更新行在运行后又被修改；默认跳过恢复（--force 才覆盖）',
        )
        report.skipped++
      }
    }
    if (restoreRows.length > 0)
      restores.push({
        table,
        columns: [
          ...tableEntry.pkColumns,
          ...tableEntry.restoreColumns.filter((column) => !tableEntry.pkColumns.includes(column)),
        ],
        rows: restoreRows,
      })
  }

  // 2) schema 逆操作
  const skipDropTables = new Set<string>([...extraRowsByTable.keys()].filter(() => !options.force))
  const inverse = buildSchemaInverseSql(backup, skipDropTables)
  const schemaActions = [
    ...inverse.constraints,
    ...inverse.indexes,
    ...inverse.columns,
    ...inverse.tables,
  ]
  // 若目标 schema 已无某列/表（例如手工清理过），对应 DROP 仍幂等（IF EXISTS）

  // 3) 恢复顺序：删除子表先（reverseTables 顺序）、恢复父表先（forwardTables 顺序）
  // 上面 deletes/restores 已按 reverseTables 生成；把 restores 重新按 forward 排序。
  restores.sort((a, b) => (orderIndex.get(a.table) ?? 0) - (orderIndex.get(b.table) ?? 0))

  const summary: RestoreSummary = {
    backupPath: '',
    backupRunId: backup.runId,
    backupDirection: backup.direction,
    dryRun: !options.apply,
    forced: options.force,
    tables: tableReports.sort((a, b) => (a.table < b.table ? -1 : 1)),
    schemaRestored: false,
    schemaActions,
    skipped: conflicts.length,
    conflicts,
  }
  return {
    summary,
    deletes,
    restores,
    dropConstraints: inverse.constraints,
    dropIndexes: inverse.indexes,
    dropColumns: inverse.columns,
    dropTables: inverse.tables,
  }
}

/** 执行恢复计划（调用方负责事务与 strict 检查）。返回是否执行了 schema 逆操作。 */
export async function executeRestorePlan(
  client: Client,
  plan: RestorePlanResult,
  schemaSnapshot: SchemaSnapshot,
): Promise<{ schemaRestored: boolean }> {
  // 删除：子表先（plan.deletes 顺序）
  for (const deletePlan of plan.deletes) {
    const targetTable = schemaSnapshot.tables[deletePlan.table]
    const targetPk =
      targetTable !== undefined && targetTable.primaryKey.length > 0
        ? targetTable.primaryKey
        : deletePlan.pkColumns
    for (const pk of deletePlan.pks) {
      const where = deletePlan.pkColumns
        .map((column, index) => `${quoteIdent(column)}::text = $${index + 1}`)
        .join(' AND ')
      const params = deletePlan.pkColumns.map((column) => String(keyValue(pk[column]) ?? ''))
      const sql = `DELETE FROM ${quoteIdent(deletePlan.table)} WHERE ${where}`
      void targetPk
      await client.query(sql, params)
    }
  }
  // 恢复 / 重插：父表先
  for (const restore of plan.restores) {
    const meta = schemaSnapshot.tables[restore.table]
    if (meta === undefined) continue
    for (const part of chunkArray(
      restore.rows,
      Math.max(1, Math.floor(60_000 / Math.max(1, restore.columns.length))),
    )) {
      const params = part.flatMap((row) =>
        restore.columns.map((column) => {
          const columnDef = meta.columns.find((item) => item.name === column)
          return prepareWriteValue(row[column], columnDef)
        }),
      )
      const sql = buildUpsertSql(
        restore.table,
        restore.columns,
        restore.columns.filter((column) => meta.primaryKey.includes(column)),
        part.length,
      )
      await client.query(sql, params)
    }
  }
  let schemaRestored = false
  for (const sql of [
    ...plan.dropConstraints,
    ...plan.dropIndexes,
    ...plan.dropColumns,
    ...plan.dropTables,
  ]) {
    await client.query(sql)
    schemaRestored = true
  }
  return { schemaRestored }
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** 恢复前确认备份里涉及的约束/索引是否仍然存在（DROP IF EXISTS 幂等，无需预检）；但 FK 约束删除顺序要在 restore 前。 */

export { fkRefsOf }
