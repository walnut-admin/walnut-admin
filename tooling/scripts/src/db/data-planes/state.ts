/**
 * 目标库只读状态采集（供 planner 使用）：源 PK 对应目标行、自然键占用、FK 父键、实际列集。
 *
 * 只读：全部是 `SELECT`。dry-run 期间它看到的是**未加列/未建表**的真实目标库状态；
 * apply 期间在 additive DDL 之后调用，看到的是 DDL 后的真实状态。
 */
import type { Client } from 'pg'
import type { TableRuntimeMeta } from './schema.ts'
import type { NaturalKey, SchemaSnapshot, SourceTableData, TargetState } from './types.ts'
import { Buffer } from 'node:buffer'
import { naturalKeyOf, pkKeyOf } from './checksum.ts'
import { quoteIdent } from './schema.ts'

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

function textValues(
  rows: readonly Record<string, unknown>[],
  columns: readonly string[],
): string[][] {
  const seen = new Set<string>()
  const tuples: string[][] = []
  for (const row of rows) {
    const tuple = columns.map((column) => {
      const value = row[column]
      if (value === null || value === undefined) return '\u0000null'
      return value instanceof Date
        ? value.toISOString()
        : Buffer.isBuffer(value)
          ? value.toString('base64')
          : String(value)
    })
    const key = tuple.join('\u001F')
    if (!seen.has(key)) {
      seen.add(key)
      tuples.push(tuple)
    }
  }
  return tuples
}

/** 按 PK 批量取目标行：单列 `col::text = ANY($1)`；复合 `(a::text,b::text) IN (SELECT * FROM unnest(...))`。 */
export async function fetchTargetRowsByPk(
  client: Client,
  table: string,
  pkColumns: readonly string[],
  pkTuples: readonly string[][],
  chunkSize = 400,
): Promise<Record<string, unknown>[]> {
  if (pkColumns.length === 0 || pkTuples.length === 0) return []
  const out: Record<string, unknown>[] = []
  for (const part of chunk(pkTuples, chunkSize)) {
    let sql: string
    let params: unknown[]
    if (pkColumns.length === 1) {
      sql = `SELECT * FROM ${quoteIdent(table)} WHERE ${quoteIdent(pkColumns[0]!)}::text = ANY($1::text[])`
      params = [part.map((tuple) => tuple[0]!)]
    } else {
      const columns = pkColumns.map((column) => `${quoteIdent(column)}::text`).join(', ')
      const arrays = pkColumns.map((_, index) => `$${index + 1}::text[]`).join(', ')
      sql = `SELECT * FROM ${quoteIdent(table)} WHERE (${columns}) IN (SELECT * FROM unnest(${arrays}))`
      params = pkColumns.map((_, index) => part.map((tuple) => tuple[index]!))
    }
    const result = await client.query<Record<string, unknown>>(sql, params)
    out.push(...result.rows)
  }
  return out
}

export interface CollectTargetStateOptions {
  sourceTables: ReadonlyMap<string, SourceTableData>
  /** 有效 schema 的运行时元数据（含 dry-run 拟新增列/表/FK） */
  metas: ReadonlyMap<string, TableRuntimeMeta>
  naturalKeys: ReadonlyMap<string, readonly NaturalKey[]>
  /** 目标库**真实** schema 快照（dry-run 时未 DDL；apply 时已 DDL） */
  targetSnapshot: SchemaSnapshot
  withRowCounts?: boolean
}

/** 采集目标库状态（只读）。 */
export async function collectTargetState(
  client: Client,
  options: CollectTargetStateOptions,
): Promise<TargetState> {
  const existingByPk: TargetState['existingByPk'] = new Map()
  const naturalOwners: TargetState['naturalOwners'] = new Map()
  const targetRefKeys: TargetState['targetRefKeys'] = new Map()
  const existingColumns: TargetState['existingColumns'] = new Map()
  const rowCounts: TargetState['rowCounts'] = new Map()
  const targetTables = options.targetSnapshot.tables

  const ensureRefSet = (refTable: string, refColumn: string): Set<string> => {
    if (!targetRefKeys.has(refTable)) targetRefKeys.set(refTable, new Map())
    const tableIndex = targetRefKeys.get(refTable)!
    if (!tableIndex.has(refColumn)) tableIndex.set(refColumn, new Set())
    return tableIndex.get(refColumn)!
  }

  for (const [table, source] of options.sourceTables) {
    const actualTable = targetTables[table]
    const actualColumns = new Set(actualTable?.columns.map((column) => column.name) ?? [])
    existingColumns.set(table, actualColumns)
    const meta = options.metas.get(table)
    if (meta === undefined) continue

    // 1) 源 PK 对应的目标行（用于 upsert 比较 / insert 判存在 / 备份）
    const pkColumns = source.primaryKey
    if (
      actualTable !== undefined &&
      pkColumns.length > 0 &&
      pkColumns.every((column) => actualColumns.has(column))
    ) {
      const tuples = textValues(source.rows, pkColumns)
      const rows = await fetchTargetRowsByPk(client, table, pkColumns, tuples)
      const targetPk = actualTable.primaryKey.length > 0 ? actualTable.primaryKey : pkColumns
      const map = new Map<string, Record<string, unknown>>()
      for (const row of rows) map.set(pkKeyOf(row, targetPk), row)
      existingByPk.set(table, map)
    } else {
      existingByPk.set(table, new Map())
    }

    // 2) 自然键 owner（同键不同 PK 的保护）
    const owners = new Map<string, string>()
    if (actualTable !== undefined) {
      const targetPk = actualTable.primaryKey.length > 0 ? actualTable.primaryKey : pkColumns
      for (const key of options.naturalKeys.get(table) ?? []) {
        if (
          !key.columns.every(
            (column) => actualColumns.has(column) && source.columns.includes(column),
          )
        )
          continue
        const sourceValues = source.rows
          .map((row) => row[key.columns[0]!])
          .filter((value) => value !== null && value !== undefined)
        if (sourceValues.length === 0) continue
        // 逐列 ANY 过滤（可能过取），再在 JS 里按完整自然键精确匹配。
        const conditions: string[] = []
        const params: unknown[] = []
        for (const column of key.columns) {
          const values = new Set<string>()
          for (const row of source.rows) {
            const value = row[column]
            if (value !== null && value !== undefined) values.add(String(value))
          }
          params.push([...values])
          conditions.push(`${quoteIdent(column)}::text = ANY($${params.length}::text[])`)
        }
        const rows = await client.query<Record<string, unknown>>(
          `SELECT * FROM ${quoteIdent(table)} WHERE ${conditions.join(' AND ')}`,
          params,
        )
        for (const targetRow of rows.rows) {
          const value = naturalKeyOf(targetRow, key.columns)
          if (value === null) continue
          owners.set(value, pkKeyOf(targetRow, targetPk))
        }
      }
    }
    naturalOwners.set(table, owners)

    // 3) 目标库已有的 FK 被引用值（只查源行里出现过的值；避免全表扫）
    for (const fk of meta.foreignKeys) {
      if (!source.columns.includes(fk.column)) continue
      const values = new Set<string>()
      for (const row of source.rows) {
        const value = row[fk.column]
        if (value !== null && value !== undefined) values.add(String(value))
      }
      if (values.size === 0) continue
      const refTable = targetTables[fk.refTable]
      if (refTable === undefined) continue
      if (!refTable.columns.some((column) => column.name === fk.refColumn)) continue
      for (const part of chunk([...values], 1000)) {
        const result = await client.query<{ v: string }>(
          `SELECT DISTINCT ${quoteIdent(fk.refColumn)}::text AS v FROM ${quoteIdent(fk.refTable)} WHERE ${quoteIdent(fk.refColumn)}::text = ANY($1::text[])`,
          [part],
        )
        const set = ensureRefSet(fk.refTable, fk.refColumn)
        for (const row of result.rows) set.add(row.v)
      }
    }

    if (options.withRowCounts === true && actualTable !== undefined) {
      const countResult = await client.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM ${quoteIdent(table)}`,
      )
      rowCounts.set(table, Number(countResult.rows[0]?.n ?? '0'))
    }
  }

  return { existingByPk, naturalOwners, targetRefKeys, existingColumns, rowCounts }
}
