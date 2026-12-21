<script setup lang="ts">
import { definePageJson } from 'weapp-vite/json'
import { computed, onShow, ref } from 'wevu'
import { clearAuthSession } from '@/api/auth-token'
import PageShell from '@/components/PageShell/index.vue'
import { getMiniAppAuthClient } from '@/http/business/auth-client'
import {
  clearMiniAppDeviceBlockState,
  readMiniAppDeviceBlockView,
  rememberMiniAppDeviceLoginNotice,
} from '@/http/business/device-block'
import { translateMiniAppErrorCopy } from '@/http/business/error-presentation'
import { t } from '@/i18n'
import { usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import { reLaunchToLogin } from '@/pages/login/guard'

/**
 * 40607 / 40102+deviceBanned 设备封禁页（miniapp 独立页，onForbidden / 终态收口 reLaunch 进入）。
 * 文案 / 动作 / severity 来自 resolver（actions: route/logout/clear-session）：只有退出登录 +
 * 联系管理员 / 复制编号，不提供「重新检测」（解禁后重登，盲试只会循环 40607）。
 * 设备号脱敏展示，完整值仅显式点击复制；退出只清本地会话（不发会撞 40607 的 signout API）。
 */
definePageJson({
  navigationBarTitleText: '设备已被禁用',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

const { themeClass } = useTheme()
const pageTitle = usePageTitle('errors.deviceBlocked.title', '设备已被禁用')

/**
 * 只把原始字段 / 文案浅拷贝进页面状态：resolver 的 resolution 是深度冻结对象（copy 只读不可配置），
 * 放进 wevu 页面数据代理会触发 proxy invariant TypeError → 整页白屏。
 */
function readPlainView() {
  const raw = readMiniAppDeviceBlockView('blocked')
  return {
    severity: raw.severity,
    serverMessage: raw.serverMessage,
    maskedDeviceId: raw.maskedDeviceId,
    rawDeviceId: raw.rawDeviceId,
    canLogout: raw.canLogout,
    copy: { ...raw.resolution.copy },
  }
}

const view = ref(readPlainView())
const copyText = computed(() => translateMiniAppErrorCopy(view.value.copy, t))
const title = computed(() => copyText.value.title || '设备已被禁用')
const message = computed(
  () => copyText.value.message || '此设备已被管理员停用，暂时无法访问或登录。',
)
const busy = ref(false)
const feedback = ref('')

onShow(() => {
  view.value = readPlainView()
})

function copyDeviceId(): void {
  const raw = view.value.rawDeviceId
  if (raw === '') {
    feedback.value = '未读取到设备编号，请直接联系管理员。'
    return
  }
  try {
    wx.setClipboardData({
      data: raw,
      success: () => {
        feedback.value = '设备编号已复制，请发送给管理员处理。'
      },
      fail: () => {
        feedback.value = '复制失败，请向管理员提供页面上的脱敏编号。'
      },
    })
  } catch {
    feedback.value = '复制失败，请向管理员提供页面上的脱敏编号。'
  }
}

function contactAdmin(): void {
  // 显式点击才复制完整编号（剪贴板）；页面与日志仍只出现脱敏值。
  copyDeviceId()
  try {
    wx.showModal({
      title: '联系管理员',
      content:
        '请将设备编号发送给管理员处理。管理员解禁后，请使用其他设备或重新登录后再访问；本页不会自动重试被拒绝的请求。',
      showCancel: false,
    })
  } catch {
    // 弹窗不可用时 feedback 仍给出复制结果。
  }
}

async function logout(): Promise<void> {
  if (busy.value) return
  busy.value = true
  // 只清本地会话（banned 的 RT 已被服务端撤销）；不再发 signout API，避免再撞 40607 循环。
  rememberMiniAppDeviceLoginNotice('blocked')
  clearMiniAppDeviceBlockState()
  let cleared = false
  try {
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
  <view class="device-block-root">
    <PageShell
      :class="themeClass"
      :title="pageTitle"
      subtitle="此设备的访问已被管理员停用"
      :show-scan="false"
    >
      <view class="device-block" data-testid="device-blocked-page">
        <view
          class="device-block__badge"
          :class="{ 'device-block__badge--error': view.severity === 'error' }"
          aria-hidden="true"
        >
          <text class="device-block__badge-text">!</text>
        </view>
        <text class="device-block__title">{{ title }}</text>
        <text class="device-block__message" role="alert">{{ message }}</text>
        <text v-if="view.serverMessage" class="device-block__server">{{ view.serverMessage }}</text>
        <view v-if="view.maskedDeviceId" class="device-block__device">
          <text class="device-block__device-label">设备编号</text>
          <text class="device-block__device-id" data-testid="device-blocked-device-id">
            {{ view.maskedDeviceId }}
          </text>
        </view>
        <text class="device-block__hint">
          此设备已被管理员停用，暂时无法访问或登录。请使用其他设备，或联系管理员解禁后重新登录。
        </text>
        <view class="device-block__actions">
          <wd-button
            v-if="view.canLogout"
            type="primary"
            block
            :disabled="busy"
            data-testid="device-blocked-logout"
            @click="logout"
          >
            {{ busy ? '正在退出…' : '退出登录' }}
          </wd-button>
          <wd-button block data-testid="device-blocked-contact" @click="contactAdmin">
            联系管理员
          </wd-button>
          <wd-button block data-testid="device-blocked-copy" @click="copyDeviceId">
            复制设备编号
          </wd-button>
        </view>
        <text v-if="feedback" class="device-block__feedback" role="status">{{ feedback }}</text>
        <text class="device-block__footnote">
          本页不会自动重试被拒绝的请求，也不会自动重新登录；退出登录仅清除本机会话，不会撤销其他设备的会话。
        </text>
      </view>
    </PageShell>
  </view>
</template>

<style>
.device-block-root {
  min-height: 100vh;
}

.device-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 40rpx 32rpx 32rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 24rpx;
  background-color: var(--app-surface);
  text-align: center;
}

.device-block__badge {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 112rpx;
  height: 112rpx;
  margin-bottom: 24rpx;
  border-radius: 50%;
  background-color: rgba(239, 68, 68, 0.14);
}

.device-block__badge-text {
  color: #ef4444;
  font-size: 56rpx;
  font-weight: 700;
}

.device-block__title {
  color: var(--app-text);
  font-size: 36rpx;
  font-weight: 700;
}

.device-block__message {
  margin-top: 20rpx;
  color: #ef4444;
  font-size: 28rpx;
  line-height: 1.6;
}

.device-block__server {
  margin-top: 12rpx;
  color: var(--app-text-secondary);
  font-size: 24rpx;
  line-height: 1.5;
}

.device-block__device {
  display: flex;
  flex-direction: column;
  align-items: center;
  margin-top: 28rpx;
  padding: 16rpx 28rpx;
  border: 1rpx dashed var(--app-border);
  border-radius: 16rpx;
}

.device-block__device-label {
  color: var(--app-text-secondary);
  font-size: 22rpx;
}

.device-block__device-id {
  margin-top: 8rpx;
  color: var(--app-text);
  font-size: 28rpx;
  font-weight: 600;
  letter-spacing: 1rpx;
}

.device-block__hint {
  margin-top: 24rpx;
  color: var(--app-text-secondary);
  font-size: 26rpx;
  line-height: 1.65;
}

.device-block__actions {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
  width: 100%;
  margin-top: 36rpx;
}

.device-block__feedback {
  margin-top: 20rpx;
  color: #0ea5e9;
  font-size: 24rpx;
  line-height: 1.5;
}

.device-block__footnote {
  margin-top: 24rpx;
  color: var(--app-text-secondary);
  font-size: 22rpx;
  line-height: 1.6;
  opacity: 0.8;
}
</style>
