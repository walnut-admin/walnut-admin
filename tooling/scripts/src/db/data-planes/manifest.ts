import type {
  BundleInfo,
  BundleManifest,
  BundleTableManifest,
  SourceData,
  SourceTableData,
  WriteMode,
} from './types.ts'
/**
 * Bundle / manifest 读取与校验（Demo→Prod 的源数据、`check-bundle`）。
 *
 * 兼容两种 bundle：
 * - **manifest v1**（`apps/server/db/demo/`，db-demo 生成）：`manifest.json` + `<table>.json`；
 * - **legacy 行数组目录**（`apps/server/db/seed/`）：无 manifest，每个 `<table>.json` 即一张表，
 *   列集由首行推断，策略全部来自 catalog（允许 demo→prod、按 catalog 模式）。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { PreconditionError, ViolationError } from '../../lib/errors.ts'
import {
  CLASSIFICATION_LABEL,
  demoToProdMode,
  isKnownTable,
  isUnsafeNewTableName,
  naturalKeysOf,
  prodToDemoMode,
  tableSpec,
} from './catalog.ts'
import {
  canonicalJson,
  datasetDigest,
  naturalKeyOf,
  pkKeyOf,
  rowsDigest,
  sha256File,
  sha256Hex,
} from './checksum.ts'
import { WRITE_MODE_RANK, stricterMode } from './types.ts'

const WRITE_MODES = new Set<WriteMode>(['upsert', 'insert', 'append'])

export interface LoadBundlesOptions {
  dirs: readonly string[]
  /** 目标方向（决定 catalog 允许面）；`check-bundle` 用 demo-to-prod */
  direction: 'demo-to-prod' | 'prod-to-demo'
  /** 允许 bundle 里的 catalog 外新表（demo→prod 可加性；只在 manifest 声明时生效；legacy seed 目录不允许） */
  allowNewTables?: boolean
  /** 仅离线校验（check-bundle）：不要求新表有 schema 来源 */
  offline?: boolean
}

export interface LoadedBundles {
  tables: Map<string, SourceTableData>
  bundles: BundleInfo[]
  warnings: string[]
  /** 是否有未登记新表（需要 schema 来源才能建表） */
  hasUnclassifiedTables: boolean
}

export function isPathInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel !== '' && !rel.startsWith('..') && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel)
}

function assertObjectRow(row: unknown, where: string): Record<string, unknown> {
  if (row === null || typeof row !== 'object' || Array.isArray(row))
    throw new ViolationError(`${where} 不是行对象`)
  return row as Record<string, unknown>
}

function assertUniformColumns(
  table: string,
  rows: readonly Record<string, unknown>[],
  columns: readonly string[],
  where: string,
): void {
  const expected = [...columns].sort()
  for (const [index, row] of rows.entries()) {
    const keys = Object.keys(row)
    if (keys.length !== expected.length || keys.some((key) => !expected.includes(key))) {
      const missing = expected.filter((key) => !keys.includes(key))
      const extra = keys.filter((key) => !expected.includes(key))
      throw new ViolationError(
        `${where} ${table} 第 ${index + 1} 行的列集与声明不一致（缺：${missing.join(',') || '-'}；多：${extra.join(',') || '-'}）`,
      )
    }
  }
}

function validateRows(
  table: string,
  rows: Record<string, unknown>[],
  columns: readonly string[],
  primaryKey: readonly string[],
  where: string,
  allowUnclassified: boolean,
): void {
  assertUniformColumns(table, rows, columns, where)
  if (primaryKey.length === 0)
    throw new ViolationError(`${where} ${table} 缺 primaryKey —— 数据平面按主键判重，不能没有主键`)
  for (const column of primaryKey)
    if (!columns.includes(column))
      throw new ViolationError(`${where} ${table} 的 primaryKey 列 ${column} 不在 columns 里`)
  const seenPk = new Set<string>()
  for (const [index, row] of rows.entries()) {
    for (const column of primaryKey) {
      if (row[column] === null || row[column] === undefined)
        throw new ViolationError(`${where} ${table} 第 ${index + 1} 行主键列 ${column} 为 null`)
    }
    const key = pkKeyOf(row, primaryKey)
    if (seenPk.has(key))
      throw new ViolationError(`${where} ${table} 出现重复主键：${key}（第 ${index + 1} 行）`)
    seenPk.add(key)
  }
  if (!allowUnclassified) {
    for (const key of naturalKeysOf(table)) {
      if (!key.columns.every((column) => columns.includes(column))) continue
      const seen = new Map<string, number>()
      for (const [index, row] of rows.entries()) {
        const value = naturalKeyOf(row, key.columns)
        if (value === null) continue
        const previous = seen.get(value)
        if (previous !== undefined)
          throw new ViolationError(
            `${where} ${table} 自然键 (${key.columns.join(',')}) 在 bundle 内重复（第 ${previous + 1} 行与第 ${index + 1} 行）：${value}`,
          )
        seen.set(value, index)
      }
    }
  }
}

/** 从某目录读取 manifest；不存在返回 undefined（legacy seed 目录）。 */
function readManifest(dir: string): BundleManifest | undefined {
  const manifestPath = join(dir, 'manifest.json')
  if (!existsSync(manifestPath)) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    throw new ViolationError(
      `${manifestPath} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new ViolationError(`${manifestPath} 必须是对象`)
  const manifest = parsed as Partial<BundleManifest>
  if (manifest.formatVersion !== 1)
    throw new ViolationError(
      `${manifestPath}: formatVersion 必须为 1（收到 ${String(manifest.formatVersion)}）`,
    )
  if (!Array.isArray(manifest.tables))
    throw new ViolationError(`${manifestPath}: tables 必须是数组`)
  const names = new Set<string>()
  for (const [index, table] of manifest.tables.entries()) {
    if (table === null || typeof table !== 'object')
      throw new ViolationError(`${manifestPath}: tables[${index}] 不是对象`)
    for (const field of ['name', 'file'] as const) {
      if (
        typeof (table as unknown as Record<string, unknown>)[field] !== 'string' ||
        (table as unknown as Record<string, unknown>)[field] === ''
      )
        throw new ViolationError(`${manifestPath}: tables[${index}].${field} 缺失`)
    }
    if (names.has(table.name))
      throw new ViolationError(`${manifestPath}: 表 ${table.name} 重复声明`)
    names.add(table.name)
    if (
      !Array.isArray(table.columns) ||
      table.columns.length === 0 ||
      table.columns.some((col) => typeof col !== 'string')
    )
      throw new ViolationError(`${manifestPath}: ${table.name}.columns 必须是非空字符串数组`)
    if (!Array.isArray(table.primaryKey) || table.primaryKey.length === 0)
      throw new ViolationError(`${manifestPath}: ${table.name}.primaryKey 必须是非空数组`)
    if (!WRITE_MODES.has(table.writeMode))
      throw new ViolationError(
        `${manifestPath}: ${table.name}.writeMode 必须是 upsert | insert | append（收到 ${String(table.writeMode)}）`,
      )
    if (
      typeof table.rowCount !== 'number' ||
      !Number.isInteger(table.rowCount) ||
      table.rowCount < 0
    )
      throw new ViolationError(`${manifestPath}: ${table.name}.rowCount 必须是非负整数`)
  }
  return manifest as BundleManifest
}

function readJsonRows(file: string, where: string): Record<string, unknown>[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new ViolationError(
      `${where} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!Array.isArray(parsed)) throw new ViolationError(`${where} 必须是 PG 行数组（JSON array）`)
  return parsed.map((row, index) => assertObjectRow(row, `${where} 第 ${index + 1} 行`))
}

function classifyBundleTable(
  table: string,
  direction: 'demo-to-prod' | 'prod-to-demo',
  fromManifest: boolean,
  allowNewTables: boolean,
): { known: boolean; allowed: boolean; catalogMode?: WriteMode; reason?: string } {
  if (isKnownTable(table)) {
    const mode = direction === 'demo-to-prod' ? demoToProdMode(table) : prodToDemoMode(table)
    if (mode === undefined) {
      const spec = tableSpec(table)
      return {
        known: true,
        allowed: false,
        reason: `表 ${table} 分类为 ${spec?.classification ?? '未知'}（${spec?.note ?? ''}）—— 不允许参与 ${direction} 方向同步（凭据/环境私有表永不跨环境）`,
      }
    }
    return { known: true, allowed: true, catalogMode: mode }
  }
  if (direction !== 'demo-to-prod')
    return {
      known: false,
      allowed: false,
      reason: `表 ${table} 未在 catalog 登记；prod-to-demo 只回灌登记过的运行态表`,
    }
  if (!fromManifest)
    return {
      known: false,
      allowed: false,
      reason: `表 ${table} 未在 catalog 登记；legacy seed 目录不允许新表（请用带 manifest 的 demo bundle，或先登记 catalog）`,
    }
  // manifest 声明的新表 = 显式意图（PR 可审）；仍须过敏感名 denylist，且目标库必须不存在（在 main / schema plan 校验）。
  void allowNewTables
  if (isUnsafeNewTableName(table))
    return {
      known: false,
      allowed: false,
      reason: `表 ${table} 名称命中敏感/环境私有/基础设施 denylist（如 identity/key/token/policy/migration/lock 等），拒绝自动建表；如确需同步请先登记 catalog 并评审`,
    }
  return { known: false, allowed: true }
}

/** 读一个 bundle 目录（manifest 或 legacy seed 行数组）。 */
function loadBundleDir(
  dir: string,
  options: LoadBundlesOptions,
  merged: Map<string, SourceTableData>,
  modeClaims: Map<string, WriteMode[]>,
): BundleInfo {
  if (!existsSync(dir) || !statSync(dir).isDirectory())
    throw new PreconditionError(`找不到 bundle 目录：${dir}`)
  const manifest = readManifest(dir)
  const warnings: string[] = []
  const tablesInBundle: string[] = []

  if (manifest !== undefined) {
    const manifestTables = manifest.tables as BundleTableManifest[]
    const tableChecksums: { table: string; rowCount: number; rowsSha256: string }[] = []
    for (const entry of manifestTables) {
      const table = entry.name
      const filePath = resolve(dir, entry.file)
      if (!isPathInside(dir, filePath))
        throw new ViolationError(
          `${dir}/manifest.json: 表 ${table} 的 file 必须位于 bundle 目录内（收到 ${entry.file}）`,
        )
      if (!existsSync(filePath))
        throw new ViolationError(`${dir}/manifest.json: 表 ${table} 的文件不存在：${entry.file}`)
      const bytes = readFileSync(filePath)
      const fileSha = sha256Hex(bytes)
      const rows = readJsonRows(filePath, join(dir, entry.file))
      if (rows.length !== entry.rowCount)
        throw new ViolationError(
          `${table}: manifest 声明 rowCount=${entry.rowCount}，实际文件 ${entry.file} 有 ${rows.length} 行`,
        )
      if (entry.sha256 !== undefined) {
        const scope = entry.sha256Scope ?? 'file'
        const actual = scope === 'canonical' ? sha256Hex(canonicalJson(rows)) : fileSha
        if (actual !== entry.sha256.toLowerCase())
          throw new ViolationError(
            `${table}: sha256 校验失败（scope=${scope}；声明 ${entry.sha256.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…）—— 文件被改动或 manifest 过期`,
          )
      }
      const classification = classifyBundleTable(
        table,
        options.direction,
        true,
        options.allowNewTables ?? false,
      )
      if (!classification.allowed)
        throw new ViolationError(classification.reason ?? `${table}: 不允许同步`)
      validateRows(
        table,
        rows,
        entry.columns,
        entry.primaryKey,
        join(dir, entry.file),
        classification.known === false,
      )
      if (entry.conflictKeys !== undefined) {
        const same =
          entry.conflictKeys.length === entry.primaryKey.length &&
          entry.conflictKeys.every((col, index) => col === entry.primaryKey[index])
        if (!same)
          warnings.push(
            `${table}: manifest.conflictKeys=${JSON.stringify(entry.conflictKeys)} 与 primaryKey 不一致；数据平面按 PK 判重（conflictKeys 仅作声明）`,
          )
      }
      const catalogMode = classification.catalogMode
      const declaredMode = entry.writeMode
      const effectiveMode =
        catalogMode === undefined ? declaredMode : stricterMode(declaredMode, catalogMode)
      if (catalogMode !== undefined && WRITE_MODE_RANK[declaredMode] < WRITE_MODE_RANK[catalogMode])
        warnings.push(
          `${table}: manifest.writeMode=${declaredMode} 比 catalog 允许的 ${catalogMode} 更宽松 → 按更严格的 ${effectiveMode} 执行`,
        )
      const rowsSha256 = rowsDigest(rows, entry.columns, entry.primaryKey)
      mergeSourceTable(merged, modeClaims, {
        table,
        columns: [...entry.columns],
        primaryKey: [...entry.primaryKey],
        rows,
        mode: effectiveMode,
        declaredMode,
        rowsSha256,
        file: join(dir, entry.file),
        fileSha256: fileSha,
        bundleDir: dir,
        unclassified: classification.known === false,
      })
      tablesInBundle.push(table)
      tableChecksums.push({ table, rowCount: rows.length, rowsSha256 })
    }
    const manifestDigest = datasetDigest(tableChecksums)
    return {
      dir,
      manifestPath: join(dir, 'manifest.json'),
      manifestDigest,
      datasetVersion: manifest.datasetVersion,
      generator: manifest.generator,
      tables: tablesInBundle.sort(),
      warnings,
    }
  }

  // legacy seed 目录：无 manifest
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.json') && name !== 'manifest.json' && name !== 'schema.json')
    .sort()
  for (const file of files) {
    const table = file.replace(/\.json$/, '')
    const classification = classifyBundleTable(table, options.direction, false, false)
    if (!classification.allowed)
      throw new ViolationError(classification.reason ?? `${table}: 不允许同步`)
    if (table === 'schema') continue
    const filePath = join(dir, file)
    const rows = readJsonRows(filePath, filePath)
    if (rows.length === 0) {
      warnings.push(`${table}: 空行数组（跳过，不写任何行）`)
      continue
    }
    const columns = Object.keys(rows[0]!)
    validateRows(table, rows, columns, primaryKeyOfLegacy(table, rows), filePath, false)
    const primaryKey = primaryKeyOfLegacy(table, rows)
    const catalogMode = classification.catalogMode ?? 'upsert'
    const rowsSha256 = rowsDigest(rows, columns, primaryKey)
    mergeSourceTable(merged, modeClaims, {
      table,
      columns,
      primaryKey,
      rows,
      mode: catalogMode,
      rowsSha256,
      file: filePath,
      fileSha256: sha256File(filePath),
      bundleDir: dir,
    })
    tablesInBundle.push(table)
  }
  const manifestDigest = datasetDigest(
    tablesInBundle.map((table) => {
      const item = merged.get(table)!
      return { table, rowCount: item.rows.length, rowsSha256: item.rowsSha256 }
    }),
  )
  warnings.push(
    `${dir}: 未找到 manifest.json —— 按 legacy 行数组目录读取（列集取首行；无 sha256 文件校验）`,
  )
  return { dir, manifestDigest, tables: tablesInBundle.sort(), warnings }
}

/** legacy seed 目录的主键推断（与 db:seed:pg 同口径：有 id 用 id；junction 用全部列）。 */
function primaryKeyOfLegacy(table: string, rows: readonly Record<string, unknown>[]): string[] {
  const first = rows[0]
  if (first === undefined) return []
  if (Object.hasOwn(first, 'id')) return ['id']
  if (table === 'sys_user_role') return ['user_id', 'role_id']
  if (table === 'sys_role_menu') return ['role_id', 'menu_id']
  if (table === 'sys_role_dept') return ['role_id', 'dept_id']
  return Object.keys(first)
}

function mergeSourceTable(
  merged: Map<string, SourceTableData>,
  modeClaims: Map<string, WriteMode[]>,
  incoming: SourceTableData,
): void {
  const existing = merged.get(incoming.table)
  if (existing === undefined) {
    merged.set(incoming.table, incoming)
    modeClaims.set(incoming.table, [incoming.mode])
    return
  }
  // 多个 bundle 声明同一张表：列集必须一致，PK 不可重复；合并行并按更严格模式。
  const sameColumns =
    existing.columns.length === incoming.columns.length &&
    existing.columns.every((col) => incoming.columns.includes(col))
  if (!sameColumns)
    throw new ViolationError(
      `多个 --source-dir 都含表 ${incoming.table}，但列集不一致（${existing.columns.join(',')} vs ${incoming.columns.join(',')}）`,
    )
  const existingPks = new Set(existing.rows.map((row) => pkKeyOf(row, existing.primaryKey)))
  for (const row of incoming.rows) {
    const key = pkKeyOf(row, incoming.primaryKey)
    if (existingPks.has(key))
      throw new ViolationError(
        `多个 --source-dir 在表 ${incoming.table} 出现重复主键 ${key}；同一张表请只放在一个 bundle`,
      )
    existingPks.add(key)
  }
  existing.rows = [...existing.rows, ...incoming.rows]
  modeClaims.get(incoming.table)!.push(incoming.mode)
  const modes = modeClaims.get(incoming.table)!
  existing.mode = modes.reduce((acc, mode) => stricterMode(acc, mode))
  existing.rowsSha256 = rowsDigest(existing.rows, existing.columns, existing.primaryKey)
  existing.unclassified = existing.unclassified === true || incoming.unclassified === true
}

export function loadBundles(options: LoadBundlesOptions): LoadedBundles {
  const merged = new Map<string, SourceTableData>()
  const modeClaims = new Map<string, WriteMode[]>()
  const bundles: BundleInfo[] = []
  const warnings: string[] = []
  if (options.dirs.length === 0)
    throw new PreconditionError('至少需要一个 --source-dir（demo bundle / seed 目录）')
  for (const dir of options.dirs) {
    const info = loadBundleDir(resolve(dir), options, merged, modeClaims)
    bundles.push(info)
    warnings.push(...info.warnings)
  }
  if (merged.size === 0)
    throw new PreconditionError(`bundle 目录里没有可同步的表（${options.dirs.join(', ')}）`)
  const hasUnclassifiedTables = [...merged.values()].some((table) => table.unclassified === true)
  return { tables: merged, bundles, warnings, hasUnclassifiedTables }
}

/** bundle 目录里是否有 `schema.json`（`schema-snapshot` 产物）；返回第一个命中的路径。 */
export function findBundleSchemaFile(dirs: readonly string[]): string | undefined {
  for (const dir of dirs) {
    const candidate = join(resolve(dir), 'schema.json')
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

/** 构造 SourceData（bundle 源）；schema 由 main 另行填入。 */
export function loadedToSourceData(loaded: LoadedBundles): SourceData {
  const tables = [...loaded.tables.values()].sort((a, b) => (a.table < b.table ? -1 : 1))
  return {
    origin: 'bundle',
    tables: loaded.tables,
    bundles: loaded.bundles,
    migrations: [],
    manifestDigest: datasetDigest(
      tables.map((table) => ({
        table: table.table,
        rowCount: table.rows.length,
        rowsSha256: table.rowsSha256,
      })),
    ),
    warnings: [...loaded.warnings],
  }
}

/** 展示用：bundle 表摘要。 */
export function describeBundles(loaded: LoadedBundles): string[] {
  const lines: string[] = []
  for (const bundle of loaded.bundles) {
    const version = bundle.datasetVersion ?? 'no-version'
    lines.push(
      `${bundle.dir} → ${bundle.tables.length} 表，datasetVersion=${version}，manifestDigest=${bundle.manifestDigest.slice(0, 12)}…`,
    )
  }
  return lines
}

export function classificationLabelFor(table: string): string {
  const spec = tableSpec(table)
  return spec === undefined
    ? CLASSIFICATION_LABEL['unclassified-new-table']
    : CLASSIFICATION_LABEL[spec.classification]
}

/** 仅用于 CLI 显示的默认 demo 目录（不存在时由 main 给提示）。 */
export const DEFAULT_DEMO_DIR = 'apps/server/db/demo'

export function defaultDemoDir(repoRoot = process.cwd()): string {
  return join(repoRoot, DEFAULT_DEMO_DIR)
}
