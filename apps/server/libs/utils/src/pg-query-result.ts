/**
 * PG `DELETE/UPDATE ... RETURNING` 形状归一：部分驱动返回 `[rows, rowCount]`，
 * 直接取 `.length` 会恒得 2；二元组（数组 + number）取第一项，其余按行数组。
 */
export function extractPgReturningRows<T>(result: unknown): T[] {
  if (
    Array.isArray(result) &&
    result.length === 2 &&
    Array.isArray(result[0]) &&
    typeof result[1] === 'number'
  ) {
    return result[0] as T[]
  }

  return Array.isArray(result) ? (result as T[]) : []
}
