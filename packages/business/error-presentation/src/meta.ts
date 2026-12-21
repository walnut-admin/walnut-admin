/**
 * 读取未信任 wire `meta` 的**安全白名单工具**（纯函数）。
 *
 * 红线：`meta` 是服务端受控描述符，但仍视为未信任输入 —— 只读已知字段、只接受预期类型；
 * 不把原始值拼进文案 / key / 日志，不对未知值做模糊匹配（大小写 / 前缀一律不认）。
 */

type MetaRecord = Readonly<Record<string, unknown>>

/** 运行时安全地取一个字符串字段：非字符串（含 null / 数字 / 对象）一律 undefined。 */
export function readMetaString(
  meta: MetaRecord | null | undefined,
  key: string,
): string | undefined {
  if (meta === null || typeof meta !== 'object') return undefined
  const value = meta[key]
  return typeof value === 'string' ? value : undefined
}

/** 读取正的有限数字字段（如 `retryAfterSec`）；字符串 "30" / NaN / 负数 / Infinity 一律不认。 */
export function readMetaPositiveNumber(
  meta: MetaRecord | null | undefined,
  key: string,
): number | undefined {
  if (meta === null || typeof meta !== 'object') return undefined
  const value = meta[key]
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** 非空字符串（trim 后非空）。 */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** 布尔字段（只接受字面 true / false）。 */
export function readMetaBoolean(
  meta: MetaRecord | null | undefined,
  key: string,
): boolean | undefined {
  if (meta === null || typeof meta !== 'object') return undefined
  const value = meta[key]
  return typeof value === 'boolean' ? value : undefined
}
