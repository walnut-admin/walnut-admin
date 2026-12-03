<script lang="ts" setup>
import type { IAppNotAuthorizedProps } from './types'
import { useUiT } from '@walnut/ui/i18n'
import { NResult } from 'naive-ui'

defineOptions({
  name: 'AppNotAuthorized',
})

defineProps<IAppNotAuthorizedProps>()

const t = useUiT()
</script>

<template>
  <div
    class="flex items-center justify-center"
    :style="{ height: presetHeight, width: presetWidth }"
  >
    <NResult
      status="403"
      :title="t('app.authorize.tip.title', undefined, 'Unauthorized')"
      :description="t('app.authorize.tip.desc', undefined, 'Please contact the administrator')"
    />
  </div>
</template>
