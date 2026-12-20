<script setup lang="ts">
import { definePageJson } from 'weapp-vite/json'
import { onShow, ref } from 'wevu'
import { clearAuthSession } from '@/api/auth-token'
import PageShell from '@/components/PageShell/index.vue'
import {
  getMiniAppAccountLockedActions,
  getMiniAppAccountLockedMessage,
  MINIAPP_ACCOUNT_LOCKED_TITLE,
} from '@/http/business/account-lock'
import { getMiniAppAuthClient } from '@/http/business/auth-client'
import { usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import { guardProtectedPageOnShow, reLaunchToLogin } from '@/pages/login/guard'

/**
 * 40118（账号锁定）锁定页（miniapp）。
 *
 * - 由 `onAccountLocked` effect `reLaunch` 进入；主文案在服务端 `msg` 已本地化为中文时展示它，
 *   否则用 resolver 的中文兜底（`pickMiniAppAccountLockedMessage`；避免中文页混入 en_US `Account Locked`）；
 * - **不发起任何业务请求**（PageShell 关闭扫码入口的能力探测；无自动重试）→ 不会循环 40118；
 * - 唯一主操作「返回登录页」：auth-sdk `clearSession('unauthenticated')` 清 AT/RT/sessionKey +
 *   step-up 标记，经 `session:cleared` 回登录页；重新登录后由服务端重新判定锁定态；
 * - 错误本身仍由请求层以 `account-locked` 抛出（不会静默成功）。
 */
definePageJson({
  navigationBarTitleText: '账号已锁定',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

const { themeClass } = useTheme()
usePageTitle('miniapp.accountLocked.title', '账号已锁定')

const message = ref(getMiniAppAccountLockedMessage())
const busy = ref(false)
// resolver（native override）：40118 = route + logout（无 retry / 无 Web 解锁面板）→ 只渲染退出登录。
const lockedActions = getMiniAppAccountLockedActions()
const canLogout = lockedActions.includes('logout')

onShow(() => {
  // 40118 不清会话（由本页主操作显式结束）；若外部已清态，守卫会 reLaunch 登录页。
  guardProtectedPageOnShow()
  message.value = getMiniAppAccountLockedMessage()
})

async function backToLogin(): Promise<void> {
  if (busy.value) return
  busy.value = true
  let cleared = false
  try {
    // 只清本地 + auth-sdk 状态（不发 HTTP）：session:cleared 事件负责 reLaunch 登录页。
    await getMiniAppAuthClient().clearSession('unauthenticated')
    cleared = true
  } catch {
    cleared = false
  } finally {
    busy.value = false
  }
  if (!cleared) {
    clearAuthSession()
    reLaunchToLogin()
  }
}
</script>

<template>
  <view class="account-locked-root">
    <PageShell
      :class="themeClass"
      :title="MINIAPP_ACCOUNT_LOCKED_TITLE"
      subtitle="当前设备上的账号操作已被暂时阻止"
      :show-scan="false"
    >
      <view class="account-locked" data-testid="account-locked-page">
        <view class="account-locked__badge" aria-hidden="true">
          <text class="account-locked__badge-text">!</text>
        </view>
        <text class="account-locked__title">账号已被锁定</text>
        <text class="account-locked__message" role="alert">{{ message }}</text>
        <text class="account-locked__hint">
          为保护账号安全，锁定期间无法继续操作。请先在已解锁的设备上解除锁定，或联系管理员；随后返回登录页重新登录。
        </text>
        <view class="account-locked__actions">
          <wd-button v-if="canLogout" type="primary" block :disabled="busy" @click="backToLogin">
            {{ busy ? '正在返回登录页…' : '返回登录页' }}
          </wd-button>
        </view>
        <text class="account-locked__footnote">
          本页不会自动重试被拒绝的请求；返回登录页只会清除本机会话，不会撤销其他设备的会话。
        </text>
      </view>
    </PageShell>
  </view>
</template>

<style>
.account-locked-root {
  min-height: 100vh;
}

.account-locked {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 40rpx 32rpx 32rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 24rpx;
  background-color: var(--app-surface);
  text-align: center;
}

.account-locked__badge {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 112rpx;
  height: 112rpx;
  margin-bottom: 24rpx;
  border-radius: 50%;
  background-color: rgba(239, 68, 68, 0.14);
}

.account-locked__badge-text {
  color: #ef4444;
  font-size: 56rpx;
  font-weight: 700;
}

.account-locked__title {
  color: var(--app-text);
  font-size: 36rpx;
  font-weight: 700;
}

.account-locked__message {
  margin-top: 20rpx;
  color: #ef4444;
  font-size: 28rpx;
  line-height: 1.6;
}

.account-locked__hint {
  margin-top: 20rpx;
  color: var(--app-text-secondary);
  font-size: 26rpx;
  line-height: 1.65;
}

.account-locked__actions {
  width: 100%;
  margin-top: 40rpx;
}

.account-locked__footnote {
  margin-top: 24rpx;
  color: var(--app-text-secondary);
  font-size: 22rpx;
  line-height: 1.6;
  opacity: 0.8;
}
</style>
