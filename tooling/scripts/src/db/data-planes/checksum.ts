/**
 * 稳定校验和 —— 数据平面对「同一份数据」的唯一摘要口径。
 *
 * - 行：`sha256(canonicalJson(row))`（对象键按字典序；`Date` → ISO 字符串；`undefined` → 省略）。
 * - 表：按主键（canonical key）排序后，把每行的 canonical 文本用 `\n` 连接再 `sha256`。
 * - 数据集：`sha256(canonicalJson([{table,rowCount,rowsSha256}]))`，表名排序。
 * - 文件字节：`sha256(原始 bytes)`（manifest 的 `sha256` 默认口径）。
 *
 * 不引入时间/随机数：同一份源数据在任何机器、任何一次运行得到同一个摘要。
 */
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

/** 规范化 JSON：对象键排序、数组保持顺序；`undefined` 在对象里省略、在数组里转 null。 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (value instanceof Date) return JSON.stringify(value.toISOString())
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'bigint') return JSON.stringify(value.toString())
  if (Buffer.isBuffer(value)) return JSON.stringify({ $buffer: value.toString('base64') })
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(String(value))
}

export function sha256Hex(text: string | Uint8Array): string {
  const hash = createHash('sha256')
  hash.update(text)
  return hash.digest('hex')
}

export function sha256File(path: string): string {
  return sha256Hex(readFileSync(path))
}

/** 主键值的稳定字符串形态（uuid/text 原样，Date → ISO，其余 String）。 */
export function keyValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') return canonicalJson(value)
  return String(value)
}

/** 按主键列从行里取 PK 对象（只保留 PK 列）。 */
export function pickPk(
  row: Record<string, unknown>,
  pkColumns: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const column of pkColumns) out[column] = row[column] ?? null
  return out
}

/** 单行的 PK key（各列值以 `|` 连接；值为 null 记 `\u0000null`）。 */
export function pkKeyOf(row: Record<string, unknown>, pkColumns: readonly string[]): string {
  return pkColumns.map((column) => keyValue(row[column]) ?? '\u0000null').join('|')
}

/** 单行摘要（按给定的列集；列顺序固定）。 */
export function rowDigest(row: Record<string, unknown>, columns: readonly string[]): string {
  const picked: Record<string, unknown> = {}
  for (const column of columns) {
    if (Object.hasOwn(row, column) && row[column] !== undefined) picked[column] = row[column]
  }
  return sha256Hex(canonicalJson(picked))
}

/** 一批源行的 canonical 表摘要（按 PK 排序）。 */
export function rowsDigest(
  rows: readonly Record<string, unknown>[],
  columns: readonly string[],
  pkColumns: readonly string[],
): string {
  const sorted = [...rows].sort((a, b) => {
    const ka = pkKeyOf(a, pkColumns)
    const kb = pkKeyOf(b, pkColumns)
    return ka < kb ? -1 : ka > kb ? 1 : 0
  })
  const lines = sorted.map((row) => canonicalJson(pickColumns(row, columns)))
  return sha256Hex(lines.join('\n'))
}

function pickColumns(
  row: Record<string, unknown>,
  columns: readonly string[],
): Record<string, unknown> {
  const picked: Record<string, unknown> = {}
  for (const column of columns) {
    if (Object.hasOwn(row, column) && row[column] !== undefined) picked[column] = row[column]
  }
  return picked
}

/** 数据集摘要（表名排序；每项 table/rowCount/rowsSha256）。 */
export function datasetDigest(
  tables: readonly { table: string; rowCount: number; rowsSha256: string }[],
): string {
  const sorted = [...tables].sort((a, b) => (a.table < b.table ? -1 : a.table > b.table ? 1 : 0))
  return sha256Hex(
    canonicalJson(
      sorted.map((item) => ({
        table: item.table,
        rowCount: item.rowCount,
        rowsSha256: item.rowsSha256,
      })),
    ),
  )
}

/** 自然键 key：列名 + 值；任一列为 null/undefined → null（PG 唯一索引对 null 不冲突）。 */
export function naturalKeyOf(
  row: Record<string, unknown>,
  columns: readonly string[],
): string | null {
  const values: (string | null)[] = []
  for (const column of columns) {
    const value = keyValue(row[column])
    if (value === null) return null
    values.push(value)
  }
  return `${columns.join(',')}=${values.join('\u001F')}`
}
