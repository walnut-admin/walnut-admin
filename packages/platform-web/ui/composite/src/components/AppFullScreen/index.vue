<script lang="ts" setup>
import type { WAppFullScreenProps } from './types'
import WIcon from '@walnut/ui/components/Icon/index'
import { useUiT } from '@walnut/ui/i18n'
import { NTooltip } from 'naive-ui'

defineOptions({
  name: 'AppFullScreen',
})

withDefaults(defineProps<WAppFullScreenProps>(), {
  size: '28',
})

const t = useUiT()
</script>

<template>
  <div>
    <NTooltip trigger="hover">
      <template #default>
        {{
          isFullscreen
            ? t('app.base.minimize', undefined, 'Minimize')
            : t('app.base.maximize', undefined, 'Maximize')
        }}
      </template>

      <template #trigger>
        <WIcon
          :icon="isFullscreen ? 'mdi:fullscreen-exit' : 'mdi:fullscreen'"
          :width="size"
          @click="clickEvent"
        />
      </template>
    </NTooltip>
  </div>
</template>
