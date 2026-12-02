<script lang="ts" setup>
import type { ICompUICheckboxProps } from './types'
import { NCheckbox, NCheckboxGroup, NSpace } from 'naive-ui'

defineOptions({
  name: 'WCompUICheckbox',
})

defineProps<ICompUICheckboxProps>()
</script>

<template>
  <NCheckboxGroup>
    <NSpace>
      <NCheckbox v-for="item in options" :key="item.value" v-bind="item">
        {{ item.label }}
      </NCheckbox>
    </NSpace>
  </NCheckboxGroup>
</template>
