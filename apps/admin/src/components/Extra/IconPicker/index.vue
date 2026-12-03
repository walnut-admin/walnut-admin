<script lang="ts" setup>
import WIconPicker from '@walnut/ui-composite/components/IconPicker/index'
import iconList from 'virtual:icon/list'
import iconSet from 'virtual:icon/set'

defineOptions({ name: 'WCompExtraIconPickerHost', inheritAttrs: false })

defineProps<{ preset?: 'input' | 'icon' }>()

const value = defineModel<string>('value')
</script>

<template>
  <WIconPicker
    v-model:value="value"
    :icons="iconList"
    :sets="iconSet"
    :preset="preset"
    v-bind="$attrs"
  />
</template>
