import type { TableRuntimeMeta } from './schema.ts'
import type {
  DataPlan,
  NaturalKey,
  SkippedRow,
  SourceTableData,
  TablePlan,
  TargetState,
  WriteMode,
} from './types.ts'
/**
 * 纯数据写入计划（不访问 DB）——冲突 / FK 闭包 / 幂等比较都在这里，便于单测。
 *
 * 规则（详见 plan §5）：
 * - 自然键冲突（同键不同 PK）→ 跳过并记 conflict（默认不写、不覆盖）。
 * - upsert：PK 不存在 → insert；存在且同步列有差异 → update；全同 → unchanged。
 * - insert/append：PK 不存在 → insert；已存在 → unchanged（不覆盖）。
 * - FK 闭包：父键必须存在于目标库或本次候选写入集；否则 `missing-parent` 跳过并级联。
 * - 写入行按自引用父深度排序；表按 FK 拓扑序输出（order）。
 * - v1 不产生任何 DELETE。
 */
import { PreconditionError, ViolationError } from '../../lib/errors.ts'
import { canonicalJson, naturalKeyOf, pkKeyOf, rowsDigest, sha256Hex } from './checksum.ts'
import { valuesEqual } from './schema.ts'

export interface PlannerInput {
  direction: 'demo-to-prod' | 'prod-to-demo'
  sourceTables: ReadonlyMap<string, SourceTableData>
  /** 有效 schema 的运行时 meta（apply 后重读 / dry-run 模拟；含源新增列与 FK） */
  metas: ReadonlyMap<string, TableRuntimeMeta>
  /** 每表自然键（catalog） */
  naturalKeys: ReadonlyMap<string, readonly NaturalKey[]>
  targetState: TargetState
}

interface Candidate {
  table: string
  row: Record<string, unknown>
  pkKey: string
  kind: 'insert' | 'update'
}

/** 表级 FK 拓扑序（仅考虑选中的源表；自引用不算环）。 */
export function orderTablesForPlan(
  tables: readonly string[],
  metas: ReadonlyMap<string, TableRuntimeMeta>,
): string[] {
  const picked = new Set(tables)
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const ordered: string[] = []
  const visit = (table: string): void => {
    if (visited.has(table)) return
    if (visiting.has(table))
      throw new ViolationError(
        `FK 依赖成环：${[...visiting, table].join(' -> ')} —— 无法确定装载顺序`,
      )
    visiting.add(table)
    const meta = metas.get(table)
    for (const fk of meta?.foreignKeys ?? []) {
      if (fk.refTable !== table && picked.has(fk.refTable)) visit(fk.refTable)
    }
    visiting.delete(table)
    visited.add(table)
    ordered.push(table)
  }
  for (const table of [...tables].sort()) visit(table)
  return ordered
}

/** 按自引用 FK 的父深度稳定排序；父行不在本次候选集（已在目标库）视为深度 0。 */
export function orderRowsBySelfRef(
  table: string,
  candidates: readonly Candidate[],
  selfRef: string | null,
): Candidate[] {
  if (selfRef === null || candidates.length <= 1) return [...candidates]
  const byId = new Map<string, Candidate>()
  for (const candidate of candidates) byId.set(String(candidate.row.id), candidate)
  const depthCache = new Map<string, number>()
  const visiting = new Set<string>()
  const depthOf = (id: string): number => {
    const cached = depthCache.get(id)
    if (cached !== undefined) return cached
    if (visiting.has(id))
      throw new ViolationError(`${table}.${selfRef} 自引用成环（row id=${id}）—— 无法排序写入`)
    const candidate = byId.get(id)
    if (candidate === undefined) return 0
    visiting.add(id)
    const parent = candidate.row[selfRef]
    let depth = 0
    if (parent !== null && parent !== undefined) {
      const parentId = String(parent)
      if (parentId !== id && byId.has(parentId)) depth = depthOf(parentId) + 1
    }
    visiting.delete(id)
    depthCache.set(id, depth)
    return depth
  }
  return candidates
    .map((candidate, index) => ({ candidate, index, depth: depthOf(String(candidate.row.id)) }))
    .sort((a, b) => a.depth - b.depth || a.index - b.index)
    .map((entry) => entry.candidate)
}

function diffFromTarget(
  sourceRow: Record<string, unknown>,
  targetRow: Record<string, unknown>,
  columns: readonly string[],
  meta: TableRuntimeMeta,
): boolean {
  for (const column of columns) {
    const columnDef = meta.columnsByName.get(column)
    if (!Object.hasOwn(targetRow, column)) {
      // 目标列尚不存在（dry-run 的 additive 列尚未加）：源值为 null 时视为一致，否则需要写。
      if (sourceRow[column] !== null && sourceRow[column] !== undefined) return true
      continue
    }
    if (!valuesEqual(sourceRow[column], targetRow[column], columnDef)) return true
  }
  return false
}

export function buildDataPlan(input: PlannerInput): DataPlan {
  const order = orderTablesForPlan([...input.sourceTables.keys()], input.metas)
  const skipped: SkippedRow[] = []
  /** table → 候选行（insert/update） */
  const candidatesByTable = new Map<string, Candidate[]>()
  const unchangedByTable = new Map<string, number>()
  const conflictCountByTable = new Map<string, number>()
  const sourceRowsByTable = new Map<string, number>()

  for (const table of order) {
    const source = input.sourceTables.get(table)!
    const meta = input.metas.get(table)
    if (meta === undefined)
      throw new PreconditionError(`缺少表 ${table} 的有效 schema 元数据（内部错误）`)
    const state = input.targetState
    const existing = state.existingByPk.get(table) ?? new Map<string, Record<string, unknown>>()
    const owners = state.naturalOwners.get(table) ?? new Map<string, string>()
    const naturalKeys = input.naturalKeys.get(table) ?? []
    const candidates: Candidate[] = []
    let unchanged = 0
    let conflicts = 0
    sourceRowsByTable.set(table, source.rows.length)

    const pkColumns = meta.primaryKey.length > 0 ? meta.primaryKey : source.primaryKey
    for (const row of source.rows) {
      const pkKey = pkKeyOf(row, pkColumns)
      // 1) 自然键保护：目标库已有「同自然键、不同 PK」的行 → 不覆盖、不写入。
      let naturalConflict = false
      for (const key of naturalKeys) {
        if (!key.columns.every((column) => Object.hasOwn(row, column))) continue
        const value = naturalKeyOf(row, key.columns)
        if (value === null) continue
        const owner = owners.get(value)
        if (owner !== undefined && owner !== pkKey) {
          naturalConflict = true
          skipped.push({
            table,
            pk: Object.fromEntries(pkColumns.map((column) => [column, row[column] ?? null])),
            reason: 'natural-key-conflict',
            detail: `自然键 (${key.columns.join(',')}) 已被目标库另一行占用（目标 PK=${owner}）；不覆盖`,
          })
          conflicts++
          break
        }
      }
      if (naturalConflict) continue

      const targetRow = existing.get(pkKey)
      if (source.mode === 'upsert') {
        if (targetRow === undefined) {
          candidates.push({ table, row, pkKey, kind: 'insert' })
        } else if (diffFromTarget(row, targetRow, source.columns, meta)) {
          candidates.push({ table, row, pkKey, kind: 'update' })
        } else {
          unchanged++
        }
      } else {
        // insert / append：只插缺失；已存在一律不覆盖
        if (targetRow === undefined) candidates.push({ table, row, pkKey, kind: 'insert' })
        else unchanged++
      }
    }
    candidatesByTable.set(table, candidates)
    unchangedByTable.set(table, unchanged)
    conflictCountByTable.set(table, conflicts)
  }

  // ── FK 闭包级联 ────────────────────────────────────────────────────────────
  type RefIndex = Map<string, Map<string, Set<string>>>
  const targetRefs = input.targetState.targetRefKeys
  let changed = true
  while (changed) {
    changed = false
    const available: RefIndex = new Map()
    const ensure = (refTable: string, refColumn: string): Set<string> => {
      if (!available.has(refTable)) available.set(refTable, new Map())
      const tableIndex = available.get(refTable)!
      if (!tableIndex.has(refColumn)) tableIndex.set(refColumn, new Set())
      return tableIndex.get(refColumn)!
    }
    for (const [refTable, columns] of targetRefs) {
      for (const [refColumn, values] of columns) {
        const set = ensure(refTable, refColumn)
        for (const value of values) set.add(value)
      }
    }
    for (const table of order) {
      const list = candidatesByTable.get(table) ?? []
      if (list.length === 0) continue
      // 本次候选行能提供的所有被引用列值（包括复合 PK 的每个单列；FK 都是单列）。
      const referencedColumns = new Set<string>()
      for (const other of order) {
        for (const fk of input.metas.get(other)?.foreignKeys ?? []) {
          if (fk.refTable === table) referencedColumns.add(fk.refColumn)
        }
      }
      for (const column of referencedColumns) {
        const set = ensure(table, column)
        for (const candidate of list) {
          const value = candidate.row[column]
          if (value !== null && value !== undefined) set.add(String(value))
        }
      }
    }
    for (const table of order) {
      const list = candidatesByTable.get(table) ?? []
      if (list.length === 0) continue
      const meta = input.metas.get(table)!
      const kept: Candidate[] = []
      for (const candidate of list) {
        let missing: string | null = null
        for (const fk of meta.foreignKeys) {
          if (!Object.hasOwn(candidate.row, fk.column)) continue
          const value = candidate.row[fk.column]
          if (value === null || value === undefined) continue
          const values = available.get(fk.refTable)?.get(fk.refColumn)
          if (values === undefined || !values.has(String(value))) {
            missing = `${fk.column}=${String(value)} 在 ${fk.refTable}.${fk.refColumn} 不存在（目标库与本次候选集都没有）`
            break
          }
        }
        if (missing === null) {
          kept.push(candidate)
          continue
        }
        changed = true
        skipped.push({
          table,
          pk: Object.fromEntries(
            meta.primaryKey.map((column) => [column, candidate.row[column] ?? null]),
          ),
          reason: 'missing-parent',
          detail: missing,
        })
      }
      candidatesByTable.set(table, kept)
    }
  }

  // ── 生成表计划 ──────────────────────────────────────────────────────────────
  const tables: TablePlan[] = []
  for (const table of order) {
    const source = input.sourceTables.get(table)!
    const meta = input.metas.get(table)!
    const candidates = candidatesByTable.get(table) ?? []
    const ordered = orderRowsBySelfRef(table, candidates, meta.selfRef)
    const pkColumns = meta.primaryKey.length > 0 ? meta.primaryKey : source.primaryKey
    const rowsSha256 = rowsDigest(source.rows, source.columns, pkColumns)
    tables.push({
      table,
      mode: source.mode,
      sourceRows: sourceRowsByTable.get(table) ?? source.rows.length,
      inserts: ordered.filter((candidate) => candidate.kind === 'insert').length,
      updates: ordered.filter((candidate) => candidate.kind === 'update').length,
      unchanged: unchangedByTable.get(table) ?? 0,
      skipped: skipped.filter((item) => item.table === table).length,
      writeRows: ordered.map((candidate) => candidate.row),
      writeKinds: ordered.map((candidate) => candidate.kind),
      pkColumns,
      columns: [...source.columns],
      rowsSha256,
    })
  }

  // ── 计划摘要 ────────────────────────────────────────────────────────────────
  const digestPayload = {
    direction: input.direction,
    tables: tables.map((table) => ({
      table: table.table,
      mode: table.mode,
      sourceRows: table.sourceRows,
      rowsSha256: table.rowsSha256,
      inserts: table.inserts,
      updates: table.updates,
      unchanged: table.unchanged,
      skipped: table.skipped,
      writePks: table.writeRows.map((row, index) => ({
        kind: table.writeKinds[index],
        pk: pkKeyOf(row, table.pkColumns),
      })),
    })),
    skipped: skipped.map((item) => ({ table: item.table, reason: item.reason, pk: item.pk })),
  }
  const planDigest = sha256Hex(canonicalJson(digestPayload))
  const summary = {
    tables: tables.length,
    sourceRows: tables.reduce((sum, table) => sum + table.sourceRows, 0),
    inserts: tables.reduce((sum, table) => sum + table.inserts, 0),
    updates: tables.reduce((sum, table) => sum + table.updates, 0),
    unchanged: tables.reduce((sum, table) => sum + table.unchanged, 0),
    skipped: skipped.length,
    conflicts: skipped.filter((item) => item.reason === 'natural-key-conflict').length,
    missingParents: skipped.filter((item) => item.reason === 'missing-parent').length,
  }
  return { direction: input.direction, order, tables, skipped, summary, planDigest }
}

/** 计划里各表写后需重读的行数（校验用）。 */
export function planWritePks(plan: DataPlan): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const table of plan.tables) {
    out.set(
      table.table,
      table.writeRows.map((row) => pkKeyOf(row, table.pkColumns)),
    )
  }
  return out
}

export type { WriteMode }
