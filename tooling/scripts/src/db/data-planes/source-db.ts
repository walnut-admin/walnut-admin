/**
 * 从源库（Demo/Dev 或 Prod）读取待同步表的数据行。
 * - 列取源 schema 的完整列集（`SELECT *` 等价，显式列名）；按 PK 排序保证稳定。
 * - `--since` 只作用于 catalog 声明的 `sinceColumn`（三张事件表）；实体表始终全量（FK 闭包）。
 * - Prod→Demo 时在**读入后立即**做 strict 脱敏（未脱敏原值不进内存中的 target 计划/报告/备份）。
 */
import type { Client } from 'pg'
import type { SchemaSnapshot } from './types.ts'
import type { SourceTableData, WriteMode } from './types.ts'
import { PreconditionError } from '../../lib/errors.ts'
import { rowsDigest } from './checksum.ts'
import { applyPrivacy, type PrivacyContext } from './privacy.ts'
import { quoteIdent } from './schema.ts'

export interface ReadDbTablesOptions {
  /** 表 → 有效写入模式（已按 catalog / direction 决定） */
  modes: ReadonlyMap<string, WriteMode>
  /** 仅对带 sinceColumn 表生效的增量起点 */
  since?: Date
  /** 表 → 增量列（仅事件表；catalog.sinceColumn） */
  sinceColumns?: ReadonlyMap<string, string>
  /** Prod→Demo strict 脱敏上下文 */
  privacy?: PrivacyContext
}

export async function readDatabaseTables(
  client: Client,
  sourceSchema: SchemaSnapshot,
  tableNames: readonly string[],
  options: ReadDbTablesOptions,
): Promise<Map<string, SourceTableData>> {
  const out = new Map<string, SourceTableData>()
  for (const table of tableNames) {
    const schemaTable = sourceSchema.tables[table]
    if (schemaTable === undefined) {
      throw new PreconditionError(`源库缺少表 ${table}（schema 快照与源库不一致？）`)
    }
    const columns = schemaTable.columns.map((column) => column.name)
    const primaryKey = schemaTable.primaryKey
    if (primaryKey.length === 0)
      throw new PreconditionError(`源表 ${table} 没有主键；数据平面按 PK 判重，无法同步`)
    const sinceColumn = options.sinceColumns?.get(table)
    const useSince =
      options.since !== undefined && sinceColumn !== undefined && columns.includes(sinceColumn)
    const columnSql = columns.map(quoteIdent).join(', ')
    const orderSql = primaryKey.map(quoteIdent).join(', ')
    const sql = useSince
      ? `SELECT ${columnSql} FROM ${quoteIdent(table)} WHERE ${quoteIdent(sinceColumn!)} >= $1::timestamptz ORDER BY ${orderSql}`
      : `SELECT ${columnSql} FROM ${quoteIdent(table)} ORDER BY ${orderSql}`
    const params = useSince ? [options.since!.toISOString()] : []
    const result = await client.query<Record<string, unknown>>(sql, params)
    let rows = result.rows
    if (options.privacy !== undefined) {
      rows = rows.map((row) => applyPrivacy(table, row, options.privacy!))
    }
    const mode = options.modes.get(table)
    if (mode === undefined) throw new PreconditionError(`表 ${table} 没有有效写入模式（内部错误）`)
    out.set(table, {
      table,
      columns,
      primaryKey: [...primaryKey],
      rows,
      mode,
      rowsSha256: rowsDigest(rows, columns, primaryKey),
      bundleDir: undefined,
      file: undefined,
    })
  }
  return out
}
