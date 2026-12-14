import type {
  BaseFilterParams,
  BaseListParams,
  BasePageParams,
  BaseSortParams,
  FilterParam,
} from '@walnut/contract'
import { isUuid } from '@walnut/contract/id'

/**
 * 表格 / 选择器的 **query 表单值 → list 请求的显式 filters**（-A）。
 *
 * ## 为什么需要这一层
 *
 * 后端在-A 把 list 入参从 `query: Partial<Entity>`（算子按值的 JS 类型猜）换成了
 * `filters: [{ field, op, value }]`（算子显式、非法 op/值直接 40099，不再静默丢弃）。
 * 前端这边的 query 表单仍然是**一堆界面值**（输入框字符串 / 开关布尔 / 日期区间数组 /
 * 下拉选中的 uuid），所以必须有一处把它们翻译成显式算子 —— 就是本文件。
 */

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null || value === '') {
    return true
  }
  return Array.isArray(value) && value.length === 0
}

/** 值能否按「时间」解释（Date 或可解析字符串；数字刻意不收 —— `new Date(1)` 会造出 1970 区间） */
function toDate(value: unknown): Date | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? undefined : parsed
  }
  return undefined
}

function isDateRange(value: readonly unknown[]): boolean {
  return value.length === 2 && toDate(value[0]) !== undefined && toDate(value[1]) !== undefined
}

/** 单个字段值 → 过滤项（空值返回 undefined，表示不下发） */
export function buildWalnutListFilter(field: string, value: unknown): FilterParam | undefined {
  if (isEmptyValue(value)) {
    return undefined
  }

  if (Array.isArray(value)) {
    return isDateRange(value)
      ? {
          field,
          op: 'range',
          value: [toDate(value[0])!.toISOString(), toDate(value[1])!.toISOString()],
        }
      : { field, op: 'in', value }
  }

  if (typeof value === 'boolean' || typeof value === 'number') {
    return { field, op: 'eq', value }
  }

  if (typeof value === 'string') {
    // uuid 判据真源在 `@walnut/contract/id`（C2 / S1）—— 与 server 的 uuid pipe 同一份
    return isUuid(value) ? { field, op: 'eq', value } : { field, op: 'like', value }
  }

  if (value instanceof Date) {
    return { field, op: 'eq', value: value.toISOString() }
  }

  return undefined
}

/** query 表单值（扁平 bag）→ filters 数组；空 bag 返回 `[]`（wire 上恒有该槽位，便于日志对账） */
export function buildWalnutListFilters(
  query: Record<string, unknown> | null | undefined,
): BaseFilterParams {
  if (query === null || query === undefined) {
    return []
  }

  const filters: BaseFilterParams = []

  for (const [field, value] of Object.entries(query)) {
    const filter = buildWalnutListFilter(field, value)
    if (filter !== undefined) {
      filters.push(filter)
    }
  }

  return filters
}

/**
 * 表格 / 选择器的界面态 → list 请求体（**唯一 wire 构造点**）。
 *
 * 入参是 `{ query, sort, page }` 的界面态；出参是 contract 的 `BaseListParams`
 * （只有 filters / sort / page 三个槽位）。
 */
export function toWalnutListParams<T>(
  state: { query?: unknown; sort?: BaseSortParams<T>; page?: BasePageParams } | null | undefined,
): BaseListParams<T> {
  const payload: BaseListParams<T> = {
    filters: buildWalnutListFilters((state?.query ?? {}) as Record<string, unknown>),
  }

  if (state?.sort !== undefined) {
    payload.sort = state.sort
  }
  if (state?.page !== undefined) {
    payload.page = state.page
  }

  return payload
}
