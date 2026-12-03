<script lang="ts" setup>
import type { SelectProps } from 'naive-ui'
import { transitionNames } from '@walnut/ui-motion/const/transition'
import { ref } from 'vue'
import WSelect from '../Select/index.vue'

type SelectMixedOption = NonNullable<SelectProps['options']>[number]

defineOptions({
  name: 'WCompExtraTransitionSelect',
})

const value = defineModel<string | null>('value')

function getChildren(group: string) {
  return Object.entries(transitionNames)
    .map(([key, value]) => ({
      value,
      label: key,
    }))
    .filter((i) => i.value.startsWith(group))
}

const options = ref<SelectMixedOption[]>(
  ['fade', 'zoom', 'bounce', 'rotate', 'slide', 'back', 'flip'].map((group) => ({
    type: 'group',
    label: group,
    key: `group-${group}`,
    children: getChildren(group),
  })),
)
</script>

<template>
  <WSelect v-model:value="value!" :options="options" filterable />
</template>
