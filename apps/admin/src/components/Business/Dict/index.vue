<script lang="ts" setup>
import type { ICompBusinessDictProps } from './types'
import WDict from '@walnut/ui-composite/components/Dict/index'
import { onBeforeMount } from 'vue'
import { useDict } from '@/hooks/core/useDict'

defineOptions({
  name: 'WCompBusinessDict',
})

const { renderType = 'select', dictType, componentProps } = defineProps<ICompBusinessDictProps>()

const dictValue = defineModel<any>('value', { required: true })

/**
 * 宿主薄壳：字典的拉取 / 缓存是 admin 的宿主能力（`@/api` + 模块级 Map），
 * select / checkbox / radio 的渲染契约已下沉到 `@walnut/ui-composite` 的 `Dict`。
 * 保留本目录与 `WDict` 解析名，`componentMap` 的 `Business:Dict` 与 9 页 schema 零改动。
 */
const { loading, execDict, dictData } = useDict(dictType)

async function onInit() {
  if (!dictType) {
    console.warn('WDict', 'need to provide `dictType` prop')
    return
  }
  await execDict()
}

onBeforeMount(onInit)
</script>

<template>
  <WDict
    v-model:value="dictValue"
    :dict-type="dictType"
    :render-type="renderType"
    :options="dictData?.dictData"
    :component-props="componentProps"
    :loading="loading"
  />
</template>
