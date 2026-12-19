/**
 * bundle 磁盘读写：生成 / 读取 / 字节级校验（不连库）。
 */
import type { BuildOptions, BuiltDataset, DemoRow } from './build/dataset.ts'
import type { DemoManifest } from './manifest.ts'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildDemoDataset } from './build/dataset.ts'
import { DEMO_TABLES } from './constants.ts'
import { composeBundle, expectedTableHashes, MANIFEST_FILE, tableFileName } from './manifest.ts'
import { sha256Hex } from './prng.ts'

export interface WrittenBundle {
  outDir: string
  files: string[]
  manifest: DemoManifest
  dataset: BuiltDataset
}

export function writeBundle(outDir: string, dataset: BuiltDataset): WrittenBundle {
  const { files, manifest } = composeBundle(dataset)
  mkdirSync(outDir, { recursive: true })
  const expected = new Set<string>()
  for (const table of DEMO_TABLES) {
    const fileName = tableFileName(table)
    expected.add(fileName)
    writeFileSync(join(outDir, fileName), files[fileName] as string, 'utf8')
  }
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`
  writeFileSync(join(outDir, MANIFEST_FILE), manifestText, 'utf8')
  expected.add(MANIFEST_FILE)
  return {
    outDir,
    files: [...expected].sort(),
    manifest,
    dataset,
  }
}

export interface ReadBundle {
  outDir: string
  manifest: DemoManifest
  /** 表 → 行数组 */
  tables: Record<string, DemoRow[]>
  /** 表 → 原始文本 */
  texts: Record<string, string>
  manifestText: string
}

/** 读取 bundle 并做「manifest ↔ 文件字节/行数」自洽校验；不合法直接抛（CLI 包成 ViolationError） */
export function readBundle(outDir: string): ReadBundle {
  const manifestPath = join(outDir, MANIFEST_FILE)
  if (!existsSync(manifestPath)) {
    throw new Error(`bundle 缺 manifest：${manifestPath}（先运行生成器）`)
  }
  const manifestText = readFileSync(manifestPath, 'utf8')
  let manifest: DemoManifest
  try {
    manifest = JSON.parse(manifestText) as DemoManifest
  } catch (error) {
    throw new Error(
      `manifest.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (manifest.formatVersion !== 1)
    throw new Error(`manifest.formatVersion 必须为 1（实际 ${String(manifest.formatVersion)}）`)
  if (manifest.kind !== 'demo-dataset')
    throw new Error(`manifest.kind 必须为 demo-dataset（实际 ${String(manifest.kind)}）`)
  if (!Array.isArray(manifest.tables)) throw new TypeError('manifest.tables 必须是数组')
  const names = manifest.tables.map((item) => item.name)
  if (names.join(',') !== DEMO_TABLES.join(',')) {
    throw new Error(`manifest.tables 顺序/集合与固定 TABLE_SPECS 不一致：${names.join(',')}`)
  }

  const tables: Record<string, DemoRow[]> = {}
  const texts: Record<string, string> = {}
  const textsByFile: Record<string, string> = {}
  for (const item of manifest.tables) {
    if (
      typeof item.file !== 'string' ||
      item.file.includes('..') ||
      item.file.includes('/') ||
      item.file.includes('\\')
    ) {
      throw new Error(
        `manifest.tables[${item.name}].file 必须是 bundle 内相对文件名：${String(item.file)}`,
      )
    }
    const filePath = join(outDir, item.file)
    if (!existsSync(filePath)) throw new Error(`bundle 缺文件：${item.file}`)
    const text = readFileSync(filePath, 'utf8')
    texts[item.name] = text
    textsByFile[item.file] = text
    const actualSha = sha256Hex(text)
    if (actualSha !== item.sha256) {
      throw new Error(`${item.name}: sha256 不一致（manifest=${item.sha256} 实际=${actualSha}）`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      throw new Error(
        `${item.file} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (!Array.isArray(parsed)) throw new TypeError(`${item.file} 必须是行数组`)
    if (parsed.length !== item.rowCount) {
      throw new Error(
        `${item.name}: rowCount 不一致（manifest=${item.rowCount} 实际=${parsed.length}）`,
      )
    }
    for (const [index, row] of parsed.entries()) {
      if (row === null || typeof row !== 'object' || Array.isArray(row)) {
        throw new Error(`${item.name} 第 ${index} 行不是对象`)
      }
    }
    const rows = parsed as DemoRow[]
    const firstKeys = rows.length === 0 ? [] : Object.keys(rows[0] as DemoRow)
    if (rows.length > 0 && firstKeys.join(',') !== item.columns.join(',')) {
      throw new Error(`${item.name}: 首行列序与 manifest.columns 不一致`)
    }
    for (const [index, row] of rows.entries()) {
      const keys = Object.keys(row)
      if (keys.length !== item.columns.length || keys.some((key, i) => key !== item.columns[i])) {
        throw new Error(`${item.name} 第 ${index} 行列集/列序与 manifest.columns 不一致`)
      }
    }
    tables[item.name] = rows
  }

  const expectedHashes = expectedTableHashes(textsByFile)
  for (const item of manifest.tables) {
    if (expectedHashes[item.name] !== item.sha256) {
      throw new Error(`${item.name}: 表哈希对不上（内部不一致）`)
    }
  }

  return { outDir, manifest, tables, texts, manifestText }
}

/** 重新生成并与磁盘逐字节比对；返回差异列表（空 = 完全一致） */
export function diffAgainstFresh(
  outDir: string,
  options: BuildOptions = {},
): { dataset: BuiltDataset; diffs: string[]; manifest: DemoManifest; manifestText: string } {
  const dataset = buildDemoDataset(options)
  const { files, manifest, manifestText } = composeBundle(dataset)
  const diffs: string[] = []
  for (const table of DEMO_TABLES) {
    const fileName = tableFileName(table)
    const filePath = join(outDir, fileName)
    if (!existsSync(filePath)) {
      diffs.push(`缺文件 ${fileName}`)
      continue
    }
    const onDisk = readFileSync(filePath, 'utf8')
    if (onDisk !== files[fileName]) diffs.push(`${fileName} 与重新生成的内容不一致`)
  }
  const manifestPath = join(outDir, MANIFEST_FILE)
  if (!existsSync(manifestPath)) diffs.push(`缺文件 ${MANIFEST_FILE}`)
  else if (readFileSync(manifestPath, 'utf8') !== manifestText)
    diffs.push(`${MANIFEST_FILE} 与重新生成的内容不一致`)
  return { dataset, diffs, manifest, manifestText }
}
