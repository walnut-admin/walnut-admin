/**
 * Extended JSON 的**读写兼容器** —— 只服务「历史导出」这一条通道，不再是 seed 真源的格式。
 *
 * ## 现在谁在用它（唯一的两个消费点）
 *
 * 1. `db:export:pg` 写「PG 生态回灌快照」（`_id` 是 uuid 本体、时间是 `{$date}`）—— 给人看/跨生态搬运用；
 * 2. `db:seed:reshape` **读**那份快照，拍平成 PG 行形态（`{ id, created_at, … }`）写进仓内 seed。
 *
 * 也就是说：**读能力保留**（历史导出能一直导进来），但**仓内真源不是这个格式**了 ——
 */
/** 形状判定：恰好只有 `$oid` / `$date` 一个键、且值为字符串的对象才算包装 */
function isWrapper<K extends string>(value: unknown, key: K): value is Record<K, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const entries = Object.entries(value)
  if (entries.length !== 1) return false
  const [entry] = entries
  if (!entry) return false
  const [entryKey, entryValue] = entry
  return entryKey === key && typeof entryValue === 'string'
}

/** Extended JSON → JS 值（`$oid` → 24 位 hex 字符串，`$date` → `Date`），递归 */
export function fromExtendedJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(fromExtendedJson)
  if (isWrapper(value, '$oid')) return value.$oid
  if (isWrapper(value, '$date')) return new Date(value.$date)
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = fromExtendedJson(v)
    return out
  }
  return value
}

/** JS 值 → Extended JSON，递归（`Date` → `{$date}`；uuid / hex 字符串原样） */
export function toExtendedJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toExtendedJson)
  if (value instanceof Date) return { $date: value.toISOString() }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = toExtendedJson(v)
    return out
  }
  return value
}

/** 解析一整个历史导出文件（必须是文档数组） */
export function parseCollectionFile(text: string): Record<string, unknown>[] {
  const parsed = JSON.parse(text)
  if (!Array.isArray(parsed)) throw new TypeError('集合文件必须是一个文档数组（JSON array）')
  return parsed.map(fromExtendedJson) as Record<string, unknown>[]
}

/** 序列化一整个集合文件（稳定 2 空格缩进 + 结尾换行，便于 diff） */
export function stringifyCollectionFile(docs: readonly unknown[]): string {
  return `${JSON.stringify(docs.map(toExtendedJson), null, 2)}\n`
}
