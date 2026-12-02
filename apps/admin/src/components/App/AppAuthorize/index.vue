<script lang="ts" setup>
import type { IAppAuthorizeProps } from './types'
import { createOptimisticAsyncComponent } from '@walnut/hoc/optimisticAsyncComponent'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'

defineOptions({
  name: 'AppAuthorize',
})

withDefaults(defineProps<IAppAuthorizeProps>(), {
  preset: 'null',
})

const emits = defineEmits<{ success: [] }>()

const AppAuthorizeIPTC = createOptimisticAsyncComponent(() => import('./IPTC.vue'))
const AppNotAuthorized = createOptimisticAsyncComponent(
  () => import('@walnut/ui-composite/components/AppNotAuthorized/index'),
)

const userStorePermission = useAppStoreUserPermission()

function onSuccess() {
  emits('success')
}
</script>

<template>
  <AppAuthorizeIPTC
    v-if="preset === 'IPTC'"
    :value="value"
    :preset-height="presetHeight"
    :preset-width="presetWidth"
    @success="onSuccess"
  >
    <slot />
  </AppAuthorizeIPTC>
  <slot v-else-if="value && userStorePermission.hasPermission(value)" />
  <div v-else-if="preset === 'null'" />
  <AppNotAuthorized
    v-else-if="preset === 'tip'"
    :preset-height="presetHeight"
    :preset-width="presetWidth"
  />
</template>
