import type { IHooksUseProps } from '@walnut/client/hooks/core/useProps'

import type { NullableRecord, StringOrNumber } from 'easy-fns-ts'
import type { DataTableBaseColumn, DataTableFilterState, DataTableSortState } from 'naive-ui'

import type { Ref } from 'vue'
import type { WTable } from '../types'
import type { ICompUITableHooksAPIListParams } from './useTableAPIListParams'
import { BATCH_ID_SEPARATOR, DEFAULT_PAGE_SIZE } from '@walnut/contract'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { isFunction, isNumber, isUndefined } from 'easy-fns-ts'
import { cloneDeep } from 'lodash-es'
import { computed, onMounted, ref } from 'vue'
import { useAppConfirm } from '@/hooks/component/useConfirm'
import { useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useAppNotiError } from '@/hooks/component/useNoti'
import { useAppI18n } from '@/locales/index'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import { extractDefaultFormDataFromSchemas } from '../../../Form/src/utils'
import { generateDefaultSortParams, generateSortParams } from '../utils'

// naive-ui 根入口不导出 SorterMultiple（只在 data-table/src/interface 私有路径），从公开列类型派生。
type SorterMultiple = Extract<NonNullable<DataTableBaseColumn['sorter']>, { multiple: number }>

export function useTableAPI<T>(
  inst: Ref<WTable.Inst.NDataTableInst | null>,
  propsCtx: IHooksUseProps<Partial<WTable.Props<T>>>,
  columns: Ref<WTable.Column<T>[]>,
  listParams: ICompUITableHooksAPIListParams<T>,
) {
  const { t } = useAppI18n()
  const userStorePermission = useAppStoreUserPermission()
  const { getProps: props, setProps } = propsCtx

  // apiListParams = 界面态（query 表单 / 排序 / 分页）；apiListFilters = 它的 wire 形态
  // （批次 4-A：query → filters 的转换在 useTableAPIListParams 里唯一发生）
  const { apiListParams, apiListFilters, resetParams, commitParams } = listParams

  const checkedRowKeys = ref<StringOrNumber[]>([])

  // api list
  const onApiList = async () => {
    // no list auth, return
    if (!userStorePermission.hasPermission(props.value.auths?.list as string)) {
      useAppNotiError(t('sys.msg.noAuthority'))
      return
    }

    // start table loading
    setProps({ loading: true })

    // `onBeforeRequest`: excute it and set query value
    // won't commit this as default query form data
    const beforeRequestHook = props.value.apiProps?.onBeforeRequest
    if (isFunction(beforeRequestHook)) {
      const beforeHookQuery = await beforeRequestHook!(cloneDeep(apiListParams.value.query!))

      apiListParams.value.query = Object.assign(apiListParams.value.query!, beforeHookQuery)
    }

    try {
      const res = await props.value.apiProps!.listApi!(apiListFilters.value)

      setProps({
        // actually i'm thinking is this really a good choice? like mutate the proxyed props inside the component
        // @ts-expect-error haha
        data: computed(() => res.data),
        pagination:
          props.value.pagination === false
            ? false
            : {
                itemCount: res.total,
                page: apiListParams.value.page?.page,
                pageSize: apiListParams.value.page?.pageSize,
                showSizePicker: true,
                showQuickJumper: true,
                // C6：首档与 server 默认 pageSize 同源；30 / 50 是纯前端可选项
                pageSizes: [DEFAULT_PAGE_SIZE, 30, 50],
                pageSlot: 7,
                // 分页 / 排序 / 筛选回调都是 naive-ui 直接调用的 props（`call(...)`，
                // 不走 Vue 的 emit 包装）⇒ async 回调的 rejection 必须自己接住
                onUpdatePage: withErrorBoundary(
                  'table.pagination.onUpdatePage',
                  async (p: number) => {
                    apiListParams.value.page!.page = p
                    await onApiList()
                  },
                ),
                onUpdatePageSize: withErrorBoundary(
                  'table.pagination.onUpdatePageSize',
                  async (p: number) => {
                    apiListParams.value.page!.page = 1
                    apiListParams.value.page!.pageSize = p
                    await onApiList()
                  },
                ),
                prefix: () => t('comp.pagination.total', { total: res.total }),
              },
      })
    } catch (err) {
      console.log(err)
    } finally {
      setProps({ loading: false })
    }
  }

  // api delete (default)
  const onApiDelete = async (id: StringOrNumber) => {
    const res = await props.value.apiProps!.deleteApi!(id)
    useAppMsgSuccess()
    await onApiList()
    return res
  }

  // api deleteMany (default)
  const onApiDeleteMany = async () => {
    const { confirmed } = await useAppConfirm(t('app.base.confirm'))

    if (!confirmed) return

    const res = await props.value.apiProps!.deleteManyApi!(
      checkedRowKeys.value.join(BATCH_ID_SEPARATOR),
    )

    useAppMsgSuccess()

    await onApiList()

    // use `length = 0` can clear the arr
    checkedRowKeys.value.length = 0

    return res
  }

  // query event
  const onApiQuery: WTable.FinishLoadingCallback = async (params) => {
    apiListParams.value.page!.page = 1
    await onApiList()
    params?.done()
  }

  // reset event
  const onApiReset: WTable.FinishLoadingCallback = async ({ done }) => {
    resetParams()
    inst.value?.clearSorter()
    inst.value?.clearFilters()
    await onApiList()
    done()
  }

  // set default query form data
  // this will merge the newQueryFormData to current query form data
  // and commit this change as a default version
  // merge 语义，允许只传部分字段
  const onSetDefaultQueryFormData = (newQueryFormData: Partial<NullableRecord<T>>) => {
    // set default value to query
    apiListParams.value.query = Object.assign(apiListParams.value.query!, newQueryFormData)

    // commit change, make this version a default version
    commitParams()
  }

  // api list init
  const onApiListInit = async () => {
    if (!isFunction(props.value.apiProps?.listApi)) return

    // handle params.query default
    if (
      !isUndefined(props.value.queryFormProps) &&
      !isUndefined(props.value.queryFormProps?.schemas)
    ) {
      onSetDefaultQueryFormData(
        extractDefaultFormDataFromSchemas(props.value.queryFormProps!.schemas!),
      )
    }

    // handle params.sort default
    if (columns.value.some((i) => i.defaultSortOrder)) {
      apiListParams.value.sort = generateSortParams<T>(generateDefaultSortParams(columns.value))

      // commit change, make this version a default version
      commitParams()
    }

    await onApiList()
  }

  // sorter
  const onSorter = () => {
    if (columns.value?.some((i) => isNumber((i.sorter as SorterMultiple)?.multiple))) {
      setProps({
        // naive-ui 直接调用 props.onUpdateSorter ⇒ async 回调自己接住 rejection
        onUpdateSorter: withErrorBoundary(
          'table.onUpdateSorter',
          async (sorts: DataTableSortState | DataTableSortState[] | null) => {
            if (!sorts) return
            apiListParams.value.sort = generateSortParams<T>(sorts)
            if (!isUndefined(props.value?.apiProps)) {
              await onApiList()
            }
          },
        ),
      })
    }
  }

  // filter
  const onFilter = () => {
    if (columns.value?.some((i) => i.filter === true)) {
      setProps({
        // 同上：naive-ui 直接调用 props.onUpdateFilters
        onUpdateFilters: withErrorBoundary(
          'table.onUpdateFilters',
          async (filters: DataTableFilterState, _initiatorColumn: DataTableBaseColumn) => {
            if (!filters) return
            apiListParams.value.query = Object.assign(apiListParams.value.query!, filters)
            if (!isUndefined(props.value?.apiProps)) {
              await onApiQuery()
            }
          },
        ),
      })
    }
  }

  // checked row keys
  const onCheckedRowKeys = () => {
    if (columns.value?.map((i) => i.type).includes('selection')) {
      setProps({
        onUpdateCheckedRowKeys: (rowKeys: StringOrNumber[]) => {
          checkedRowKeys.value = rowKeys
        },
      })
    }
  }

  onMounted(async () => {
    // Step 1
    // handle initial query form data
    await onApiListInit()

    // Step 2
    // handle sort params and event
    onSorter()

    // Step 3
    // handle preset dict column filter event
    onFilter()

    // Step 4
    // handle selection column to manage checkedRowKeys
    onCheckedRowKeys()
  })

  return {
    onApiList,
    onApiQuery,
    onApiReset,
    onApiDelete,
    onApiDeleteMany,
    checkedRowKeys,
    onSetDefaultQueryFormData,
  }
}
