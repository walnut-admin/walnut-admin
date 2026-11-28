<script lang="ts" setup>
import type { EChartsType } from 'echarts/core'
import type { ICompVendorEChartsProps } from './types'
import { tryOnMounted, tryOnUnmounted, useEventListener } from '@vueuse/core'
import { genString } from 'easy-fns-ts'
import { clone } from 'lodash-es'
import { computed, onActivated, onDeactivated, ref, shallowRef, watch } from 'vue'
import { isDark } from '@/hooks/app/useAppDark'
import { useAppStoreLocale } from '@/store/modules/app/app-locale'
import { useAppStoreUserPreference } from '@/store/modules/user/user-preference'
import echarts from './on-demand'

defineOptions({
  name: 'WCompVendorECharts',
})

const props = withDefaults(defineProps<ICompVendorEChartsProps>(), {
  height: '400px',
  width: '100%',
})

const chartId = ref(`echarts-${genString(8)}`)
// third party libs should use shallowRef !!!
// 类型用 `echarts/core` 的 `EChartsType`，**不要**用全局 UMD 命名空间里的 `echarts.ECharts`：
// 本工程装的是 ESM 的 `echarts/core`（见 `on-demand.ts`），两边是**互不兼容的两套类型身份**
// （各有一套私有 `_setting`）。混用只会得到一句看起来毫不相干的 TS2322。
const chartInst = shallowRef<EChartsType>()

const appStoreLocale = useAppStoreLocale()
const userStorePreference = useAppStoreUserPreference()

const getSkinName = computed(() => (isDark.value ? 'dark' : undefined))

const getLangName = computed(() => {
  const [lang = ''] = appStoreLocale.getLocale.split('_')
  return lang.toUpperCase()
})

useEventListener('resize', () => {
  chartInst.value?.resize()
})

function onDispose() {
  if (chartInst.value) {
    chartInst.value.dispose()
    chartInst.value = undefined
  }
}

function onInit() {
  onDispose()

  const target = document.getElementById(chartId.value)!

  if (!target) return

  // 直接 import 按需版（`on-demand.ts` 已经 `echarts.use(...)` 注册过用到的图表），
  // 不再走 `window.echarts` 那个隐式全局 —— 理由见 on-demand.ts 里的注释。
  const chart = echarts.init(target, getSkinName.value, {
    locale: getLangName.value,
  })

  chartInst.value = chart

  const options = clone(props.option)

  chartInst.value!.setOption(
    isDark.value
      ? Object.assign(options, {
          backgroundColor: 'transparent',
          animation: !userStorePreference.getReducedMotion,
        })
      : Object.assign(options, {
          animation: !userStorePreference.getReducedMotion,
        }),
  )
}

watch(() => [getSkinName, getLangName, props.option], onInit, {
  deep: true,
  flush: 'post',
})

tryOnMounted(onInit)

tryOnUnmounted(onDispose)

onActivated(onInit)

onDeactivated(onDispose)
</script>

<template>
  <div :id="chartId" :style="{ width, height }" />
</template>
