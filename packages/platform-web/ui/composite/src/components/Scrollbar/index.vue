<script lang="ts" setup>
import type { Recordable } from 'easy-fns-ts'
import type { ScrollbarInst } from 'naive-ui'
import type { ICompExtraScrollbarInst, ICompExtraScrollbarProps } from './types'
import { useElementHover, useEventListener } from '@vueuse/core'
import { useUiReducedMotion } from '@walnut/ui/accessibility'
import { NScrollbar } from 'naive-ui'
import { computed, onMounted, useTemplateRef } from 'vue'

defineOptions({
  name: 'WCompExtraScrollbar',
})

const {
  height = '0',
  width = '100%',
  behavior = 'smooth',
  scrollbar = true,
  xScrollable = false,
  hijackXScrollbar = true,
  xStep = 250,
} = defineProps<ICompExtraScrollbarProps>()

const emits = defineEmits<{ scroll: [] }>()
const value = defineModel<number>('value', { default: 0 })

/**
 * reducedMotion 走 UI 无障碍座位（UI 层级架构计划 §3.2 第 1 条）：
 *
 * 原实现读宿主的 `user-preference` store。composite 不能依赖 `@/store`，但直接读
 * `prefers-reduced-motion` 媒体查询又会与宿主应用内偏好脱钩（用户保存的
 * `accessibility.reducedMotion` 不写回媒体查询）。现在由宿主 provide
 * `UI_ACCESSIBILITY_SEAT`，这里用 `useUiReducedMotion()` 取值，与 tabs / ECharts / CSS
 * 同一口径；未 provide 时该座位回退到媒体查询，第二个消费方仍可独立运行。
 */
const isReducedMotion = useUiReducedMotion()

const getBehavior = computed(() => (isReducedMotion.value ? 'instant' : behavior))

const wrapperRef = useTemplateRef<HTMLDivElement>('wrapperRef')
const scrollRef = useTemplateRef<ScrollbarInst & { scrollbarInstRef: Recordable }>('scrollRef')
const isHovered = useElementHover(wrapperRef)

function onScroll(e: Event) {
  value.value = Number(
    (e.target as HTMLElement)[xScrollable ? 'scrollLeft' : 'scrollTop'].toFixed(2),
  )

  emits('scroll')
}

function onInitXScrollHijack() {
  if (!xScrollable) return

  if (!hijackXScrollbar) return

  useEventListener(wrapperRef, 'wheel', (e: WheelEvent) => {
    if (!isHovered.value) return

    e.preventDefault()

    const node = scrollRef.value?.scrollbarInstRef?.containerRef

    if (e.deltaY > 0) {
      scrollRef.value!.scrollTo({
        left: node.scrollLeft + xStep,
        behavior: 'instant',
      })
    } else {
      scrollRef.value!.scrollTo({
        left: node.scrollLeft - xStep,
        behavior: 'instant',
      })
    }

    onScroll(e)
  })
}

function onInitScrollbar() {
  if (!scrollbar) {
    const target = wrapperRef.value?.querySelector(
      `.w-scrollbar-rail--${xScrollable ? 'vertical' : 'horizontal'}`,
    ) as HTMLElement

    if (target) {
      target.style.display = 'none'
    }
  }
}

defineExpose<ICompExtraScrollbarInst>({
  scrollTo: (opt) => {
    scrollRef.value!.scrollTo({
      ...(opt as object),
      behavior: getBehavior.value,
    })
  },

  scrollToStart: () => {
    scrollRef.value!.scrollTo({
      top: 0,
      behavior: getBehavior.value,
    })
  },

  scrollToEnd: () => {
    const target = scrollRef.value!.scrollbarInstRef.containerRef

    scrollRef.value!.scrollTo(
      xScrollable
        ? {
            left: target?.scrollWidth,
            behavior: getBehavior.value,
          }
        : {
            top: target?.scrollHeight,
            behavior: getBehavior.value,
          },
    )
  },

  scrollToIndex: (index) => {
    if (index < 0) return

    // TODO optimise below
    const node =
      scrollRef.value?.scrollbarInstRef?.containerRef?.children[0]?.children[index] ??
      scrollRef.value?.scrollbarInstRef?.containerRef?.children[0]?.children[0]?.children[index]

    scrollRef.value!.scrollTo(
      xScrollable
        ? {
            left: node.offsetLeft,
            behavior: getBehavior.value,
          }
        : {
            top: node.offsetTop,
            behavior: getBehavior.value,
          },
    )
  },

  getIsOverflow: () => {
    if (xScrollable) {
      return (
        scrollRef.value!.scrollbarInstRef.containerRef.scrollWidth >
        scrollRef.value!.scrollbarInstRef.containerRef.clientWidth
      )
    } else {
      return (
        scrollRef.value!.scrollbarInstRef.containerRef.scrollHeight >
        scrollRef.value!.scrollbarInstRef.containerRef.clientHeight
      )
    }
  },
})

onMounted(() => {
  onInitXScrollHijack()
  onInitScrollbar()
})
</script>

<template>
  <div ref="wrapperRef" class="h-full w-full">
    <NScrollbar
      ref="scrollRef"
      :container-style="{
        height,
        width,
      }"
      :x-scrollable="xScrollable"
      @scroll="onScroll"
    >
      <slot />
    </NScrollbar>
  </div>
</template>
