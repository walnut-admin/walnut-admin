<script lang="ts" setup>
import type { ICompUIButtonGroupProps } from './types'
import WButton from '@walnut/ui/components/Button/index'
import { NButtonGroup } from 'naive-ui'

defineOptions({
  name: 'WCompUIButtonGroup',
})

defineProps<ICompUIButtonGroupProps>()
</script>

<template>
  <NButtonGroup>
    <WButton v-for="(item, index) in groups" :key="index" v-bind="item" />
  </NButtonGroup>
</template>
