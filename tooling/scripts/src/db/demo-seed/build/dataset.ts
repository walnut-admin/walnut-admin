/**
 * Demo 数据集总装：按 TABLE_SPECS（FK 拓扑序）汇总 16 张表的行数组；行字段统一按 COLUMNS 顺序重排。
 */
import { DEFAULT_AS_OF, DEMO_SEED, DEMO_TABLES, MIN_AS_OF, TABLE_SPECS } from '../constants.ts'
import { parseIso } from '../time.ts'
import { buildAppErrors } from './app-errors.ts'
import { buildAuthLogs } from './auth-logs.ts'
import { buildDemoBusiness } from './demo.ts'
import { buildDevices } from './devices.ts'
import { buildMonitorUsers } from './monitor.ts'
import { buildOperateLogs } from './operate-logs.ts'
import { buildOrg } from './org.ts'

export type DemoRow = Record<string, unknown>

export interface BuildOptions {
  seed?: string
  /** 锚点 ISO；缺省 2026-12-18T14:30:00Z；只允许 ≥ MIN_AS_OF（防止固定历史日期落到未来） */
  asOf?: string
}

export interface BuiltDataset {
  seed: string
  anchor: Date
  asOf: string
  tables: Record<string, DemoRow[]>
  columns: Record<string, readonly string[]>
  /** 每表行数（manifest.summary.byTable 同源） */
  rowCounts: Record<string, number>
  totalRows: number
}

function normalizeRows(
  table: string,
  rows: readonly DemoRow[],
  columns: readonly string[],
  expectedColumnOrder?: readonly string[],
): DemoRow[] {
  if (expectedColumnOrder !== undefined) {
    const a = [...columns].sort().join(',')
    const b = [...expectedColumnOrder].sort().join(',')
    if (a !== b)
      throw new Error(`${table}: builder 列集与声明列集不一致\n  builder: ${a}\n  declared: ${b}`)
  }
  const columnSet = new Set(columns)
  return rows.map((row, index) => {
    const keys = Object.keys(row)
    if (keys.length !== columns.length || keys.some((key) => !columnSet.has(key))) {
      throw new Error(`${table} 第 ${index} 行列集不一致：${keys.join(',')}`)
    }
    const ordered: DemoRow = {}
    for (const key of columns) ordered[key] = row[key]
    return ordered
  })
}

export function buildDemoDataset(options: BuildOptions = {}): BuiltDataset {
  const seed = options.seed ?? DEMO_SEED
  if (seed.trim() === '') throw new Error('buildDemoDataset: seed 不能为空')
  const asOfRaw = options.asOf ?? DEFAULT_AS_OF
  const anchor = parseIso(asOfRaw, 'asOf')
  const min = parseIso(MIN_AS_OF, 'MIN_AS_OF')
  if (anchor.getTime() < min.getTime()) {
    throw new Error(`buildDemoDataset: as-of 不能早于 ${MIN_AS_OF}（固定历史日期会落到锚点之后）`)
  }
  const asOf = anchor.toISOString()

  const org = buildOrg(anchor)
  const devices = buildDevices(anchor)
  const demo = buildDemoBusiness(anchor)
  const auth = buildAuthLogs(anchor, seed, devices.runtime)
  const operate = buildOperateLogs(anchor, seed, devices.runtime)
  const monitor = buildMonitorUsers(anchor, devices.runtime)
  const errors = buildAppErrors(anchor, seed, devices.runtime)

  const rawTables: Record<string, DemoRow[]> = {
    ...org.tables,
    ...devices.tables,
    ...demo.tables,
    ...auth.tables,
    ...operate.tables,
    ...monitor.tables,
    ...errors.tables,
  }
  const rawColumns: Record<string, readonly string[]> = {
    ...org.columns,
    ...devices.columns,
    ...demo.columns,
    ...auth.columns,
    ...operate.columns,
    ...monitor.columns,
    ...errors.columns,
  }

  const known = new Set(DEMO_TABLES)
  for (const name of Object.keys(rawTables)) {
    if (!known.has(name)) throw new Error(`buildDemoDataset: 未登记的表 ${name}`)
  }
  const tables: Record<string, DemoRow[]> = {}
  const columns: Record<string, readonly string[]> = {}
  const rowCounts: Record<string, number> = {}
  let totalRows = 0
  for (const spec of TABLE_SPECS) {
    const rows = rawTables[spec.name]
    const cols = rawColumns[spec.name]
    if (rows === undefined || cols === undefined) {
      throw new Error(`buildDemoDataset: 缺少表 ${spec.name} 的构建结果`)
    }
    tables[spec.name] = normalizeRows(spec.name, rows, cols)
    columns[spec.name] = cols
    rowCounts[spec.name] = rows.length
    totalRows += rows.length
  }

  return { seed, anchor, asOf, tables, columns, rowCounts, totalRows }
}
