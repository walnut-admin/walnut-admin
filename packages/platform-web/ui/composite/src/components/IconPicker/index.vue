<script lang="ts" setup>
import type { InputInst } from 'naive-ui'
import type { ICompIconPickerProps } from './types'
import { watchThrottled } from '@vueuse/core'
import WIcon from '@walnut/ui/components/Icon/index'
import WInput from '@walnut/ui/components/Input/index'
import { useUiFormItem } from '@walnut/ui/form-item'
import { useUiT } from '@walnut/ui/i18n'
import { NEmpty, NFormItem, NInput, NPagination, NSpin, NTabPane, NTabs } from 'naive-ui'
import { computed, nextTick, onBeforeMount, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import WModal from '../Modal/index.vue'

defineOptions({
  name: 'WCompExtraIconPicker',
})

const props = withDefaults(defineProps<ICompIconPickerProps>(), {
  pageSize: 50,
  preset: 'input',
  // Boolean prop 缺省会被 Vue 转成 false（挡住表单项的 disabled 继承），显式声明 undefined
  status: undefined,
  disabled: undefined,
  size: undefined,
})

const t = useUiT()

// 不要用 naive 的 useFormItem：它会 provide(null) 截断 disabled / status / size 的继承。
// 座位只补「赋值后触发校验」，继承交给 naive 自己处理。
const formItem = useUiFormItem()

const ALL = 'All'

const value = defineModel<string>('value', {})

const rootInputRef = useTemplateRef<InputInst>('rootInputRef')

const page = ref(1)
const show = ref(false)
const filters = ref('')
const loading = ref(false)
const currentTab = ref(ALL)
const currentIcon = ref<string>()

/** icons 里实际出现过的前缀（保持首次出现的顺序） */
const iconPrefixes = computed(
  () =>
    new Set(props.icons.map((i) => i.split(':')[0]).filter((prefix): prefix is string => !!prefix)),
)

/**
 * 生效的 tab 分组：宿主传了 `sets` 就按它的顺序取交集，否则从 icons 派生。
 * 没有任何图标的前缀不生成 tab（避免点进去是空列表的「幽灵分组」）。
 */
const getEffectiveSets = computed(() => {
  const candidates = props.sets?.length ? props.sets : [...iconPrefixes.value]
  return [...new Set(candidates)].filter((set) => iconPrefixes.value.has(set))
})

const getTabLists = computed(() => [ALL, ...getEffectiveSets.value])

const getIconListsWithTab = computed<string[]>(() =>
  props.icons.filter((i) =>
    currentTab.value === ALL ? true : i.startsWith(`${currentTab.value}:`),
  ),
)

const filteredIcons = computed(() =>
  getIconListsWithTab.value.filter((i) => i.includes(filters.value)),
)

// 本地分页：原实现走 `@walnut/client/browser/shared` 的分页 mock，迁包时一并收掉
const getLists = computed(() =>
  filteredIcons.value.slice((page.value - 1) * props.pageSize, page.value * props.pageSize),
)
const getTotal = computed(() => filteredIcons.value.length)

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

// 宿主重建图标清单（HMR / 换 sets）后当前 tab 可能已不存在 ⇒ 回落 ALL，页码归位
watch([() => props.icons, () => props.sets], () => {
  if (currentTab.value !== ALL && !getEffectiveSets.value.includes(currentTab.value)) {
    currentTab.value = ALL
  }

  onPageInit()
})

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

  // set currentTab：模型前缀不在生效分组里时回落 ALL（原实现会得到 undefined ⇒ 空列表）
  const prefix = value.value.split(':')[0] ?? ''
  currentTab.value = getEffectiveSets.value.includes(prefix) ? prefix : ALL

  // set current page：图标不在清单里时回到第 1 页（原实现会算出 0）
  const iconIndex = getIconListsWithTab.value.findIndex((item) => item === value.value)
  page.value = iconIndex < 0 ? 1 : Math.floor(iconIndex / props.pageSize) + 1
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
    :placeholder="t('comp.iconPicker.title', undefined, 'Choose your favorite Icon!')"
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
    :title="t('comp.iconPicker.title', undefined, 'Choose your favorite Icon!')"
    display-directive="show"
    :auto-focus="false"
    :default-button="false"
    :segmented="false"
    draggable
  >
    <NSpin :show="loading">
      <div class="relative vstack items-center justify-center">
        <!-- 弹窗内容经 Teleport 到 body，但组件树仍在当前表单项内：包一层无 path 的 NFormItem
             重建校验上下文，避免搜索框继承外层字段的 error status（只屏蔽 status，不产生校验） -->
        <NFormItem :show-feedback="false" :show-label="false" class="mb-3 mt-1 w-full">
          <NInput
            v-model:value="filters"
            size="small"
            clearable
            :placeholder="t('comp.iconPicker.ph', undefined, 'Search for the fav icon!')"
            class="w-full border-b-cool-gray-50"
            @change="onPageInit"
          />
        </NFormItem>

        <NTabs
          v-model:value="currentTab"
          type="line"
          size="small"
          animated
          @update:value="onPageInit"
        >
          <NTabPane v-for="i in getTabLists" :key="i" :name="i" :tab="i" />
        </NTabs>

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
              <NEmpty v-show="getLists.length === 0" />
            </div>
          </div>
        </div>

        <NPagination
          v-model:page="page"
          :page-size="pageSize"
          :item-count="getTotal"
          size="small"
          class="text-sm"
          :page-slot="9"
        >
          <template #suffix>
            <span class="whitespace-nowrap">
              {{ t('comp.pagination.total', { total: getTotal }, 'Total is {total}.') }}
            </span>
          </template>
        </NPagination>
      </div>
    </NSpin>
  </WModal>
</template>
