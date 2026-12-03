<script lang="ts" setup>
import type { ICompExtraDemoCardProps } from './types'
import WTitle from '@walnut/ui/components/Title/index'
import WCard from '../Card/index.vue'

defineOptions({
  name: 'WCompExtraDemoCard',
})

defineProps<ICompExtraDemoCardProps>()
</script>

<template>
  <div>
    <WCard header-preset="collapse">
      <template #header>
        <WTitle :help-message="description">
          {{ title }}
        </WTitle>
      </template>
      <template #default>
        <slot />
      </template>
    </WCard>
  </div>
</template>
