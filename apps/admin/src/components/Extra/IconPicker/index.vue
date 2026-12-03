<script lang="ts" setup>
import type { InputInst } from 'naive-ui'
import type { ICompExtraIconPickerProps } from './types'
import { watchThrottled } from '@vueuse/core'
import { mockListApi } from '@walnut/client/browser/shared'
import { useUiFormItem } from '@walnut/ui/form-item'
import iconList from 'virtual:icon/list'
import iconSet from 'virtual:icon/set'
import { computed, nextTick, onBeforeMount, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'

defineOptions({
  name: 'WCompExtraIconPicker',
})

withDefaults(defineProps<ICompExtraIconPickerProps>(), {
  preset: 'input',
  // Boolean prop 缺省会被 Vue 转成 false（挡住表单项的 disabled 继承），显式声明 undefined
  status: undefined,
  disabled: undefined,
  size: undefined,
})

// 不要用 naive 的 useFormItem：它会 provide(null) 截断 disabled / status / size 的继承。
// 座位只补「赋值后触发校验」，继承交给 naive 自己处理。
const formItem = useUiFormItem()

const ALL = 'All'

const value = defineModel<string>('value', {})

const rootInputRef = useTemplateRef<InputInst>('rootInputRef')

const page = ref(1)
const pageSize = ref(50)
const show = ref(false)
const filters = ref('')
const loading = ref(false)
const currentTab = ref(ALL)
const currentIcon = ref<string>()

const getTabLists = computed(() => [ALL, ...iconSet])

const getIconListsWithTab = computed<string[]>(() =>
  (iconList as string[]).filter((i) =>
    currentTab.value === ALL ? true : i.startsWith(currentTab.value),
  ),
)

const getResponse = computed(() => {
  const filtered = getIconListsWithTab.value.filter((i) => i.includes(filters.value))

  const mock = mockListApi(filtered)

  const res = mock({
    page: {
      page: page.value,
      pageSize: pageSize.value,
    },
  })

  return res
})

// tab change & search opertaions, need to set page to 1
const getLists = computed(() => getResponse.value.data)
const getTotal = computed(() => getResponse.value.total)

// use watch to fake the loading
watchThrottled(
  () => getLists.value,
  async () => {
    loading.value = true

    await nextTick()

    loading.value = false
  },
  {
    throttle: 750,
    deep: true,
  },
)

// filter input change
// immediate set page to 1
watch(
  () => filters.value,
  () => {
    page.value = 1
  },
  {
    immediate: true,
  },
)

// show change
// set filters to empty string
watch(
  () => show.value,
  () => {
    filters.value = ''
  },
  {
    immediate: true,
  },
)

function onOpenPopover() {
  onFeedback()

  show.value = true
}

function onChooseIcon(icon: string) {
  show.value = false

  value.value = icon

  // fix not trigger rule in form
  formItem?.triggerValidate('input')
}

function onClear(e: MouseEvent) {
  e.stopPropagation()
  onPageInit()
  value.value = ''

  // 清空同样要触发校验（必填字段清空后应立即标红）
  formItem?.triggerValidate('input')
}

function onMouseEnter(icon: string) {
  currentIcon.value = icon
}

function onMouseLeave() {
  currentIcon.value = value.value!
}

function onPageInit() {
  page.value = 1
}

function onFeedback() {
  if (!value.value) return

  // set currentIcon
  currentIcon.value = value.value

  // set currentTab
  currentTab.value = iconSet.find((i: string) => value.value?.startsWith(i))!

  // set current page
  const iconIndex = getIconListsWithTab.value.findIndex((item) => item === value.value)
  page.value = Math.floor(iconIndex / pageSize.value) + 1
}

onBeforeMount(() => {
  onFeedback()
})

// 复刻 naive useFormItem 的卸载清理：v-if 切换字段时，旧字段的错误态不应残留到新字段
onBeforeUnmount(() => {
  formItem?.restoreValidation()
})
</script>

<template>
  <WInput
    v-if="preset === 'input'"
    ref="rootInputRef"
    :value="value"
    :placeholder="$t('comp.iconPicker.title')"
    clearable
    readonly
    copiable
    :status="status"
    :disabled="disabled"
    :size="size"
    @click="onOpenPopover"
    @clear="onClear"
  >
    <template #prefix>
      <WIcon
        v-if="value"
        class="mr-2 h-auto cursor-pointer"
        :icon="value"
        width="24"
        @click.prevent.stop
      />
    </template>
  </WInput>

  <WIcon
    v-if="preset === 'icon'"
    class="mr-2 h-auto cursor-pointer"
    :icon="value!"
    width="24"
    @click="onOpenPopover"
  />

  <WModal
    v-model:show="show"
    preset="card"
    width="600px"
    :title="$t('comp.iconPicker.title')"
    display-directive="show"
    :auto-focus="false"
    :default-button="false"
    :segmented="false"
    draggable
  >
    <n-spin :show="loading">
      <div class="relative vstack items-center justify-center">
        <!-- 弹窗内容经 Teleport 到 body，但组件树仍在当前表单项内：包一层无 path 的 NFormItem
             重建校验上下文，避免搜索框继承外层字段的 error status（只屏蔽 status，不产生校验） -->
        <n-form-item :show-feedback="false" :show-label="false" class="mb-3 mt-1 w-full">
          <n-input
            v-model:value="filters"
            size="small"
            clearable
            :placeholder="$t('comp.iconPicker.ph')"
            class="w-full border-b-cool-gray-50"
            @change="onPageInit"
          />
        </n-form-item>

        <n-tabs
          v-model:value="currentTab"
          type="line"
          size="small"
          animated
          @update:value="onPageInit"
        >
          <n-tab-pane v-for="i in getTabLists" :key="i" :name="i" :tab="i" />
        </n-tabs>

        <div class="grid grid-cols-12 h-full w-full gap-2" @mouseleave="onMouseLeave">
          <div class="col-span-3 flex items-center justify-center">
            <WIcon
              :icon="currentIcon ?? 'ant-design:home-outlined'"
              height="96"
              class="drop-shadow-2xl"
            />
          </div>

          <div class="col-span-9 h-60">
            <div class="grid grid-cols-10 mt-4 gap-1">
              <div v-for="icon in getLists" :key="icon" :title="icon">
                <WIcon
                  :icon="icon"
                  width="32"
                  class="inline border-2 border-gray-700 rounded border-solid hover:cursor-pointer"
                  :class="[
                    {
                      'bg-light-blue-300': icon === value,
                      'hover:bg-warm-gray-300': icon !== value,
                    },
                  ]"
                  @click="onChooseIcon(icon)"
                  @mouseenter="onMouseEnter(icon)"
                />
              </div>
            </div>

            <div class="h-full flex items-center justify-center">
              <n-empty v-show="getLists.length === 0" />
            </div>
          </div>
        </div>

        <n-pagination
          v-model:page="page"
          :page-size="pageSize"
          :item-count="getTotal"
          size="small"
          class="text-sm"
          :page-slot="9"
        >
          <template #suffix>
            <span class="whitespace-nowrap">
              {{ $t('comp.pagination.total', { total: getTotal }) }}
            </span>
          </template>
        </n-pagination>
      </div>
    </n-spin>
  </WModal>
</template>
