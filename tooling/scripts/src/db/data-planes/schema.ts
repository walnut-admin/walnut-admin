import type { Client } from 'pg'
import type {
  AddColumnPlan,
  AddConstraintPlan,
  AdditiveSchemaPlan,
  CreateIndexPlan,
  SchemaColumn,
  SchemaConflict,
  SchemaConstraint,
  SchemaDiffResult,
  SchemaExtra,
  SchemaIndex,
  SchemaSnapshot,
  SchemaTable,
} from './types.ts'
import { Buffer } from 'node:buffer'
/**
 * PG schema 元数据 / 快照 / 可加性 schema 计划 / schema-diff / DDL 生成。
 *
 * 原则：
 * - 数据平面**不修改既有列/删除对象**；只做「可加性」：缺表建表、缺列加列、缺约束/索引补上。
 * - 任何类型/可空/默认值/PK/同名约束或索引定义不一致 → 进入 `conflicts`（破坏性/不兼容），
 *   由调用方拒绝自动 apply，要求 TypeORM migration 或人工处理。
 * - 目标库多出来的表/列/索引 → `extras`（仅报告；additive 不删除；若要删除需 migration/人工）。
 * - schema 快照可序列化为 JSON（`schema-snapshot` 方向），供 bundle 新表的建表使用。
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { PreconditionError, ViolationError } from '../../lib/errors.ts'
import { canonicalJson, sha256Hex } from './checksum.ts'

// ---------------------------------------------------------------------------
// 读 PG 元数据 → schema 快照
// ---------------------------------------------------------------------------

export async function readMigrationLedger(client: Client): Promise<string[]> {
  try {
    const result = await client.query<{ name: string }>('SELECT name FROM migrations ORDER BY id')
    return result.rows.map((row) => row.name)
  } catch (error) {
    if ((error as { code?: string }).code === '42P01') return []
    throw error
  }
}

/** 读 public schema 的完整结构快照（表/列/约束/索引 + migrations 账本）。只读。 */
export async function readSchemaSnapshot(client: Client): Promise<SchemaSnapshot> {
  const dbResult = await client.query<{ database: string }>('SELECT current_database() AS database')
  const database = dbResult.rows[0]?.database ?? ''

  const tablesResult = await client.query<{ table_name: string }>(
    `SELECT c.relname AS table_name
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relispartition
      ORDER BY c.relname`,
  )
  const tableNames = tablesResult.rows.map((row) => row.table_name)

  const columnsResult = await client.query<{
    table_name: string
    column_name: string
    sql_type: string
    udt_name: string
    nullable: boolean
    default_expr: string | null
    identity: string
    generated: string
  }>(
    `SELECT c.relname AS table_name, a.attname::text AS column_name,
            format_type(a.atttypid, a.atttypmod) AS sql_type,
            t.typname::text AS udt_name,
            NOT a.attnotnull AS nullable,
            pg_get_expr(d.adbin, d.adrelid) AS default_expr,
            a.attidentity::text AS identity,
            a.attgenerated::text AS generated
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_type t ON t.oid = a.atttypid
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY c.relname, a.attnum`,
  )

  const constraintsResult = await client.query<{
    table_name: string
    constraint_name: string
    constraint_type: string
    definition: string
    columns: string[] | null
    ref_table: string | null
    ref_columns: string[] | null
    backing_index: string | null
  }>(
    `SELECT c.relname AS table_name, con.conname::text AS constraint_name,
            con.contype::text AS constraint_type,
            pg_get_constraintdef(con.oid, true) AS definition,
            ARRAY(SELECT a.attname::text
                    FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
                   ORDER BY k.ord) AS columns,
            r.relname::text AS ref_table,
            ARRAY(SELECT a.attname::text
                    FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
                    JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
                   ORDER BY k.ord) AS ref_columns,
            idx.relname::text AS backing_index
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_class r ON r.oid = con.confrelid
       LEFT JOIN pg_class idx ON idx.oid = con.conindid
      WHERE n.nspname = 'public' AND con.contype IN ('p', 'u', 'f', 'c', 'x')
      ORDER BY c.relname, con.conname`,
  )

  const indexesResult = await client.query<{
    tablename: string
    indexname: string
    indexdef: string
  }>(
    `SELECT tablename, indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' ORDER BY tablename, indexname`,
  )

  const backing = new Set<string>()
  for (const row of constraintsResult.rows) {
    if (row.backing_index !== null) backing.add(`${row.table_name}\u0000${row.backing_index}`)
  }

  const tables: Record<string, SchemaTable> = {}
  for (const name of tableNames) {
    const columns: SchemaColumn[] = columnsResult.rows
      .filter((row) => row.table_name === name)
      .map((row) => ({
        name: row.column_name,
        sqlType: row.sql_type,
        udtName: row.udt_name,
        nullable: row.nullable,
        default: row.default_expr,
        identity: row.identity ?? '',
        generated: row.generated ?? '',
      }))
    const constraints: SchemaConstraint[] = constraintsResult.rows
      .filter((row) => row.table_name === name)
      .map((row) => ({
        name: row.constraint_name,
        type: row.constraint_type as SchemaConstraint['type'],
        definition: row.definition,
        columns: row.columns ?? [],
        ...(row.ref_table !== null && row.ref_table !== undefined
          ? { refTable: row.ref_table, refColumns: row.ref_columns ?? [] }
          : {}),
      }))
    const pk = constraints.find((item) => item.type === 'p')
    const indexes: SchemaIndex[] = indexesResult.rows
      .filter((row) => row.tablename === name)
      .map((row) => ({
        name: row.indexname,
        definition: row.indexdef,
        unique: /^CREATE UNIQUE INDEX /i.test(row.indexdef),
        backedByConstraint: backing.has(`${name}\u0000${row.indexname}`),
      }))
    tables[name] = {
      name,
      columns,
      primaryKey: pk?.columns ?? [],
      constraints,
      indexes,
    }
  }

  const migrations = await readMigrationLedger(client)
  const snapshot: SchemaSnapshot = {
    formatVersion: 1,
    kind: 'schema-snapshot',
    database,
    capturedAt: new Date().toISOString(),
    tables: sortRecord(tables),
    migrations,
    fingerprint: '',
  }
  snapshot.fingerprint = schemaFingerprint(snapshot.tables)
  return snapshot
}

function sortRecord<T>(record: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {}
  for (const key of Object.keys(record).sort()) out[key] = record[key]!
  return out
}

/** schema 指纹：只含结构（表/列/约束/索引），不含 migrations 账本与时间。 */
export function schemaFingerprint(tables: Record<string, SchemaTable>): string {
  const normalized = Object.keys(tables)
    .sort()
    .map((name) => {
      const table = tables[name]!
      return {
        name,
        columns: table.columns.map((column) => ({
          name: column.name,
          sqlType: column.sqlType,
          nullable: column.nullable,
          default: column.default,
          identity: column.identity,
          generated: column.generated,
        })),
        constraints: [...table.constraints]
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
          .map((constraint) => ({
            name: constraint.name,
            type: constraint.type,
            definition: constraint.definition,
            columns: constraint.columns,
            refTable: constraint.refTable ?? null,
            refColumns: constraint.refColumns ?? null,
          })),
        indexes: [...table.indexes]
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
          .map((index) => ({
            name: index.name,
            definition: index.definition,
            unique: index.unique,
            backedByConstraint: index.backedByConstraint,
          })),
      }
    })
  return sha256Hex(canonicalJson(normalized))
}

/** 从 JSON 文件读 schema 快照（`schema-snapshot` 产物 / bundle 内 `schema.json`）。 */
export function loadSchemaSnapshotFile(path: string): SchemaSnapshot {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new PreconditionError(
      `schema 快照文件无法解析（${path}）：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  return validateSchemaSnapshot(parsed, path)
}

export function validateSchemaSnapshot(value: unknown, where: string): SchemaSnapshot {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new PreconditionError(`${where} 不是 schema 快照对象`)
  const snapshot = value as Partial<SchemaSnapshot>
  if (snapshot.formatVersion !== 1 || snapshot.kind !== 'schema-snapshot')
    throw new PreconditionError(`${where} 不是 formatVersion=1 / kind='schema-snapshot' 的快照`)
  if (snapshot.tables === null || typeof snapshot.tables !== 'object')
    throw new PreconditionError(`${where} 缺 tables`)
  const tables = snapshot.tables as Record<string, SchemaTable>
  for (const [name, table] of Object.entries(tables)) {
    if (
      table === null ||
      typeof table !== 'object' ||
      !Array.isArray(table.columns) ||
      !Array.isArray(table.constraints) ||
      !Array.isArray(table.indexes)
    )
      throw new PreconditionError(`${where} 的 tables.${name} 形态不合法`)
  }
  const fingerprint = schemaFingerprint(tables)
  if (
    snapshot.fingerprint !== undefined &&
    snapshot.fingerprint !== '' &&
    snapshot.fingerprint !== fingerprint
  )
    throw new ViolationError(
      `${where} 的 schema fingerprint 与内容不一致（文件 ${String(snapshot.fingerprint).slice(0, 12)}…，重算 ${fingerprint.slice(0, 12)}…）—— 快照被改动过`,
    )
  return {
    formatVersion: 1,
    kind: 'schema-snapshot',
    database: snapshot.database ?? '',
    capturedAt: snapshot.capturedAt ?? '',
    tables: sortRecord(tables),
    migrations: snapshot.migrations ?? [],
    fingerprint,
  }
}

/** 序列化为可保存的 JSON（表/列/约束/索引键排序，尾部换行）。 */
export function serializeSchemaSnapshot(snapshot: SchemaSnapshot): string {
  return `${JSON.stringify({ ...snapshot, tables: sortRecord(snapshot.tables), fingerprint: schemaFingerprint(snapshot.tables) }, null, 2)}\n`
}

// ---------------------------------------------------------------------------
// 运行时 meta（planner / 校验用）
// ---------------------------------------------------------------------------

export interface FkRef {
  column: string
  refTable: string
  refColumn: string
  constraintName: string
  deleteRule: string
}

export interface TableRuntimeMeta {
  table: string
  columns: SchemaColumn[]
  columnNames: string[]
  columnsByName: Map<string, SchemaColumn>
  primaryKey: string[]
  foreignKeys: FkRef[]
  selfRef: string | null
  jsonbColumns: Set<string>
  /** NOT NULL 且无默认/非 identity/generated 的列：源行必须提供 */
  requiredColumns: string[]
}

export function fkRefsOf(table: SchemaTable): FkRef[] {
  const refs: FkRef[] = []
  for (const constraint of table.constraints) {
    if (constraint.type !== 'f') continue
    if (constraint.columns.length !== 1 || (constraint.refColumns?.length ?? 0) !== 1)
      throw new PreconditionError(
        `表 ${table.name} 的 FK ${constraint.name} 是复合外键 / 非常规形态，数据平面暂不支持：${constraint.definition}`,
      )
    const deleteRule =
      /ON DELETE (CASCADE|SET NULL|SET DEFAULT|RESTRICT|NO ACTION)/i
        .exec(constraint.definition)?.[1]
        ?.toUpperCase() ?? 'NO ACTION'
    refs.push({
      column: constraint.columns[0]!,
      refTable: constraint.refTable ?? '',
      refColumn: constraint.refColumns![0]!,
      constraintName: constraint.name,
      deleteRule,
    })
  }
  return refs
}

export function tableRuntimeMeta(table: SchemaTable): TableRuntimeMeta {
  const columnsByName = new Map(table.columns.map((column) => [column.name, column] as const))
  const foreignKeys = fkRefsOf(table)
  const selfRefs = foreignKeys.filter((fk) => fk.refTable === table.name && fk.refColumn === 'id')
  return {
    table: table.name,
    columns: table.columns,
    columnNames: table.columns.map((column) => column.name),
    columnsByName,
    primaryKey: table.primaryKey,
    foreignKeys,
    selfRef: selfRefs.length === 1 ? selfRefs[0]!.column : null,
    jsonbColumns: new Set(
      table.columns
        .filter((column) => column.udtName === 'jsonb' || column.udtName === 'json')
        .map((column) => column.name),
    ),
    requiredColumns: table.columns
      .filter(
        (column) =>
          !column.nullable &&
          column.default === null &&
          column.identity === '' &&
          column.generated === '',
      )
      .map((column) => column.name),
  }
}

// ---------------------------------------------------------------------------
// 值比较 / 写参（类型感知；保证幂等比较与 PG 往返一致）
// ---------------------------------------------------------------------------

function normalizeTimestamp(value: unknown): string {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'invalid' : value.toISOString()
  const text = String(value).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return `d:${text}`
  const parsed = new Date(text)
  return Number.isNaN(parsed.getTime()) ? `s:${text}` : parsed.toISOString()
}

function comparableScalar(value: unknown, udtName: string): string {
  if (value === null || value === undefined) return '\u0000null'
  if (value instanceof Date) return `t:${normalizeTimestamp(value)}`
  if (Buffer.isBuffer(value)) return `buf:${value.toString('base64')}`
  if (udtName === 'jsonb' || udtName === 'json') return `j:${canonicalJson(value)}`
  if (
    udtName === 'timestamptz' ||
    udtName === 'timestamp' ||
    udtName === 'date' ||
    udtName === 'time'
  )
    return `t:${normalizeTimestamp(value)}`
  if (udtName === 'bool') {
    const bool =
      typeof value === 'boolean' ? value : ['t', 'true', '1'].includes(String(value).toLowerCase())
    return `b:${bool}`
  }
  if (['int2', 'int4', 'int8', 'float4', 'float8', 'numeric'].includes(udtName)) {
    const num = typeof value === 'bigint' ? Number(value) : Number(value)
    return Number.isFinite(num) ? `n:${String(num)}` : `s:${String(value)}`
  }
  if (typeof value === 'object') return `j:${canonicalJson(value)}`
  return `s:${String(value)}`
}

/** 把值归一成可比较的稳定字符串（类型感知；数组逐元素）。 */
export function comparableValue(value: unknown, column: SchemaColumn | undefined): string {
  if (Array.isArray(value) || (column?.udtName.startsWith('_') ?? false)) {
    const elementUdt = column?.udtName.startsWith('_') ? column.udtName.slice(1) : ''
    const items = Array.isArray(value) ? value : []
    return `a:[${items.map((item) => comparableScalar(item, elementUdt)).join(',')}]`
  }
  return comparableScalar(value, column?.udtName ?? '')
}

export function valuesEqual(
  sourceValue: unknown,
  targetValue: unknown,
  column: SchemaColumn | undefined,
): boolean {
  return comparableValue(sourceValue, column) === comparableValue(targetValue, column)
}

/** 写参前处理：jsonb/json 的对象/数组 → JSON 文本（node-pg 会把 JS 数组当 PG 数组字面量）。 */
export function prepareWriteValue(value: unknown, column: SchemaColumn | undefined): unknown {
  if (value === undefined) return null
  if (column !== undefined && (column.udtName === 'jsonb' || column.udtName === 'json')) {
    if (value !== null && typeof value === 'object') return JSON.stringify(value)
  }
  return value
}

// ---------------------------------------------------------------------------
// 可加性 schema 计划（纯函数）
// ---------------------------------------------------------------------------

export interface PlanSchemaOptions {
  /** 只比较这些源表（demo→prod 的选表）；缺省 = 源全部表 */
  scope?: readonly string[]
  /** 是否把目标多出来的表/列/约束/索引记入 extras（schema-diff 全量比较时 true；限定范围同步时可 false） */
  includeTargetExtras?: boolean
}

function normWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** `(` 与最后一个 `)` 是否配对（忽略单引号字面量内的括号）。 */
function hasWrappingParens(value: string): boolean {
  if (!value.startsWith('(') || !value.endsWith(')')) return false
  let depth = 0
  let inQuote = false
  for (let index = 0; index < value.length; index++) {
    const ch = value[index]!
    if (ch === "'") {
      if (inQuote && value[index + 1] === "'") {
        index++
        continue
      }
      inQuote = !inQuote
      continue
    }
    if (inQuote) continue
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0 && index < value.length - 1) return false
    }
  }
  return depth === 0
}

/** 按顶层逗号拆 `ARRAY[...]` 的元素；字符串字面量里的逗号不拆。 */
function splitArrayElements(inner: string): string[] {
  const parts: string[] = []
  let current = ''
  let inQuote = false
  for (let index = 0; index < inner.length; index++) {
    const ch = inner[index]!
    if (ch === "'") {
      if (inQuote && inner[index + 1] === "'") {
        current += "''"
        index++
        continue
      }
      inQuote = !inQuote
      current += ch
      continue
    }
    if (ch === ',' && !inQuote) {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  parts.push(current)
  return parts
}

/** 数组元素归一成裸字符串字面量（去掉外层括号与 varchar/text 冗余 cast）；不是纯字面量则返回 null。 */
function normalizeArrayLiteralElement(raw: string): string | null {
  let value = raw.trim()
  for (let round = 0; round < 6; round++) {
    const before = value
    value = value.replace(/\s*::\s*(?:character varying|text)(?:\(\d+\))?(?:\[\])?$/i, '').trim()
    while (hasWrappingParens(value)) value = value.slice(1, -1).trim()
    if (value === before) break
  }
  return /^'(?:[^']|'')*'$/.test(value) ? value : null
}

/**
 * 归一 `= ANY (ARRAY[...])` 的等价 deparse（`'x'::varchar::text` / `ARRAY[...]::text[]` 等写法 → `ARRAY['a', 'b']`）；
 * 仅处理纯字符串字面量数组；含列/函数/非字面量时原样返回（不猜语义）。
 */
function canonicalizeAnyArrayExpressions(text: string): string {
  return text.replace(
    /ANY\s*\(\s*(?:\(\s*ARRAY\[([^\]]*)\]\s*\)::text\[\]|ARRAY\[([^\]]*)\](?:::text\[\])?)\s*\)/gi,
    (match, innerWithParen: string | undefined, innerPlain: string | undefined) => {
      const inner = innerWithParen ?? innerPlain ?? ''
      const elements = splitArrayElements(inner).map((part) => normalizeArrayLiteralElement(part))
      if (elements.includes(null)) return match
      return `ANY (ARRAY[${(elements as string[]).join(', ')}])`
    },
  )
}

/**
 * DDL 用：只做 trim，**保留原始 cast 形态**（`pg_get_constraintdef` 的输出本身是可执行 SQL）。
 * 不能拿比较用的归一文本去建表：例如把 `env::text = ANY (ARRAY['a'::character varying::text])`
 * 归一成 `env = ANY (ARRAY['a'])` 后，在 varchar 列上会变成 `varchar = text[]`（无此操作符）。
 */
function rawConstraintDefinition(definition: string): string {
  return definition.trim()
}

/**
 * 比较用（非 DDL）：归一 whitespace / `public.` / CHECK 的等价 cast deparse。
 * 同一 CHECK 经不同建库路径会得到 `'x'::character varying::text` 与 `ARRAY[...]::text[]` 两种等价文本；
 * 只抹平这类 cast 差异（外加数组字面量列表归一），值列表/LHS/类型真不同仍不相等。DDL 用 rawConstraintDefinition。
 * 实测样例与 17 项假冲突的修复记录见 gitignored 的 DB 收口报告。
 */
export function normalizeConstraintForCompare(definition: string): string {
  return canonicalizeAnyArrayExpressions(normWhitespace(definition))
    .replace(/REFERENCES\s+public\./gi, 'REFERENCES ')
    .replace(/::character varying::text/gi, '::text')
    .replace(/('(?:[^']|'')*')::(?:character varying|text)(?:\(\d+\))?/gi, '$1')
    .replace(/\]::text\[\]/gi, ']')
}

const normConstraintDefinition = normalizeConstraintForCompare

/**
 * 只消除 PostgreSQL 语义等价的小写简单标识符双引号；单引号字面量整体跳过，
 * 大写/特殊字符/转义引号标识符保持原样。
 */
function stripEquivalentIndexIdentifierQuotes(text: string): string {
  return text.replace(
    /'(?:[^']|'')*'|"([a-z_][a-z0-9_$]*)"/g,
    (match, simpleIdentifier: string | undefined) => simpleIdentifier ?? match,
  )
}

/**
 * 索引比较用归一：与 CHECK 同理，`pg_indexes.indexdef` 的 WHERE 表达式也会出现等价 cast deparse
 * （如 `uq_identity_login_hash`）；只用于比较，建索引仍用原始 `indexdef`。
 */
export function normalizeIndexDefinitionForCompare(definition: string): string {
  return stripEquivalentIndexIdentifierQuotes(
    canonicalizeAnyArrayExpressions(normWhitespace(definition))
      .replace(/\s+ON\s+public\./gi, ' ON ')
      .replace(/INDEX\s+"?([A-Z_][\w$]*)"?\s+ON/i, 'INDEX ON')
      .replace(/('(?:[^']|'')*')::(?:character varying|text)(?:\(\d+\))?/gi, '$1')
      .replace(/\]::text\[\]/gi, ']'),
  ).trim()
}

const normIndexDefinition = normalizeIndexDefinitionForCompare

function constraintSignature(constraint: SchemaConstraint): string {
  return `${constraint.type}:${normConstraintDefinition(constraint.definition)}`
}

function columnsDiffer(source: SchemaColumn, target: SchemaColumn): string[] {
  const reasons: string[] = []
  if (source.sqlType !== target.sqlType) reasons.push(`类型 ${source.sqlType} ≠ ${target.sqlType}`)
  if (source.nullable !== target.nullable)
    reasons.push(source.nullable ? '源可空 / 目标 NOT NULL' : '源 NOT NULL / 目标可空')
  const sourceDefault = source.default === null ? null : normWhitespace(source.default)
  const targetDefault = target.default === null ? null : normWhitespace(target.default)
  if (sourceDefault !== targetDefault)
    reasons.push(`默认值 ${sourceDefault ?? 'NULL'} ≠ ${targetDefault ?? 'NULL'}`)
  if (source.identity !== target.identity)
    reasons.push(`identity ${source.identity || '无'} ≠ ${target.identity || '无'}`)
  if (source.generated !== target.generated)
    reasons.push(`generated ${source.generated || '无'} ≠ ${target.generated || '无'}`)
  return reasons
}

/**
 * 计算「从 target 到 source」的可加性 schema 计划 + 冲突/多余对象。
 * 纯函数；不访问 DB。调用方（apply）负责执行 DDL 与 NOT NULL 无默认列的空表检查。
 */
export function planAdditiveSchema(
  source: SchemaSnapshot,
  target: SchemaSnapshot,
  options: PlanSchemaOptions = {},
): SchemaDiffResult {
  const scope = options.scope === undefined ? undefined : new Set(options.scope)
  const includeTargetExtras = options.includeTargetExtras ?? scope === undefined
  const sourceTables = Object.keys(source.tables)
    .filter((name) => scope === undefined || scope.has(name))
    .sort()
  const createTables: string[] = []
  const addColumns: AddColumnPlan[] = []
  const addConstraints: AddConstraintPlan[] = []
  const createIndexes: CreateIndexPlan[] = []
  const conflicts: SchemaConflict[] = []
  const extras: SchemaExtra[] = []

  for (const tableName of sourceTables) {
    const sourceTable = source.tables[tableName]!
    const targetTable = target.tables[tableName]
    if (targetTable === undefined) {
      createTables.push(tableName)
      for (const constraint of sourceTable.constraints) {
        if (constraint.type === 'x')
          conflicts.push({
            table: tableName,
            kind: 'unsupported-exclusion-constraint',
            detail: `新表含排他约束 ${constraint.name}，无法自动建表：${constraint.definition}`,
          })
        // `CREATE TABLE` 只内联 PK / UNIQUE / CHECK；FK 必须等数据写完后补，
        // 否则「新表第一次 apply」会留下没有外键的表，要等第二次运行才补上（非幂等）。
        if (constraint.type === 'f')
          addConstraints.push({ table: tableName, constraint, when: 'after-data' })
      }
      // 约束支撑的索引随 PK/UNIQUE 约束创建；独立索引（含 CREATE UNIQUE INDEX 形式的
      // 唯一键）必须显式建，否则同样要等第二次 apply 才出现，期间缺唯一性保护。
      for (const index of sourceTable.indexes) {
        if (index.backedByConstraint) continue
        createIndexes.push({ table: tableName, index })
      }
      continue
    }

    // PK
    const sourcePk = sourceTable.primaryKey
    const targetPk = targetTable.primaryKey
    const samePk =
      sourcePk.length === targetPk.length && sourcePk.every((col, index) => col === targetPk[index])
    if (!samePk) {
      if (sourcePk.length === 0 && targetPk.length > 0) {
        conflicts.push({
          table: tableName,
          kind: 'primary-key-mismatch',
          detail: `目标有主键 (${targetPk.join(',')})，源没有主键`,
        })
      } else if (sourcePk.length > 0 && targetPk.length === 0) {
        const pkConstraint = sourceTable.constraints.find((item) => item.type === 'p')
        if (pkConstraint !== undefined)
          addConstraints.push({ table: tableName, constraint: pkConstraint, when: 'before-data' })
        else
          addConstraints.push({
            table: tableName,
            constraint: {
              name: `${tableName}_pkey`,
              type: 'p',
              definition: `PRIMARY KEY (${sourcePk.map(quoteIdent).join(', ')})`,
              columns: [...sourcePk],
            },
            when: 'before-data',
          })
      } else {
        conflicts.push({
          table: tableName,
          kind: 'primary-key-mismatch',
          detail: `主键不一致：源 (${sourcePk.join(',')}) vs 目标 (${targetPk.join(',')})`,
        })
      }
    }

    // Columns
    const targetColumns = new Map(
      targetTable.columns.map((column) => [column.name, column] as const),
    )
    const sourceColumnNames = new Set<string>()
    for (const sourceColumn of sourceTable.columns) {
      sourceColumnNames.add(sourceColumn.name)
      const targetColumn = targetColumns.get(sourceColumn.name)
      if (targetColumn === undefined) {
        addColumns.push({ table: tableName, column: sourceColumn })
        continue
      }
      const diffs = columnsDiffer(sourceColumn, targetColumn)
      if (diffs.length > 0)
        conflicts.push({
          table: tableName,
          kind: 'column-mismatch',
          detail: `列 ${sourceColumn.name}：${diffs.join('；')}（需 migration / 人工处理，additive 不改既有列）`,
        })
    }
    if (includeTargetExtras) {
      for (const targetColumn of targetTable.columns) {
        if (!sourceColumnNames.has(targetColumn.name))
          extras.push({
            table: tableName,
            kind: 'extra-column',
            detail: `目标多出列 ${targetColumn.name}（additive 不删除；源同步不会写它）`,
          })
      }
    }

    // Constraints（p 已在上面按 PK 处理；f 放数据写入后；u/c 写数据前）
    const targetConstraints = new Map(
      targetTable.constraints.map((constraint) => [constraint.name, constraint] as const),
    )
    const sourceConstraintNames = new Set<string>()
    for (const sourceConstraint of sourceTable.constraints) {
      sourceConstraintNames.add(sourceConstraint.name)
      if (sourceConstraint.type === 'p') continue
      const targetConstraint = targetConstraints.get(sourceConstraint.name)
      if (targetConstraint === undefined) {
        if (sourceConstraint.type === 'x') {
          conflicts.push({
            table: tableName,
            kind: 'unsupported-exclusion-constraint',
            detail: `源有排他约束 ${sourceConstraint.name}，无法自动添加：${sourceConstraint.definition}`,
          })
          continue
        }
        addConstraints.push({
          table: tableName,
          constraint: sourceConstraint,
          when: sourceConstraint.type === 'f' ? 'after-data' : 'before-data',
        })
        continue
      }
      if (constraintSignature(sourceConstraint) !== constraintSignature(targetConstraint)) {
        conflicts.push({
          table: tableName,
          kind: 'constraint-mismatch',
          detail: `约束 ${sourceConstraint.name} 定义不一致：源「${normConstraintDefinition(sourceConstraint.definition)}」vs 目标「${normConstraintDefinition(targetConstraint.definition)}」`,
        })
      }
    }
    if (includeTargetExtras) {
      for (const targetConstraint of targetTable.constraints) {
        if (!sourceConstraintNames.has(targetConstraint.name))
          extras.push({
            table: tableName,
            kind: 'extra-constraint',
            detail: `目标多出约束 ${targetConstraint.name}（additive 不删除）`,
          })
      }
    }

    // Standalone indexes（约束支撑的索引由约束管理；跳过）
    const targetIndexes = targetTable.indexes.filter((index) => !index.backedByConstraint)
    const targetBySignature = new Map(
      targetIndexes.map((index) => [normIndexDefinition(index.definition), index] as const),
    )
    const targetByName = new Map(targetIndexes.map((index) => [index.name, index] as const))
    const sourceIndexNames = new Set<string>()
    for (const sourceIndex of sourceTable.indexes) {
      if (sourceIndex.backedByConstraint) continue
      sourceIndexNames.add(sourceIndex.name)
      const targetIndex = targetByName.get(sourceIndex.name)
      if (targetIndex === undefined) {
        if (targetBySignature.has(normIndexDefinition(sourceIndex.definition))) continue
        createIndexes.push({ table: tableName, index: sourceIndex })
        continue
      }
      if (
        normIndexDefinition(sourceIndex.definition) !== normIndexDefinition(targetIndex.definition)
      ) {
        conflicts.push({
          table: tableName,
          kind: 'index-mismatch',
          detail: `索引 ${sourceIndex.name} 定义不一致：源「${normIndexDefinition(sourceIndex.definition)}」vs 目标「${normIndexDefinition(targetIndex.definition)}」`,
        })
      }
    }
    if (includeTargetExtras) {
      for (const targetIndex of targetIndexes) {
        if (!sourceIndexNames.has(targetIndex.name))
          extras.push({
            table: tableName,
            kind: 'extra-index',
            detail: `目标多出索引 ${targetIndex.name}（additive 不删除）`,
          })
      }
    }
  }

  if (includeTargetExtras) {
    for (const targetName of Object.keys(target.tables).sort()) {
      if (!Object.hasOwn(source.tables, targetName))
        extras.push({
          table: targetName,
          kind: 'extra-table',
          detail: `目标多出表 ${targetName}（additive 不删除；若源已移除需 migration / 人工）`,
        })
    }
  }

  const targetMigrationSet = new Set(target.migrations)
  const sourceMigrationSet = new Set(source.migrations)
  const pendingMigrations = source.migrations.filter((name) => !targetMigrationSet.has(name))
  const extraMigrationsOnTarget = target.migrations.filter((name) => !sourceMigrationSet.has(name))

  return {
    sourceKind: 'database',
    additive: {
      createTables: orderTablesByFk(createTables, source.tables),
      addColumns,
      addConstraints,
      createIndexes,
    },
    conflicts,
    extras,
    pendingMigrations,
    extraMigrationsOnTarget,
    hasAdditive:
      createTables.length > 0 ||
      addColumns.length > 0 ||
      addConstraints.length > 0 ||
      createIndexes.length > 0,
    sourceFingerprint: source.fingerprint,
    targetFingerprint: target.fingerprint,
  }
}

/** 源 FK 拓扑序（被引用表在前）；仅考虑给定表集合内的边，自引用不算环。 */
export function orderTablesByFk(
  tables: readonly string[],
  sourceTables: Record<string, SchemaTable>,
): string[] {
  const picked = new Set(tables)
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const ordered: string[] = []
  const visit = (table: string): void => {
    if (visited.has(table)) return
    if (visiting.has(table))
      throw new ViolationError(`schema 的 FK 依赖成环：${[...visiting, table].join(' -> ')}`)
    visiting.add(table)
    const tableDef = sourceTables[table]
    if (tableDef !== undefined) {
      for (const constraint of tableDef.constraints) {
        if (constraint.type !== 'f') continue
        const ref = constraint.refTable
        if (ref !== undefined && ref !== table && picked.has(ref)) visit(ref)
      }
    }
    visiting.delete(table)
    visited.add(table)
    ordered.push(table)
  }
  for (const table of [...tables].sort()) visit(table)
  return ordered
}

// ---------------------------------------------------------------------------
// DDL 生成（可加性；只 CREATE / ALTER ADD；不含 DROP）
// ---------------------------------------------------------------------------

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

function assertDdlSupportedColumn(column: SchemaColumn): void {
  if (column.identity !== '' || column.generated !== '')
    throw new PreconditionError(
      `列 ${column.name} 是 identity/generated 列（identity=${column.identity || '-'} generated=${column.generated || '-'}），数据平面不支持自动建列；请用 migration。`,
    )
}

export function columnDefinitionSql(column: SchemaColumn): string {
  assertDdlSupportedColumn(column)
  let sql = `${quoteIdent(column.name)} ${column.sqlType}`
  if (column.default !== null) sql += ` DEFAULT ${column.default}`
  if (!column.nullable) sql += ' NOT NULL'
  return sql
}

/** `CREATE TABLE`（列 + PK/UNIQUE/CHECK；FK 与 standalone 索引由调用方在数据写入后补）。 */
export function buildCreateTableSql(table: SchemaTable): string {
  const parts: string[] = table.columns.map((column) => `  ${columnDefinitionSql(column)}`)
  for (const constraint of table.constraints) {
    if (constraint.type === 'p' || constraint.type === 'u' || constraint.type === 'c') {
      parts.push(
        `  CONSTRAINT ${quoteIdent(constraint.name)} ${rawConstraintDefinition(constraint.definition)}`,
      )
    } else if (constraint.type === 'x') {
      throw new PreconditionError(`表 ${table.name} 含排他约束 ${constraint.name}，无法自动建表`)
    }
  }
  return `CREATE TABLE ${quoteIdent(table.name)} (\n${parts.join(',\n')}\n)`
}

export function buildAddColumnSql(table: string, column: SchemaColumn): string {
  return `ALTER TABLE ${quoteIdent(table)} ADD COLUMN ${columnDefinitionSql(column)}`
}

export function buildAddConstraintSql(table: string, constraint: SchemaConstraint): string {
  const normalized = rawConstraintDefinition(constraint.definition).replace(
    /REFERENCES\s+(?!public\.)([A-Z_][\w$]*)\s*\(/gi,
    'REFERENCES public.$1(',
  )
  return `ALTER TABLE ${quoteIdent(table)} ADD CONSTRAINT ${quoteIdent(constraint.name)} ${normalized}`
}

export function buildCreateIndexSql(index: SchemaIndex): string {
  // pg_indexes 的 indexdef 自带 CREATE [UNIQUE] INDEX ... ON public.<table> ...；直接执行。
  return normWhitespace(index.definition)
}

export function buildDropIndexSql(name: string): string {
  return `DROP INDEX IF EXISTS public.${quoteIdent(name)}`
}

export function buildDropConstraintSql(table: string, name: string): string {
  return `ALTER TABLE ${quoteIdent(table)} DROP CONSTRAINT IF EXISTS ${quoteIdent(name)}`
}

export function buildDropColumnSql(table: string, column: string): string {
  return `ALTER TABLE ${quoteIdent(table)} DROP COLUMN IF EXISTS ${quoteIdent(column)}`
}

export function buildDropTableSql(table: string): string {
  return `DROP TABLE IF EXISTS ${quoteIdent(table)}`
}

/**
 * 把可加性计划叠加到目标 schema 得到「有效 schema」（不执行 DDL；dry-run/planner/apply 前规划用）：
 * 新表用源完整定义；既有表追加缺列/约束；范围外的目标表原样保留。
 */
export function applyAdditiveToSnapshot(
  target: SchemaSnapshot,
  source: SchemaSnapshot,
  additive: AdditiveSchemaPlan,
  scope: readonly string[],
): SchemaSnapshot {
  const scopeSet = new Set(scope)
  const tables: Record<string, SchemaTable> = {}
  for (const [name, table] of Object.entries(target.tables)) {
    tables[name] = {
      ...table,
      columns: [...table.columns],
      constraints: [...table.constraints],
      indexes: [...table.indexes],
    }
  }
  for (const name of additive.createTables) {
    const sourceTable = source.tables[name]
    if (sourceTable === undefined)
      throw new PreconditionError(`可加性计划要建表 ${name}，但源 schema 里没有该表`)
    tables[name] = {
      ...sourceTable,
      columns: [...sourceTable.columns],
      constraints: [...sourceTable.constraints],
      indexes: [...sourceTable.indexes],
    }
  }
  // 新表的 FK 与独立索引已在 createTables 里整表复制（并随首次 apply 的 after-data DDL 创建），
  // 不能再叠加 addConstraints/createIndexes，否则有效 schema 会出现重复约束/索引。
  const createdTables = new Set(additive.createTables)
  for (const item of additive.addColumns) {
    if (!scopeSet.has(item.table)) continue
    const table = tables[item.table]
    if (table !== undefined) table.columns.push(item.column)
  }
  for (const item of additive.addConstraints) {
    if (!scopeSet.has(item.table)) continue
    if (createdTables.has(item.table)) continue
    const table = tables[item.table]
    if (table === undefined) continue
    table.constraints.push(item.constraint)
    if (item.constraint.type === 'p') table.primaryKey = [...item.constraint.columns]
  }
  for (const item of additive.createIndexes) {
    if (!scopeSet.has(item.table)) continue
    if (createdTables.has(item.table)) continue
    tables[item.table]?.indexes.push(item.index)
  }
  const sorted = sortRecord(tables)
  return {
    formatVersion: 1,
    kind: 'schema-snapshot',
    database: target.database,
    capturedAt: new Date().toISOString(),
    tables: sorted,
    migrations: [...target.migrations],
    fingerprint: schemaFingerprint(sorted),
  }
}

/** 数据兼容校验：源表列/PK 必须能在目标（有效）schema 上写入；返回问题列表（空 = 通过）。 */
export function validateDataCompatibility(
  sourceTables: ReadonlyMap<
    string,
    { table: string; columns: readonly string[]; primaryKey: readonly string[] }
  >,
  metas: ReadonlyMap<string, TableRuntimeMeta>,
): { table: string; problems: string[] }[] {
  const problems: { table: string; problems: string[] }[] = []
  for (const [table, source] of sourceTables) {
    const list: string[] = []
    const meta = metas.get(table)
    if (meta === undefined) {
      problems.push({
        table,
        problems: [
          '目标（有效）schema 里没有这张表；先 migration:run 或提供 schema 来源做可加性建表',
        ],
      })
      continue
    }
    const missingTargetCols = source.columns.filter((column) => !meta.columnsByName.has(column))
    if (missingTargetCols.length > 0)
      list.push(
        `目标缺列：${missingTargetCols.join(', ')}（先 migration:run，或用 --schema-file / 源库 schema 做可加性补列）`,
      )
    const missingRequired = meta.requiredColumns.filter(
      (column) => !source.columns.includes(column),
    )
    if (missingRequired.length > 0)
      list.push(
        `目标 NOT NULL 无默认列不在源列集里：${missingRequired.join(', ')}（源数据补列，或目标 schema 与源不匹配）`,
      )
    const sourcePk = [...source.primaryKey]
    const targetPk = [...meta.primaryKey]
    const samePk =
      sourcePk.length === targetPk.length &&
      sourcePk.every((column, index) => column === targetPk[index])
    if (!samePk)
      list.push(
        `主键不一致：源 (${sourcePk.join(', ')}) vs 目标 (${targetPk.join(', ')}) —— 需 migration / 人工处理`,
      )
    if (list.length > 0) problems.push({ table, problems: list })
  }
  return problems
}

/** schema-diff 的可读摘要。 */
export function describeSchemaDiff(diff: SchemaDiffResult): string[] {
  const lines: string[] = []
  if (diff.additive.createTables.length > 0)
    lines.push(`新增表：${diff.additive.createTables.join(', ')}`)
  if (diff.additive.addColumns.length > 0)
    lines.push(
      `新增列：${diff.additive.addColumns
        .map(
          (item) =>
            `${item.table}.${item.column.name} ${item.column.sqlType}${item.column.nullable ? '' : ' NOT NULL'}${item.column.default !== null ? ` DEFAULT ${item.column.default}` : ''}`,
        )
        .join('；')}`,
    )
  if (diff.additive.addConstraints.length > 0)
    lines.push(
      `新增约束：${diff.additive.addConstraints
        .map(
          (item) =>
            `${item.table}.${item.constraint.name} (${item.constraint.type}${item.when === 'after-data' ? ', 数据后' : ''})`,
        )
        .join('；')}`,
    )
  if (diff.additive.createIndexes.length > 0)
    lines.push(
      `新增索引：${diff.additive.createIndexes.map((item) => `${item.table}.${item.index.name}`).join('；')}`,
    )
  if (diff.conflicts.length > 0)
    lines.push(
      `破坏性/不兼容变更（需 migration/人工）：${diff.conflicts.map((item) => `${item.table} ${item.kind}: ${item.detail}`).join('；')}`,
    )
  if (diff.extras.length > 0) lines.push(`目标多出对象（不自动删除）：${diff.extras.length} 项`)
  if (diff.pendingMigrations.length > 0)
    lines.push(`源已应用、目标未应用的 migration：${diff.pendingMigrations.join(', ')}`)
  if (diff.extraMigrationsOnTarget.length > 0)
    lines.push(`目标多出的 migration：${diff.extraMigrationsOnTarget.join(', ')}`)
  if (lines.length === 0) lines.push('无 schema 差异')
  return lines
}

/** 判断目标表是否为空（apply 新增 NOT NULL 无默认列前需要）；只读。 */
export async function countTableRows(client: Client, table: string): Promise<number> {
  const result = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM ${quoteIdent(table)}`,
  )
  return Number(result.rows[0]?.n ?? '0')
}

/** 文件内容 sha256（给 bundle 用）。 */
export function fileSha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}
