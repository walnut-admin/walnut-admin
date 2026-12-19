<script lang="ts" setup>
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { useTemplateRef } from 'vue'
import WAccountSettingsTabSecurityTab3Device from './device.vue'
import WMeTabSecurityTab3Session from './session.vue'

defineOptions({
  name: 'WMeTabSecurityTab3',
  defaultView: false,
})

const deviceModal = useTemplateRef('deviceModal')
const sessionModal = useTemplateRef('sessionModal')

// n-button 直接调用 onClick prop（`call(onClick, e)`）⇒ 用错误边界接住 rejection
const onOpenDevice = withErrorBoundary('onOpenDevice', async () => {
  await deviceModal.value?.onOpen()
})

const onOpenSessions = withErrorBoundary('onOpenSessions', async () => {
  await sessionModal.value?.onOpen()
})
</script>

<template>
  <n-list hoverable clickable>
    <n-list-item>
      <template #prefix>
        <WIconButton :icon-props="{ icon: 'mdi:devices' }" :button-props="{ type: 'primary' }" />
      </template>
      <template #suffix>
        <n-button type="primary" size="small" @click="onOpenDevice">
          {{ $t('app.base.set') }}
        </n-button>
      </template>
      <n-thing
        :title="$t('app.security.device')"
        :description="$t('app.security.device.desc')"
        description-class="text-sm text-gray-400"
      />
      <WAccountSettingsTabSecurityTab3Device ref="deviceModal" />
    </n-list-item>

    <n-list-item>
      <template #prefix>
        <WIconButton
          :icon-props="{ icon: 'simple-icons:session' }"
          :button-props="{ type: 'primary' }"
        />
      </template>
      <template #suffix>
        <n-button type="primary" size="small" @click="onOpenSessions">
          {{ $t('app.base.set') }}
        </n-button>
      </template>
      <n-thing
        :title="$t('app.security.sessionStrategy')"
        :description="$t('app.security.sessionStrategy.desc')"
        description-class="text-sm text-gray-400"
      />
      <WMeTabSecurityTab3Session ref="sessionModal" />
    </n-list-item>
  </n-list>
</template>
