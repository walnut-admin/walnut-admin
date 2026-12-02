<script lang="ts" setup>
import type { CascaderOption } from 'naive-ui'
import type { ICompUIAreaCascaderProps } from './types'
import { NCascader } from 'naive-ui'
import { onBeforeMount, ref } from 'vue'

defineOptions({
  name: 'WCompBusinessAreaCascader',
})

const {
  depth = 4,
  showPath = true,
  multiple = false,
  loadRoot,
  loadChildren,
  loadFeedback,
} = defineProps<ICompUIAreaCascaderProps>()

const value = defineModel<string | string[] | null>('value', { required: true })

const options = ref<CascaderOption[]>([])

async function onLoad(option: CascaderOption) {
  const res = await loadChildren(option.code as string)
  option.children = res.map((i) => ({
    ...i,
    depth: (option.depth as number) + 1,
    isLeaf: (option.depth as number) + 1 === depth,
  }))
}

async function onInit() {
  // 顶层树的根标识（admin 的 area service 缺省根为 '0'）由宿主在 loadRoot 里绑定
  const res = await loadRoot()
  options.value = res.map((i) => ({
    ...i,
    isLeaf: depth === 0,
    depth: 0,
  }))
}

async function onFeedback() {
  if (!value.value || value.value.length === 0) return

  // 单选 / 多选共用同一入口：单选包成单元素数组，服务端按 ',' 切分
  const codes = Array.isArray(value.value) ? value.value : [value.value]
  options.value = await loadFeedback(codes)
}

onBeforeMount(async () => {
  await onInit()
  await onFeedback()
})
</script>

<template>
  <NCascader
    v-model:value="value"
    :options="options"
    :show-path="showPath"
    :multiple="multiple"
    clearable
    label-field="name"
    value-field="code"
    remote
    max-tag-count="responsive"
    check-strategy="child"
    :on-load="onLoad"
  />
</template>
