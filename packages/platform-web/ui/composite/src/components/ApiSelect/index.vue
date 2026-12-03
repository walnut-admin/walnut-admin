<script lang="ts" setup>
import type {
  BaseListParams,
  BaseListResponse,
  IWalnutTableListState,
} from '@walnut/contract/pagination'
import type { TypedValueType } from '@walnut/hoc/valueCodec'
import type { OptionDataItem, Recordable, StringOrNumber } from 'easy-fns-ts'
import type { SelectProps } from 'naive-ui'
import type { PropType } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { useState } from '@walnut/client/hooks/core/useState'
import { DEFAULT_PAGE, DEFAULT_PAGE_SIZE } from '@walnut/contract/validation'
import { useUiMessage } from '@walnut/ui/message'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { toWalnutListParams } from '@walnut/utils/list-filters'
import { isFunction } from 'easy-fns-ts'
import { computed, onMounted, ref } from 'vue'
import WSelect from '../Select/index'

type SelectMixedOption = NonNullable<SelectProps['options']>[number]

// TODO rework
defineOptions({
  name: 'WApiSelect',
  inheritAttrs: false,
})

const props = defineProps({
  // 值语义与 Radio / Checkbox / Select 同源（`@walnut/hoc/valueCodec`）：`value` 的形态由
  // `valueType` / `multiple` / `valueSeparator` 决定。显式声明而不再 spread `WithValueProps`
  // —— `WithValue` HOC 已删除，这里是本组件自己的受控值契约。
  value: [String, Number, Boolean, Array] as PropType<
    string | number | boolean | string[] | number[] | boolean[]
  >,
  multiple: Boolean as PropType<boolean>,
  valueType: {
    type: String as PropType<TypedValueType>,
    default: 'string',
  },
  valueSeparator: String as PropType<string>,

  listFn: {
    type: Function as PropType<(data?: BaseListParams<any>) => Promise<BaseListResponse<any>>>,
    required: true,
  },
  readFn: {
    type: Function as PropType<(id: StringOrNumber) => any>,
    required: true,
  },

  valueField: String as PropType<string>,
  labelField: String as PropType<string>,
})

const emit = defineEmits(['update:value'])

const loading = ref(false)
const total = ref(0)
const options = ref<OptionDataItem[]>([])
const valueOptions = ref<OptionDataItem[]>([])

// P5：消息走 UI 层的 inject 座位（`@walnut/ui/message`），不再直连 admin 的 `useAppMessage`。
// 座位必须在 setup 顶层取（`inject` 只在 setup 内可用），监听器里只消费取到的座位。
const uiMessage = useUiMessage()

// 批次 4-A：界面态（query 是搜索关键字 bag）→ wire 由 toWalnutListParams 转换
const { stateRef: params, resetState } = useState<IWalnutTableListState<Recordable>>({
  page: { page: DEFAULT_PAGE, pageSize: DEFAULT_PAGE_SIZE },
  query: {},
  sort: [],
})

const getOptions = computed(() => valueOptions.value.concat(options.value))

function onGetOptionItem(i: any) {
  return {
    value: i[props.valueField ?? 'value'],
    label: i[props.labelField ?? 'label'],
  }
}

// WSelect 把监听器原样透传给 n-select，而 n-select 直接调用 onUpdateValue / onScroll 回调
//（`call(onScroll, e)`）⇒ 用错误边界接住 rejection
const onUpdateValue = withErrorBoundary(
  'onUpdateValue',
  async (val: StringOrNumber | StringOrNumber[]) => {
    emit('update:value', val)

    // empty value. reset to initial state and clean options
    if (!val || (val as StringOrNumber[]).length === 0) await onReset()

    // query is empty. reset to initial state
    if (Object.keys(params.value.query!).length !== 0) await onReset(false)
  },
)

const onScroll = withErrorBoundary('onScroll', async (e: Event) => {
  if (!e || !e.target) return

  // reach bottom
  // 注：`@ts-expect-error` 必须紧贴**出错那一行** —— oxfmt 会把长表达式换行，
  // 写在 `if (` 上方会让指令落空（格式化后实测：TS2578 + TS2339）。
  if (
    // @ts-expect-error need to rework
    (e.target as ParentNode).firstElementChild.offsetHeight! ===
    (e.target as HTMLElement).scrollTop + (e.target as HTMLElement)?.offsetHeight
  ) {
    if (params.value.page!.page! * 10 >= total.value) {
      uiMessage.info?.('The End of the World')
      return
    }

    params.value.page!.page! += 1
    await onApiSelectList()
  }
})

async function onApiSelectList(filter = false) {
  loading.value = true

  try {
    const res = await props.listFn(toWalnutListParams(params.value))

    total.value = res.total

    if (!filter) {
      options.value = options.value.concat(
        res.data
          .filter((i) => !valueOptions.value.map((i) => i.value).includes(onGetOptionItem(i).value))
          .map(onGetOptionItem),
      )
    } else {
      valueOptions.value = valueOptions.value.concat(res.data.map(onGetOptionItem))
    }

    loading.value = false
  } finally {
    loading.value = false
  }
}

async function onSearch(query: string) {
  params.value.page!.page = 1
  options.value.length = 0
  if (!props.multiple) valueOptions.value.length = 0

  params.value.query![props.labelField ?? 'label'] = query
  await onApiSelectList(true)
}

const onDebounceSearch = useDebounceFn(onSearch, 500)

async function onReset(cleanOptions = true) {
  if (cleanOptions) {
    options.value.length = 0
    valueOptions.value.length = 0
  }
  resetState()
  await onApiSelectList()
}

async function onFeedback() {
  if (props.multiple) {
    if (props.valueSeparator) {
      for (const item of (props.value as string).split(props.valueSeparator) as StringOrNumber[]) {
        const isExisted = options.value.some((i) => i.value === item)

        if (!isExisted) {
          const res = await props.readFn(item)
          valueOptions.value = valueOptions.value.concat(onGetOptionItem(res))
        }
      }
    } else {
      for (const item of props.value as StringOrNumber[]) {
        const isExisted = options.value.some((i) => i.value === item)

        if (!isExisted) {
          const res = await props.readFn(item)
          valueOptions.value = valueOptions.value.concat(onGetOptionItem(res))
        }
      }
    }
  } else {
    const isExisted = options.value.some((i) => i.value === props.value)

    if (!isExisted) {
      const res = await props.readFn(props.value as StringOrNumber)
      valueOptions.value.push(onGetOptionItem(res))
    }
  }
}

onMounted(async () => {
  if (isFunction(props.listFn)) await onApiSelectList()

  if (props.value) await onFeedback()
})
</script>

<template>
  <WSelect
    :value="value as any"
    :options="getOptions as SelectMixedOption[]"
    :multiple="multiple"
    :value-type="valueType"
    :value-separator="valueSeparator"
    remote
    clearable
    filterable
    :loading="loading"
    @update:value="onUpdateValue"
    @scroll="onScroll"
    @search="onDebounceSearch"
  />
</template>
