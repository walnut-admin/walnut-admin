<script lang="ts" setup>
import type { ICompExtraArrowProps } from './types'
import { computed } from 'vue'
import WIcon from '../Icon/index.vue'

defineOptions({
  name: 'WCompExtraArrow',
})

const props = withDefaults(defineProps<ICompExtraArrowProps>(), {
  icon: 'ant-design:down-outlined',
})

const getClass = computed(() => {
  if (typeof props.active === 'boolean') {
    return [
      'w-arrow',
      {
        'w-arrow--active': props.active,
        right: props.right,
        left: props.left,
      },
    ]
  }

  return 'u-none'
})
</script>

<template>
  <WIcon :icon="icon" width="16" :class="getClass" />
</template>

<style scoped>
.w-arrow {
  display: inline-block;
  transform: rotate(0deg);
  transform-origin: center center;
  transition: all 0.3s ease 0.1s;
  cursor: pointer;
}

.w-arrow--active {
  transform: rotate(180deg);
}

.w-arrow.right {
  transform: rotate(-90deg);
}

.w-arrow.right.w-arrow--active {
  transform: rotate(90deg);
}

.w-arrow.left {
  transform: rotate(90deg);
}

.w-arrow.left.w-arrow--active {
  transform: rotate(-90deg);
}
</style>
