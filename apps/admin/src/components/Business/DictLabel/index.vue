<script lang="ts" setup>
import type { ICompBusinessDictLabelProps } from './types'
import WDictLabel from '@walnut/ui-composite/components/DictLabel/index'
import { NSpin } from 'naive-ui'
import { onBeforeMount } from 'vue'
import { useDict } from '@/hooks/core/useDict'

defineOptions({
  name: 'WCompBusinessDictLabel',
})

const { dictType, dictValue } = defineProps<ICompBusinessDictLabelProps>()

/**
 * 宿主薄壳：字典的拉取 / 缓存是 admin 的宿主能力（`@/api` + 模块级 Map），
 * 展示契约已下沉到 `@walnut/ui-composite` 的 `DictLabel`（只收 `options` / `dictValue`）。
 * 保留本目录与 `WDictLabel` 解析名，Table / Descriptions 的宿主消费面零改动。
 */
const { loading, execDict, dictData } = useDict(dictType)

async function onInit() {
  if (!dictType) {
    console.warn('WDictLabel', 'need to provide `dictType` prop')
    return
  }
  await execDict()
}

onBeforeMount(onInit)
</script>

<template>
  <NSpin :show="loading" :content-style="{ width: '100% !important' }">
    <WDictLabel :options="dictData?.dictData" :dict-value="dictValue" />
  </NSpin>
</template>
