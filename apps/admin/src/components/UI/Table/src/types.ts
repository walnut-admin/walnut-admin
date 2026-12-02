import type { IHooksUseProps } from '@walnut/client/hooks/core/useProps'
import type { IDeepMaybeRef } from '@walnut/client/types/vue-ref'
import type { BaseListParams, BaseListResponse } from '@walnut/contract'

import type { ShortEmits } from '@walnut/types/object-key'
import type { ICompUIIconButtonProps } from '@walnut/ui-composite/components/IconButton/index'
import type { ICompUIButtonProps } from '@walnut/ui/components/Button/index'
import type { NullableRecord, Recordable, StringOrNumber } from 'easy-fns-ts'
import type {
  DataTableBaseColumn,
  DataTableColumn,
  DataTableCreateRowKey,
  DataTableCreateSummary,
  DataTableExpandColumn,
  DataTableFilterState,
  DataTableInst,
  DataTableSelectionColumn,
  DataTableSortState,
  PaginationProps,
  PopoverProps,
  ScrollbarProps,
  TagProps,
} from 'naive-ui'
import type { ComputedRef, HTMLAttributes, Ref, VNodeChild } from 'vue'
import type { WForm } from '../../Form'
import type { IWalnutTableListState } from './hooks/useTableAPIListParams'

export declare namespace WTable {
  /** 操作列内置动作（`useTableColumns` 里有默认按钮的那几个） */
  type ColumnActionType = 'create' | 'read' | 'delete' | 'detail'

  /**
   * 页面自定义动作（任意 string，由页面自己的 `onPresetClick` 分发）。
   *
   * 与 `ColumnActionType` 组成「已知字面量 + 其他」两个通道：这里**不能**写成裸 `string`
   * （`ColumnActionType | string` ≡ `string`，字面量通道被整体吞掉，`===` 收窄与 IDE
   * 补全全部失效）。`string & Record<never, never>` 的赋值面等价于 `string`，
   * 但让联合保留左侧字面量，收窄仍然生效。
   */
  type ColumnCustomActionType = string & Record<never, never>

  type HeaderLeftBulitInActionType = 'create' | 'update' | 'delete' | 'export' | 'import'

  type FinishLoadingCallback = WForm.onFinishFormLoadingCallback

  interface Auths {
    list?: string
    create?: string
    read?: string
    update?: string
    delete?: string
    deleteMany?: string
    import?: string
    export?: string
  }

  /**
   * @description 渲染期**同步**调用的回调。
   *
   * `n-data-table` 的 `render` 里直接取返回值（`formatter` / `tagProps` 拼进 vnode，
   * `_show` / `_disabled` 进布尔判断），调用方不会 `await`：返回 Promise 时会被当成
   * 真值（`_show` 恒真）或非法子节点，属于静默失效 ⇒ 类型上直接禁止。
   */
  type TableSyncFnCallback<T, R = void> = (rowData: T, rowIndex?: number) => R

  /**
   * @description 调用方会 `await` 的回调（操作列按钮 `onPresetClick`；链接列 `onClick`
   * 走原生事件包装，同样由 Vue 接住 rejection）。
   *
   * 旧定义是 `Promise<T> | Promise<R> | R | any`：`any` 与任何类型求并都等于 `any`，
   * 等于这个类型从来没生效过。真实语义就是「同步返回 R 或返回它的 Promise」。
   */
  type TableFnCallback<T, R = void> = (rowData: T, rowIndex?: number) => R | Promise<R>

  /**
   * @description set table props
   */
  type SetTableProps<T> = IHooksUseProps<Props<T>>['setProps']

  /**
   * @description Inst
   */
  namespace Inst {
    type NDataTableInst = DataTableInst

    interface ExtendInst<T> {
      setProps: SetTableProps<T>

      /**
       * @description API table default init function
       */
      onApiList: () => Promise<void>

      /**
       * @description API table default delete function
       */
      onApiDelete: (id: StringOrNumber) => Promise<T>

      /**
       * @description API table default delete many function
       */
      onApiDeleteMany: () => Promise<T[] | undefined>

      /**
       * @description get list params
       *
       * 批次 4-A 起返回的是**界面态**（`{ query, sort, page }`）：query 是表单模型，
       * wire 上的 `filters` 由 `useTableAPIListParams` 的 `apiListFilters` 现算。
       */
      onGetApiListParams: () => Ref<IWalnutTableListState<T>>

      /**
       * @description set default query form data (partial, merge into current)
       */
      onSetDefaultQueryFormData: (newQueryFormData: Partial<NullableRecord<T>>) => void
    }

    interface WTableInst<T> extends Partial<NDataTableInst>, ExtendInst<T> {}
  }

  /**
   * @description Hooks
   */
  namespace Hooks {
    /**
     * list 请求的**界面态**（`query` 表单模型 / sort / page）。
     *
     * 批次 4-A：wire 上的过滤是 `filters: [{ field, op, value }]`，由
     * `useTableAPIListParams` 的 `apiListFilters` 从本状态现算；`onGetApiListParams()`
     * 暴露的仍是这个界面态（改了 query 之后重发请求即可）。
     */
    type ListState<T> = IWalnutTableListState<T>

    namespace UseTable {
      /**
       * `useTableMethods` 的返回值形态。
       *
       * 定义放在这里（types 侧）而不是 `ReturnType<typeof useTableMethods>`：hook 反过来要
       * 依赖 `WTable` 的类型，两者互相 import 会构成纯类型循环。hook 侧改为按本类型标注
       * 返回值得以保留「实现必须满足类型」的检查。
       */
      interface HookMethods {
        clearFilters: () => void
        clearSorter: () => void
      }

      type Props<T> =
        | WTable.Props<T>
        | ComputedRef<WTable.Props<T>>
        | IDeepMaybeRef<WTable.Props<T>>

      type Methods<T> = HookMethods & Omit<Inst.WTableInst<T>, 'setProps'>

      type ReturnType<T> = [(instance: Inst.WTableInst<T>) => void, Methods<T>]
    }
  }

  /**
   * @description Props
   */
  interface Props<T = Recordable> {
    // original
    allowCheckingNotLoaded?: boolean
    bordered?: boolean
    bottomBordered?: boolean
    checkedRowKeys?: StringOrNumber[]
    cascade?: boolean
    childrenKey?: string
    defaultCheckedRowKeys?: StringOrNumber[]
    defaultExpandedRowKeys?: StringOrNumber[]
    defaultExpandAll?: boolean
    expandedRowKeys?: StringOrNumber[]
    filterIconPopoverProps?: PopoverProps
    flexHeight?: boolean
    getCsvCell?: (value: any, row: object, col: DataTableBaseColumn) => string
    getCsvHeader?: (cols: Array<DataTableColumn>) => string
    headerHeight?: number
    heightForRow?: (rowData: object, index: number) => number
    indent?: number
    loading?: boolean
    maxHeight?: StringOrNumber
    minHeight?: StringOrNumber
    minRowHeight?: number
    paginateSinglePage?: boolean
    pagination?: boolean | PaginationProps
    paginationBehaviorOnFilter?: 'first' | 'current'
    remote?: boolean
    renderCell?: (value: any, rowData: object, column: DataTableBaseColumn) => VNodeChild
    renderExpandIcon?: ({ expanded, rowData }: { expanded: boolean; rowData: object }) => VNodeChild
    rowClassName?: string | ((rowData: object, index: number) => string)
    rowProps?: (rowData: object, rowIndex: number) => HTMLAttributes
    scrollX?: StringOrNumber
    scorllbarProps?: ScrollbarProps
    singleColumn?: boolean
    singleLine?: boolean
    size?: 'small' | 'medium' | 'large'
    spinProps?: { strokeWidth?: number; stroke?: string }
    stickyExpandedRows?: boolean
    striped?: boolean
    summary?: DataTableCreateSummary
    summaryPlacement?: 'top' | 'bottom'
    tableLayout?: 'auto' | 'fixed'
    virtualScroll?: boolean
    virtualScrollHeader?: boolean
    virtualScrollX?: boolean
    onUpdateCheckedRowKeys?: (keys: Array<string | number>) => void
    onUpdateSorter?: (options: DataTableSortState | DataTableSortState[] | null) => void
    onUpdateFilters?: (filters: DataTableFilterState, initiatorColumn: DataTableBaseColumn) => void

    /**
     * @override
     * @description for generic
     */
    data?: T[]

    /**
     * @override
     * @description Rewrite NDataTable columns type, add our own custom column type
     * And better generic support
     */
    columns?: Column<T>[]

    /**
     * @override
     * @description for generic
     */
    rowKey?: DataTableCreateRowKey<T>

    /**
     * @extends
     * E2E 的稳定选择器，落在 `n-data-table` 根节点（表格容器）。
     * 新增依赖列表页的用例时先在这里给页面配 id，别用 `.n-data-table` 这类结构选择器。
     */
    testId?: string

    /**
     * @extends
     * @description locale unique key, for this table fields
     * @example 'locale' / 'lang'
     */
    localeUniqueKey?: string

    /**
     * @extends
     * @description api table auth controll
     */
    auths?: Auths

    /**
     * @extends
     * @description api relative props
     */
    apiProps?: {
      /**
       * @description before request hook, you can change the request params here or do some request
       * @retrurn BaseListParams<T>
       */
      onBeforeRequest?: (params: T) => Promise<T>

      /**
       * @description list api, need to follow response structure
       * @retrurn BaseListResponse<T>
       */
      listApi?: (params: BaseListParams<T>) => Promise<BaseListResponse<T>>

      /**
       * @description delete api, need to follow response structure
       * @retrurn T
       */
      deleteApi?: (id: StringOrNumber) => Promise<T>

      /**
       * @description delete many api, need to follow response structure
       * @retrurn T[]
       */
      deleteManyApi?: (ids: string) => Promise<T[]>
    }

    /**
     * @extends
     * @description query form props
     */
    queryFormProps?: WForm.Props<T>

    /**
     * @extends
     * @description header left built in actions
     */
    headerLeftBuiltInActions?: {
      _builtInType?: WTable.HeaderLeftBulitInActionType

      /**
       * @description click event, do not use buttonProps.onClick
       */
      onPresetClick?: () => void

      /**
       * E2E 稳定选择器，落在表头内置操作按钮上（如权限可见性用例的新增/批量删除）。
       */
      testId?: string
    }[]

    /**
     * @extends
     * @description header left extra actions
     */
    headerLeftExtraActions?: ICompUIButtonProps[]

    /**
     * @extends
     * @description polling milliseconds
     */
    polling?: number

    /**
     * @extends
     * @description column setting, show column setting
     * @default true
     */
    columnSetting?: boolean
  }

  /**
   * @description Table context
   */
  interface Context<T> {
    tableRef: Ref<Inst.NDataTableInst | null>
    tableColumns: Ref<Column<T>[]>
    tableEvent: ShortEmits<Emits<T>>
    tablePropsCtx: IHooksUseProps<Props<T>>

    apiListParams: Ref<IWalnutTableListState<T>>
    onApiList: () => Promise<void>
    onApiQuery: WForm.onFinishFormLoadingCallback
    onApiReset: WForm.onFinishFormLoadingCallback

    checkedRowKeys: Ref<StringOrNumber[]>
  }

  /**
   * @description Table Emits
   */
  interface Emits<T> {
    hook: [inst: Inst.WTableInst<T>]
  }

  /**
   * @description Table Column
   */
  type Column<T> = (
    | ExtendType.Action<T>
    | ExtendType.Icon<T>
    | ExtendType.Link<T>
    | ExtendType.Dictionary<T>
    | ExtendType.Tag<T>
    | ExtendType.Index<T>
  ) &
    (
      | Partial<Omit<DataTableSelectionColumn<T>, 'sorter' | 'filter' | 'filterOptions'>>
      | Partial<Omit<DataTableExpandColumn<T>, 'sorter' | 'filter' | 'filterOptions'>>
    )

  namespace ExtendType {
    /**
     * @description action button basic extend prop
     */
    interface ActionButtonsBasic<T> {
      /**
       * @description custom show callback for action button
       */
      _disabled?: TableSyncFnCallback<T, boolean> | boolean

      /**
       * @description custom show callback for action button
       */
      _show?: TableSyncFnCallback<T, boolean> | boolean

      /**
       * @description button show in dropdown or outside
       */
      _dropdown?: boolean

      /**
       * E2E 稳定选择器，落在操作列的按钮上（同页多行会重复，用例按行作用域取）。
       * 放在顶层而不是 `buttonProps.testId`：内置按钮的 `buttonProps` 是整对象覆盖，会丢样式。
       */
      testId?: string
    }

    /**
     * @description action column buttons type
     */
    interface ActionButtons<T> extends ActionButtonsBasic<T>, ICompUIIconButtonProps {
      /**
       * @description builtIn button, support {ColumnActionType}; 页面自定义动作走
       * {ColumnCustomActionType}（由 `onPresetClick` 自行分发）
       */
      _builtInType: ColumnActionType | ColumnCustomActionType

      /**
       * @description click event, do not use buttonProps.onClick
       */
      onPresetClick?: TableFnCallback<T>
    }

    /**
     * @description base extend table column type
     */
    type BaseExtend<T, E> = Omit<DataTableBaseColumn<T>, 'type'> & {
      /**
       * @description extend type string
       */
      extendType?: E

      /**
       * @description column help message
       */
      titleHelpMessage?: string | boolean

      /**
       * @description Used for localed table column which do not need to locale with the whole table
       * TRUE when localeUniqueKey has value, specify FALSE when no need to locale the title or titleHelpMessage.
       */
      locale?: boolean

      /**
       * @description basic formatter（返回值直接作为单元格文本，`undefined` 表示空）
       */
      formatter?: TableSyncFnCallback<T, string | undefined>

      /**
       * @description raw title
       */
      _rawTitle?: string

      /**
       * @description internal show flag
       */
      _internalShow?: boolean
    }

    /**
     * @description preset index column, default is used for api table with pageNum and pageSize
     */
    type Index<T = Recordable> = BaseExtend<T, 'index'>

    /**
     * @description preset icon column, use `WIcon`by default
     */
    type Icon<T = Recordable> = BaseExtend<T, 'icon'> & {
      extendIconName: string
    }

    /**
     * @description preset link column, used for a link redirect
     */
    type Link<T = Recordable> = BaseExtend<T, 'link'> & {
      onClick?: TableFnCallback<T>
    }

    /**
     * @description preset dictionay column, must provide `dictType`
     * Also support a tag display, pass `tagProps` to show `n-tag` properly
     */
    type Dictionary<T = Recordable> = BaseExtend<T, 'dict'> & {
      dictType: string
      tagProps?: TableSyncFnCallback<T, TagProps>

      // set this true means use `dict.name` as table column label
      useDictNameAsTitle?: boolean
    }

    /**
     * @description normal tag render, provide a tagProps to config
     */
    type Tag<T = Recordable> = BaseExtend<T, 'tag'> & {
      tagProps?: TableSyncFnCallback<T, TagProps>
    }

    /**
     * @description preset acion column, default includes three buttons: read / delete
     */
    type Action<T = Recordable> = BaseExtend<T, 'action'> & {
      /**
       * @description built in action buttons
       */
      columnBuiltInActions: ActionButtons<T>[]

      /**
       * @description extra action buttons
       */
      columnExtraActions?: ActionButtons<T>[]
    }
  }
}
