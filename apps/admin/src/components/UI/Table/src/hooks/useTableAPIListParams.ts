import type { BaseListParams, IWalnutTableListState } from '@walnut/contract'
import { useState } from '@walnut/client/hooks/core/useState'
import { DEFAULT_PAGE, DEFAULT_PAGE_SIZE } from '@walnut/contract'
import { toWalnutListParams } from '@walnut/utils/list-filters'
import { computed } from 'vue'

/**
 * 表格 list 参数的**唯一构造点**。
 *
 * 界面态的形状定义在 `@walnut/contract`（B1 上收：`ApiSelect` 下沉 composite 后
 * 仍要消费它，组件包不能反向依赖 admin 的 Table 目录层）；本文件保留唯一构造点。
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
