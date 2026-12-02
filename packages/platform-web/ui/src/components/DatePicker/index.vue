<script lang="ts" setup>
import type { ICompUIDatePickerProps } from './types'

defineOptions({
  name: 'WCompUIDatePicker',
})

defineProps<ICompUIDatePickerProps>()
</script>

<template>
  <n-date-picker />
</template>
