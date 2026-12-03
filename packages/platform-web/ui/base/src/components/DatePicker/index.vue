<script lang="ts" setup>
import type { ICompUIDatePickerProps } from './types'
import { NDatePicker } from 'naive-ui'

defineOptions({
  name: 'WCompUIDatePicker',
})

defineProps<ICompUIDatePickerProps>()
</script>

<template>
  <NDatePicker />
</template>
