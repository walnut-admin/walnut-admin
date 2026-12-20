/**
 * 深冻结（仅对象 / 数组；函数原样返回）。
 *
 * 用途：把导出的 BASE / override 表与 resolver 的返回值冻结成**不可变**常量，
 * 防止任何调用方（或 adapter）意外改表造成跨请求 / 跨端串味。
 */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key])
  }
  return value
}
