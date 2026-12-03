<script lang="ts" setup>
import type { ICompUIInputNumberProps } from './types'
import { NInputNumber } from 'naive-ui'

defineOptions({
  name: 'WCompUIInputNumber',
})

defineProps<ICompUIInputNumberProps>()
</script>

<template>
  <NInputNumber>
    <template #suffix>
      <div v-if="suffix">
        {{ suffix }}
      </div>
      <slot v-else name="suffix" />
    </template>
  </NInputNumber>
</template>
