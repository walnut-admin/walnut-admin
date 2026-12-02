<script lang="ts" setup>
import type { ICompExtraTitleProps } from './types'
import { NH4 } from 'naive-ui'
import WMessage from '../Message/index.vue'

defineOptions({
  name: 'WCompExtraTitle',
})

defineProps<ICompExtraTitleProps>()
</script>

<template>
  <NH4 class="m-0 hstack items-center">
    <span class="mr-1"><slot /></span>
    <WMessage v-if="helpMessage" :msg="helpMessage" />
  </NH4>
</template>
