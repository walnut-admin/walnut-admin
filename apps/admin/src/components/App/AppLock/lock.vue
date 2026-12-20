<script lang="ts" setup>
import { computed } from 'vue'
import { useAppI18n } from '@/locales/index'
import { useAppStoreAdapter } from '@/store/modules/app/app-adapter'
import { useAppStoreLock } from '@/store/modules/app/app-lock'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { clearAccountLockState, readAccountLockState } from '@/utils/http/business/error-flow-state'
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
 */
const accountLock = readAccountLockState()
const accountLockResolution = accountLock === null ? null : resolveAdminError(accountLock.code)
const accountLockTitle = computed(() =>
  accountLockResolution ? errorCopyText(accountLockResolution.copy, 'title', (key) => t(key)) : '',
)
const accountLockMessage = computed(() =>
  accountLockResolution
    ? errorCopyText(accountLockResolution.copy, 'message', (key) => t(key))
    : '',
)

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
