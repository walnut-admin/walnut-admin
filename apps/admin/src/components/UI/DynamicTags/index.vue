<script lang="ts" setup>
import type { ICompUIDynamicTagsProps } from './types'
import { NDynamicTags } from 'naive-ui'

defineOptions({
  name: 'WCompUIDynamicTags',
})

defineProps<ICompUIDynamicTagsProps>()
</script>

<template>
  <NDynamicTags />
</template>
