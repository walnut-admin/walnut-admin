<script lang="ts" setup>
import { useAppI18n } from '@/locales/index'

/**
 * 40118（账号锁定）复用 `/lock` 时顶部的专属提示条：
 * 文案来自 resolver `errors.accountLocked.web.*`（title / message，中文 fallback 兜底）；
 * 提供 resolver 的 `logout` 手动入口（退出登录 → Signout → 登录页）。
 */
defineOptions({
  name: 'WAppLockAccountBanner',
})

defineProps<{
  title: string
  message: string
}>()

const emit = defineEmits<{ logout: [] }>()

const { t } = useAppI18n()
</script>

<template>
  <n-alert
    type="warning"
    :title="title"
    :show-icon="true"
    class="text-left"
    data-testid="account-lock-banner"
  >
    <p data-testid="account-lock-message">{{ message }}</p>
    <n-button text type="primary" data-testid="account-lock-logout" @click="emit('logout')">
      {{ t('app.user.signout') }}
    </n-button>
  </n-alert>
</template>
