<script lang="ts" setup>
import { useNow } from '@vueuse/core'
import { useSharedBattery } from '@walnut/client/hooks/vueuse/useBattery'
import { computed } from 'vue'
import Network from './components/Network.vue'
import UnlockPanel from './components/UnlockPanel.vue'

const { level, charging } = useSharedBattery()
const now = useNow()
const getPercentLevel = computed(() => level.value * 100)

const randomInt = (min: number, max: number) => Math.floor(Math.random() * (max - min + 1)) + min

/**
 * 原 sass 的 `@for 0..15` + `math.random()` 在构建期生成随机值；改为挂载时生成一次。
 * 值域与原实现一致：宽度 16–30px、left 16–85px、时长 4–9s、负延迟 0.001–5s。
 */
const bubbles = Array.from({ length: 15 }, () => {
  const size = randomInt(16, 30)
  return {
    '--bubble-width': `${size}px`,
    '--bubble-left': `${randomInt(16, 85)}px`,
    '--bubble-duration': `${randomInt(4, 9)}s`,
    '--bubble-delay': `-${(0.001 + Math.random() * 4.999).toFixed(3)}s`,
  }
})
</script>

<template>
  <div class="relative m-auto h-full w-full overflow-hidden">
    <UnlockPanel />

    <div class="absolute left-1/2 top-16 z-20 -translate-x-1/2">
      <div class="flex flex-col items-center gap-y-8">
        <n-time :time="now" format="yyyy/MM/dd" class="text-2xl tracking-wide" />
        <n-time :time="now" format="kk:mm" class="text-8xl tracking-wide" />
      </div>
    </div>

    <div class="absolute bottom-4 right-4 z-20">
      <Network />
    </div>

    <div class="abs-center z-10 text-3xl">{{ getPercentLevel }}%</div>

    <div
      class="h-full w-full animate-hue-rotate overflow-hidden bg-bodyColor contrast-[10] hue-rotate-0"
    >
      <div
        class="relative box-border h-full w-full blur-[8px]"
        w:after="content-empty absolute top-1/2 left-1/2 -translate-1/2 w-[200px] h-[200px] rounded-[42%_38%_62%_49%/45%] bg-[#00ff6f] animate-wave-circle"
        w:before="content-empty absolute top-1/2 left-1/2 -translate-1/2 w-175px h-175px rounded-[50%]  z-10"
      />
      <ul
        class="g-bubbles absolute bottom-0 left-1/2 h-[40px] w-[100px] rounded-[100px_100px_0_0] bg-[#00ff6f] blur-[5px] -translate-x-1/2"
      >
        <template v-if="charging">
          <li
            v-for="(bubble, index) in bubbles"
            :key="index"
            class="absolute list-none rounded-[50%] bg-[#00ff6f]"
            :style="bubble"
          />
        </template>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.g-bubbles li {
  left: var(--bubble-left);
  top: 50%;
  transform: translate(-50%, -50%);
  width: var(--bubble-width);
  height: var(--bubble-width);
  animation: moveToTop var(--bubble-duration) ease-in-out var(--bubble-delay) infinite;
}

@keyframes moveToTop {
  90% {
    opacity: 1;
  }

  100% {
    opacity: 0.1;
    transform: translate(-50%, calc(0vh - 50vh + 100px));
  }
}
</style>
