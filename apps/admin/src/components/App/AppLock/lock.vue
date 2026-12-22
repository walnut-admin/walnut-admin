<script lang="ts" setup>
import type { AccountLockState } from '@/utils/http/business/error-flow-state'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useAppI18n } from '@/locales/index'
import { useAppStoreAdapter } from '@/store/modules/app/app-adapter'
import { useAppStoreLock } from '@/store/modules/app/app-lock'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import {
  clearAccountLockState,
  readAccountLockState,
  subscribeAccountLockState,
} from '@/utils/http/business/error-flow-state'
import { errorCopyText, resolveAdminError } from '@/utils/http/business/error-presentation'
import AccountLockBanner from './src/components/AccountLockBanner.vue'
import LockDesktop from './src/desktop.vue'
import LockMobile from './src/mobile.vue'

defineOptions({
  name: 'Lock',
})

const { t } = useAppI18n()
const appStoreAdapter = useAppStoreAdapter()
const appStoreLock = useAppStoreLock()
const userStoreAuth = useAppStoreUserAuth()
appStoreLock.unlockFromSocket()

/**
 * 40118 账号锁定复用本页（`onAccountLocked` → `/lock` + 专属文案）：
 * 仅当本次进入是 40118 流程时显示「账号已锁定」提示条 + 退出登录入口；
 * 平时屏保 / 锁屏密码解锁路径零变化。解锁成功（`logicAfterUnlock`）会清该状态。
 *
 * 响应式：`onAccountLocked` 在**已处于 `/lock`** 时会提前返回（不再 replace），
 * 所以不能只在 setup 读一次状态；订阅 `error-flow-state` 的变化，已挂载页面也能即时出现 /
 * 收起 banner（如锁屏解锁链里的请求返回 40118）。
 */
const accountLock = ref<AccountLockState | null>(readAccountLockState())
const accountLockResolution = computed(() =>
  accountLock.value === null ? null : resolveAdminError(accountLock.value.code),
)
const accountLockTitle = computed(() =>
  accountLockResolution.value
    ? errorCopyText(accountLockResolution.value.copy, 'title', (key) => t(key))
    : '',
)
const accountLockMessage = computed(() =>
  accountLockResolution.value
    ? errorCopyText(accountLockResolution.value.copy, 'message', (key) => t(key))
    : '',
)

let unsubscribeAccountLock: (() => void) | null = null
onMounted(() => {
  unsubscribeAccountLock = subscribeAccountLockState((state) => {
    accountLock.value = state
  })
})
onBeforeUnmount(() => {
  unsubscribeAccountLock?.()
  unsubscribeAccountLock = null
})

async function onAccountLockLogout() {
  clearAccountLockState()
  await userStoreAuth.Signout()
}
</script>

<template>
  <!-- data-testid：锁屏页容器（socket LOCK → /lock 的落地判据；桌面/移动两种布局共用） -->
  <div class="relative h-screen w-screen overflow-hidden" data-testid="lock-page">
    <div
      v-if="accountLockResolution"
      class="absolute left-1/2 top-4 z-30 w-[min(92vw,460px)] -translate-x-1/2"
    >
      <AccountLockBanner
        :title="accountLockTitle"
        :message="accountLockMessage"
        @logout="onAccountLockLogout"
      />
    </div>

    <LockMobile v-if="appStoreAdapter.isMobile" />

    <LockDesktop v-else />
  </div>
</template>
