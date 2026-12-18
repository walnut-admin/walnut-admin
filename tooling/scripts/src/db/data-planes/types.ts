/**
 * 数据库数据平面（DB Data Planes）的公共类型。
 *
 * 设计真源：`verification-artifacts/2026-12-18-overnight/plans/db-data-planes-plan.md`（ignored 文档）。
 * 模块边界：
 * - `catalog.ts`：表级分类/权威/模式/自然键（唯一策略真源）
 * - `manifest.ts`：bundle/manifest 读取与校验
 * - `checksum.ts`：稳定校验和
 * - `schema.ts`：PG 元数据 / schema 快照 / 可加性 DDL 计划 / schema-diff
 * - `privacy.ts`：Prod→Demo 严格脱敏（引用保持假名化）
 * - `planner.ts`：纯数据写入计划（冲突 / FK 闭包 / 幂等比较）
 * - `apply.ts`：事务执行、备份/恢复、审计
 * - `boundary.ts`：migration 边界门禁（历史数据 migration 冻结）
 */
// ---------------------------------------------------------------------------
// Schema 快照（结构定义放这里，避免 types ↔ schema 循环依赖）
// ---------------------------------------------------------------------------

export interface SchemaColumn {
  name: string
  /** `format_type(atttypid, atttypmod)` 输出，如 `uuid` / `character varying(64)` / `timestamptz` */
  sqlType: string
  /** `pg_type.typname`，如 `uuid` / `varchar` / `_text` / `jsonb` */
  udtName: string
  nullable: boolean
  default: string | null
  identity: string
  generated: string
}

export interface SchemaConstraint {
  name: string
  type: 'p' | 'u' | 'f' | 'c' | 'x'
  definition: string
  columns: string[]
  refTable?: string
  refColumns?: string[]
}

export interface SchemaIndex {
  name: string
  definition: string
  unique: boolean
  backedByConstraint: boolean
}

export interface SchemaTable {
  name: string
  columns: SchemaColumn[]
  primaryKey: string[]
  constraints: SchemaConstraint[]
  indexes: SchemaIndex[]
}

export interface SchemaSnapshot {
  formatVersion: 1
  kind: 'schema-snapshot'
  database: string
  capturedAt: string
  tables: Record<string, SchemaTable>
  migrations: string[]
  fingerprint: string
}

/** 同步方向（CLI `--direction`）。`check-*` 是只读辅助方向。 */
export type Direction =
  | 'demo-to-prod'
  | 'prod-to-demo'
  | 'schema-diff'
  | 'schema-snapshot'
  | 'restore'
  | 'check-bundle'
  | 'check-migrations'

/** `check-*` / `schema-diff` / `schema-snapshot` 等只读方向。 */
export const READ_ONLY_DIRECTIONS: ReadonlySet<Direction> = new Set<Direction>([
  'schema-diff',
  'schema-snapshot',
  'check-bundle',
  'check-migrations',
])

/** 写模式（有效模式取「manifest 声明」与「catalog 允许」中更严格者）。 */
export type WriteMode = 'upsert' | 'insert' | 'append'

/** `upsert < insert < append`：数值越大越保守。 */
export const WRITE_MODE_RANK: Record<WriteMode, number> = { upsert: 0, insert: 1, append: 2 }

export function stricterMode(a: WriteMode, b: WriteMode): WriteMode {
  return WRITE_MODE_RANK[a] >= WRITE_MODE_RANK[b] ? a : b
}

export type TableClassification =
  | 'reference'
  | 'demo-template'
  | 'runtime'
  | 'shared'
  | 'env-private'
  | 'secret'
  | 'large-asset'
  | 'schema'

export interface NaturalKey {
  /** 唯一键列（顺序即展示顺序；列名用 PG snake_case） */
  columns: readonly string[]
}

export interface TableSpec {
  classification: TableClassification
  note: string
  /** Demo→Prod 允许的写入模式；缺省 = 不参与该方向 */
  demoToProd?: WriteMode
  /** Prod→Demo 允许的写入模式；缺省 = 不参与该方向 */
  prodToDemo?: WriteMode
  /** Prod→Demo 可选的增量列（仅事件表；未设置 = 全量） */
  sinceColumn?: string
  /** 目标库自然键冲突保护（与 PG 唯一索引对账；null 值不参与比较） */
  naturalKeys?: readonly NaturalKey[]
}

// ---------------------------------------------------------------------------
// Bundle / manifest（v1，与 db-demo 已对齐）
// ---------------------------------------------------------------------------

export interface BundleTableManifest {
  name: string
  file: string
  rowCount: number
  columns: string[]
  primaryKey: string[]
  writeMode: WriteMode
  conflictKeys?: string[]
  dependsOn?: string[]
  /** 默认 file：该 json 文件原始字节的 SHA-256 小写 hex */
  sha256?: string
  sha256Scope?: 'file' | 'canonical'
}

export interface BundleManifest {
  formatVersion: 1
  kind?: string
  generator?: string
  seed?: unknown
  datasetVersion?: string
  timeRange?: unknown
  tables: BundleTableManifest[]
}

/** 读入内存的源表数据。 */
export interface SourceTableData {
  table: string
  columns: string[]
  primaryKey: string[]
  rows: Record<string, unknown>[]
  /** 有效模式（已按 catalog 取严） */
  mode: WriteMode
  /** manifest 声明值（若有） */
  declaredMode?: WriteMode
  /** canonical 行摘要（按 PK 排序） */
  rowsSha256: string
  /** 来源：bundle 文件或源库 */
  file?: string
  fileSha256?: string
  bundleDir?: string
  /** 是否 catalog 外的新表（Demo→Prod 可加性路径） */
  unclassified?: boolean
}

export interface BundleInfo {
  dir: string
  manifestPath?: string
  manifestDigest: string
  datasetVersion?: string
  generator?: string
  tables: string[]
  /** 配置/文件级校验警告（不阻断） */
  warnings: string[]
}

export interface SourceData {
  origin: 'bundle' | 'database'
  tables: Map<string, SourceTableData>
  bundles: BundleInfo[]
  /** 源 schema（DB 源 / `--schema-file` / bundle 内 schema.json）；没有则为 undefined */
  schema?: SchemaSnapshot
  schemaSource?: 'database' | 'schema-file' | 'bundle-schema'
  migrations: string[]
  manifestDigest: string
  warnings: string[]
}

// ---------------------------------------------------------------------------
// Schema 计划 / diff（schema.ts 产出）
// ---------------------------------------------------------------------------

export interface AddColumnPlan {
  table: string
  column: SchemaColumn
  /** 目标表已有行数（仅当需要判断 NOT NULL 无默认列是否可加时读取）；未读取为 undefined */
  targetRowCount?: number
}

export interface AddConstraintPlan {
  table: string
  constraint: SchemaConstraint
  /** before-data：p/u/c（数据写入前加，约束写入本身）；after-data：f（数据写入后加，允许新行满足旧行引用） */
  when: 'before-data' | 'after-data'
}

export interface CreateIndexPlan {
  table: string
  index: SchemaIndex
}

export interface AdditiveSchemaPlan {
  /** 目标库缺失、需创建的表（按源 schema FK 拓扑序；FK 在数据写入后添加） */
  createTables: string[]
  addColumns: AddColumnPlan[]
  addConstraints: AddConstraintPlan[]
  createIndexes: CreateIndexPlan[]
}

export interface SchemaConflict {
  table: string
  kind: string
  detail: string
}

export interface SchemaExtra {
  table: string
  kind: string
  detail: string
}

export interface SchemaDiffResult {
  /** 源 schema 从哪来 */
  sourceKind: 'database' | 'schema-file' | 'bundle-schema'
  additive: AdditiveSchemaPlan
  /** 破坏性/不兼容变更：必须 migration 或人工处理；additive apply 前出现即拒绝 */
  conflicts: SchemaConflict[]
  /** 目标多出来的对象：additive 不会删除，仅报告（若要删除需 migration/人工） */
  extras: SchemaExtra[]
  /** 源已应用、目标未应用的 migration 名 */
  pendingMigrations: string[]
  /** 目标多出的 migration 名 */
  extraMigrationsOnTarget: string[]
  /** 是否有任何 additive 对象 */
  hasAdditive: boolean
  sourceFingerprint: string
  targetFingerprint: string
}

// ---------------------------------------------------------------------------
// 数据写入计划（planner.ts 产出）
// ---------------------------------------------------------------------------

export interface SkippedRow {
  table: string
  pk: Record<string, unknown>
  reason: 'natural-key-conflict' | 'missing-parent' | 'unclassified-new-table' | 'not-in-source'
  detail: string
}

export interface TablePlan {
  table: string
  mode: WriteMode
  /** 源表总行数（catalog 表）/ 新表行数 */
  sourceRows: number
  inserts: number
  updates: number
  unchanged: number
  skipped: number
  /** 写入行（inserts 在前，updates 在后，已按自引用深度排序）；executor 用 */
  writeRows: Record<string, unknown>[]
  writeKinds: ('insert' | 'update')[]
  /** 本次要写入的所有 PK（写后校验 / 审计用） */
  pkColumns: string[]
  columns: string[]
  rowsSha256: string
}

export interface DataPlan {
  direction: 'demo-to-prod' | 'prod-to-demo'
  order: string[]
  tables: TablePlan[]
  skipped: SkippedRow[]
  /** 每张目标表是否需要在写后重读校验 */
  summary: {
    tables: number
    sourceRows: number
    inserts: number
    updates: number
    unchanged: number
    skipped: number
    conflicts: number
    missingParents: number
  }
  planDigest: string
}

// ---------------------------------------------------------------------------
// 备份 / 恢复
// ---------------------------------------------------------------------------

export interface BackupPkRef {
  pk: Record<string, unknown>
  afterSha?: string
}

export interface BackupUpdatedRow {
  pk: Record<string, unknown>
  before: Record<string, unknown>
  afterSha?: string
}

export interface BackupTable {
  table: string
  mode: WriteMode
  pkColumns: string[]
  /**
   * 还原数据时要写回的「写入前已存在的列」（= 源 columns ∩ DDL 前目标列）。
   * 新表的该集合为空（整表由 schema 逆操作删除）；新增列不在其中（由 schema 逆操作 DROP COLUMN）。
   */
  restoreColumns: string[]
  inserted: BackupPkRef[]
  updated: BackupUpdatedRow[]
}

export interface BackupSchemaChanges {
  createdTables: string[]
  addedColumns: { table: string; column: string }[]
  addedConstraints: { table: string; name: string }[]
  createdIndexes: { name: string }[]
}

export interface BackupFile {
  kind: 'db-data-plane-backup'
  formatVersion: 1
  runId: string
  direction: 'demo-to-prod' | 'prod-to-demo'
  createdAt: string
  sourceManifestDigest: string
  target: { database: string; schemaFingerprint: string; schemaBeforeFingerprint?: string }
  schema: BackupSchemaChanges
  tables: BackupTable[]
  /** 写入前行数（按表），恢复后可选核对；新表 = 0 */
  preRowCounts: Record<string, number>
}

// ---------------------------------------------------------------------------
// 报告 / 审计
// ---------------------------------------------------------------------------

export interface TableReport {
  table: string
  classification: TableClassification | 'unclassified-new-table'
  mode: WriteMode | 'none'
  sourceRows: number
  inserts: number
  updates: number
  unchanged: number
  skipped: number
  batches: number
  rowsSha256: string
  targetPreRows?: number
  targetPostRows?: number
}

export interface RunReport {
  reportVersion: 1
  runId: string
  direction: Direction
  mode: 'dry-run' | 'apply' | 'read-only'
  ok: boolean
  startedAt: string
  finishedAt: string
  source: {
    kind: 'bundle' | 'database' | 'schema-file' | 'backup' | 'static'
    description: string
    database?: string
    bundles?: { dir: string; datasetVersion?: string; manifestDigest: string }[]
    schemaSource?: string
    manifestDigest?: string
    migrations?: string[]
  }
  target?: {
    description: string
    database: string
    schemaFingerprint: string
  }
  privacy?: {
    mode: 'keep' | 'redact'
    /** keep = Demo 本地库保留真实业务值（凭据/密钥/会话/环境私有表仍永不跨环境）；redact = 可选脱敏 */
    containsRealValues: boolean
    pseudonymKeyFingerprint?: string
    note: string
  }
  schema?: {
    planned: boolean
    applied: boolean
    sourceFingerprint?: string
    targetFingerprint?: string
    createTables: string[]
    addColumns: string[]
    addConstraints: string[]
    createIndexes: string[]
    conflicts: SchemaConflict[]
    extras: SchemaExtra[]
    pendingMigrations: string[]
    extraMigrationsOnTarget: string[]
    executedDdl: string[]
    restoredDdl?: string[]
    /** 可加性 DDL 支持面（报告里明示） */
    supportedDdl?: readonly string[]
    /** 明确拒绝自动处理的破坏性/不支持变更 */
    rejectedDdl?: readonly string[]
  }
  tables: TableReport[]
  skipped: SkippedRow[]
  summary: {
    tables: number
    sourceRows: number
    inserts: number
    updates: number
    unchanged: number
    skipped: number
    conflicts: number
    missingParents: number
    batches: number
    schemaObjects: number
  }
  planDigest?: string
  backupPath?: string
  restore?: RestoreSummary
  warnings: string[]
  error?: string
}

export interface RestoreTableReport {
  table: string
  deletes: number
  restores: number
  reinserts: number
  skipped: number
}

export interface RestoreSummary {
  backupPath: string
  backupRunId: string
  backupDirection: string
  dryRun: boolean
  forced: boolean
  tables: RestoreTableReport[]
  schemaRestored: boolean
  schemaActions: string[]
  skipped: number
  conflicts: SkippedRow[]
}

/** 目标库对数据计划提供的只读快照。 */
export interface TargetState {
  /** table → pkKey → target row（只含源涉及的 PK；新增列/表天然缺失） */
  existingByPk: Map<string, Map<string, Record<string, unknown>>>
  /** table → naturalKeyId → 目标 owner 的 pkKey */
  naturalOwners: Map<string, Map<string, string>>
  /** refTable → refColumn → 目标库已存在的被引用值（字符串形态） */
  targetRefKeys: Map<string, Map<string, Set<string>>>
  /** table → 目标库实际存在的列名（DDL 后 / dry-run 时未加列） */
  existingColumns: Map<string, Set<string>>
  /** table → 目标库当前行数（可选，仅备份/报告） */
  rowCounts: Map<string, number>
}

export interface DataPlaneOptions {
  direction: Direction
  sourceDirs: string[]
  sourceEnv?: string
  sourceEnvFile?: string
  sourceDsn?: string
  targetEnv?: string
  targetEnvFile?: string
  targetDsn?: string
  schemaFile?: string
  /** schema-snapshot 输出路径（默认 apps/server/db/demo/schema.json） */
  schemaOut?: string
  /** check-migrations 的 migrations 目录（默认 apps/server/apps/api/migrations） */
  migrationsDir?: string
  apply: boolean
  only?: string[]
  since?: string
  privacy: 'keep' | 'redact'
  allowRawPii: boolean
  allowSchemaDrift: boolean
  allowNewTables: boolean
  strict: boolean
  batchSize: number
  outDir?: string
  backup?: string
  force: boolean
  allowDifferentTarget: boolean
  pseudonymKey?: string
  verbose: boolean
}
