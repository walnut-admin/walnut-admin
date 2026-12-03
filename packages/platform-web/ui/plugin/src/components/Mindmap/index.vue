<script lang="ts" setup>
import type { MindElixirData, Options } from 'mind-elixir'
import type { CSSProperties } from 'vue'
import { useUiDarkMode } from '@walnut/ui/theme'
import { genString } from 'easy-fns-ts'
import MindElixir from 'mind-elixir'
import { onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'

defineOptions({
  name: 'WCompVendorMindmap',
})

const { data, options } = defineProps<{
  options: Omit<Options, 'el'>
  data: MindElixirData
  style: CSSProperties
}>()

// 暗色主题走宿主座位（`@walnut/ui/theme`）：包内不再 import admin 的 useAppDark
const isDark = useUiDarkMode()

const mindmapId = ref(`mindmap-${genString(8)}`)

// mind-elixir 6 取消了 `MindElixirInstance` 类型导出：默认导出就是类本身，
// 实例类型直接用类名（同名空间，`new MindElixir()` 仍取默认导入的值）。
const mindmapRef = shallowRef<MindElixir>()

watch(
  () => isDark.value,
  (v) => {
    if (v) {
      mindmapRef.value?.changeTheme(MindElixir.DARK_THEME)
    } else {
      mindmapRef.value?.changeTheme(MindElixir.THEME)
    }
  },
)

onMounted(() => {
  mindmapRef.value = new MindElixir({
    el: `#${mindmapId.value}`,
    ...options,
  })
  mindmapRef.value.init(data)
})

onUnmounted(() => {
  mindmapRef.value?.destroy()
})
</script>

<template>
  <div :id="mindmapId" :style="style" />
</template>
