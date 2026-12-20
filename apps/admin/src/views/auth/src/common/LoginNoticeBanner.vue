<script lang="ts" setup>
import type { LoginNotice } from '@/utils/http/business/error-flow-state'
import { computed } from 'vue'
import { useAppI18n } from '@/locales/index'
import { errorCopyText } from '@/utils/http/business/error-presentation'

/**
 * 登录页一次性原因 banner（`once` 语义；由 `views/auth/index.vue` 在挂载时消费内存态后渲染）。
 * 文案来自 `describeSessionEndNotice` / resolver copy：`t(key)` → 中文 fallback。
 */
defineOptions({
  name: 'AuthLoginNoticeBanner',
})

const props = defineProps<{ notice: LoginNotice }>()

const { t } = useAppI18n()

const title = computed(() => errorCopyText(props.notice, 'title', (key) => t(key)))
const message = computed(() => errorCopyText(props.notice, 'message', (key) => t(key)))
const alertType = computed<'info' | 'warning' | 'error'>(() => {
  if (props.notice.severity === 'error' || props.notice.severity === 'critical') return 'error'
  if (props.notice.severity === 'warning') return 'warning'
  return 'info'
})
</script>

<template>
  <n-alert
    :type="alertType"
    :title="title"
    :show-icon="true"
    class="mb-4 text-left"
    data-testid="login-notice"
  >
    {{ message }}
  </n-alert>
</template>
