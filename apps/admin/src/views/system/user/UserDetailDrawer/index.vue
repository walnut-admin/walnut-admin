<script lang="ts" setup>
import type { UserDetailField } from '../user-detail'
import WDrawer from '@walnut/ui-composite/components/Drawer/index'
import { computed } from 'vue'

defineOptions({
  name: 'WSystemUserDetailDrawer',
})

const props = withDefaults(
  defineProps<{
    show: boolean
    title: string
    fields: UserDetailField[]
    loading?: boolean
  }>(),
  {
    loading: false,
  },
)

const emit = defineEmits<{ 'update:show': [value: boolean] }>()

const showModel = computed({
  get: () => props.show,
  set: (value: boolean) => emit('update:show', value),
})
</script>

<template>
  <!-- 只读抽屉：没有表单 / 输入控件 / 提交回调；default-button=false 隐藏 WDrawer 默认的 No/Yes -->
  <WDrawer
    v-model:show="showModel"
    :title="title"
    :loading="loading"
    :default-button="false"
    closable
  >
    <dl data-testid="user-detail-fields" class="grid grid-cols-[6.5rem_1fr] gap-x-4 gap-y-3">
      <template v-for="field in fields" :key="field.key">
        <dt class="text-right text-gray-500">{{ field.label }}</dt>
        <dd
          class="m-0 min-w-0 whitespace-pre-wrap break-all"
          :data-testid="`user-detail-${field.key}`"
        >
          {{ field.value }}
        </dd>
      </template>
    </dl>
  </WDrawer>
</template>
