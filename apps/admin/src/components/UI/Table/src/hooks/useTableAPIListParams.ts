import type { BaseListParams, IWalnutTableListState } from '@walnut/contract'
import { useState } from '@walnut/client/hooks/core/useState'
import { DEFAULT_PAGE, DEFAULT_PAGE_SIZE } from '@walnut/contract'
import { toWalnutListParams } from '@walnut/utils/list-filters'
import { computed } from 'vue'

/**
 * 表格 list 的**界面态**（批次 4-A）。
 *
 * `query` 是 query 表单的扁平模型（直接绑在 `WForm :model` 上），**不是 wire 形态**：
 * 发请求时由 `toWalnutListParams` 翻成 `filters: [{ field, op, value }]`。
 * 这样表单控件（Input / Switch / DatePicker / Select）绑定面零改动，只有 wire 变了。
 *
 * 形状定义在 `@walnut/contract`（2026-12 B1 上收：`ApiSelect` 下沉 composite 后仍要消费它，
 * 组件包不能反向依赖 admin 的 Table 目录层）；本文件保留唯一构造点。
 */

/**
 * 表格 list 参数的**唯一构造点**。
 *
 * 两个出口：
 * - `apiListParams`：界面态（query 冲突合并、分页翻页、`onGetApiListParams` 都改它）；
 * - `apiListFilters`：wire 形态（`listApi(params)` 收到的那个），由 query 现算。
 */
export function useTableAPIListParams<T>() {
  const {
    stateRef: apiListParams,
    resetState: resetParams,
    commit: commitParams,
  } = useState<IWalnutTableListState<T>>({
    query: {} as T,
    sort: [],
    page: {
      // C6：初始分页取合同常量（server list DTO 的 default 同源）
      page: DEFAULT_PAGE,
      pageSize: DEFAULT_PAGE_SIZE,
    },
  })

  const apiListFilters = computed<BaseListParams<T>>(() =>
    toWalnutListParams<T>(apiListParams.value),
  )

  return { apiListParams, apiListFilters, resetParams, commitParams }
}

export type ICompUITableHooksAPIListParams<T> = ReturnType<typeof useTableAPIListParams<T>>
