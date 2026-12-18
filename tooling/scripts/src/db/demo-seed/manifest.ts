import type { BuiltDataset, DemoRow } from './build/dataset.ts'
/**
 * bundle 序列化与 manifest v1（与 db-planes 读取契约一致）：
 * - 每表一个 JSON 行数组文件（UTF-8、2 空格缩进、LF、结尾换行）；
 * - manifest.tables[].sha256 = **该 .json 原始字节**的 SHA-256 小写 hex；
 * - tables 顺序固定 = TABLE_SPECS（FK 拓扑序）；columns 取行键序（= PG 物理列序）；
 * - dependsOn 中 `seed:` 前缀表示基线 seed 表（目标库需已有），其余为 bundle 内父表。
 */
import { DEMO_DATASET_VERSION, DEMO_GENERATOR, DEMO_TABLES, TABLE_SPECS } from './constants.ts'
import { sha256Hex } from './prng.ts'
import { iso } from './time.ts'

export const BUNDLE_FORMAT_VERSION = 1 as const
export const MANIFEST_FILE = 'manifest.json'

export interface ManifestTable {
  name: string
  file: string
  rowCount: number
  columns: string[]
  primaryKey: string[]
  writeMode: 'upsert' | 'insert' | 'append'
  conflictKeys: string[]
  dependsOn: string[]
  sha256: string
}

export interface DemoManifest {
  formatVersion: 1
  kind: 'demo-dataset'
  datasetVersion: string
  generator: string
  seed: string
  asOf: string
  timeRange: { from: string; to: string }
  summary: { tables: number; rows: number; byTable: Record<string, number> }
  tables: ManifestTable[]
}

const DAY_MS = 24 * 60 * 60 * 1000

export function tableFileName(table: string): string {
  return `${table}.json`
}

/** 行数组 → 稳定 JSON 文本（2 空格缩进、LF、结尾换行；不排序键，沿用列序） */
export function serializeRows(rows: readonly DemoRow[]): string {
  return `${JSON.stringify(rows, null, 2)}\n`
}

export function serializeManifest(manifest: DemoManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`
}

/** 生成全部表文件文本（键 = 文件名）与 manifest */
export function composeBundle(dataset: BuiltDataset): {
  files: Record<string, string>
  manifest: DemoManifest
  manifestText: string
} {
  const files: Record<string, string> = {}
  for (const table of DEMO_TABLES) {
    const rows = dataset.tables[table]
    if (rows === undefined) throw new Error(`composeBundle: 缺表 ${table}`)
    files[tableFileName(table)] = serializeRows(rows)
  }

  const tables: ManifestTable[] = TABLE_SPECS.map((spec) => {
    const fileName = tableFileName(spec.name)
    const text = files[fileName]
    if (text === undefined) throw new Error(`composeBundle: 缺文件 ${fileName}`)
    return {
      name: spec.name,
      file: fileName,
      rowCount: dataset.tables[spec.name]?.length ?? 0,
      columns: [...(dataset.columns[spec.name] ?? [])],
      primaryKey: [...spec.primaryKey],
      writeMode: spec.writeMode,
      conflictKeys: [...spec.primaryKey],
      dependsOn: [...spec.dependsOn],
      sha256: sha256Hex(text),
    }
  })

  const manifest: DemoManifest = {
    formatVersion: BUNDLE_FORMAT_VERSION,
    kind: 'demo-dataset',
    datasetVersion: DEMO_DATASET_VERSION,
    generator: DEMO_GENERATOR,
    seed: dataset.seed,
    asOf: dataset.asOf,
    timeRange: {
      from: iso(new Date(dataset.anchor.getTime() - 90 * DAY_MS)),
      to: dataset.asOf,
    },
    summary: {
      tables: tables.length,
      rows: tables.reduce((sum, item) => sum + item.rowCount, 0),
      byTable: Object.fromEntries(tables.map((item) => [item.name, item.rowCount])),
    },
    tables,
  }
  return { files, manifest, manifestText: serializeManifest(manifest) }
}

/** 从行数据重新计算每表 sha256（校验器用） */
export function expectedTableHashes(files: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const table of DEMO_TABLES) {
    const text = files[tableFileName(table)]
    if (text !== undefined) out[table] = sha256Hex(text)
  }
  return out
}
