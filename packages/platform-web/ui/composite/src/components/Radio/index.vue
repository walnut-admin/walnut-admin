<script lang="ts" setup>
import type { ICompUIRadioProps } from './types'
import { NRadio, NRadioButton, NRadioGroup, NSpace } from 'naive-ui'

defineOptions({
  name: 'WCompUIRadio',
})

withDefaults(defineProps<ICompUIRadioProps>(), { button: false })
</script>

<template>
  <NRadioGroup>
    <template v-if="!button">
      <NSpace>
        <NRadio v-for="item in options" v-bind="item" :key="item.value as string">
          {{ item.label }}
        </NRadio>
      </NSpace>
    </template>
    <template v-else>
      <NRadioButton v-for="item in options" v-bind="item" :key="item.value as string">
        {{ item.label }}
      </NRadioButton>
    </template>
  </NRadioGroup>
</template>
