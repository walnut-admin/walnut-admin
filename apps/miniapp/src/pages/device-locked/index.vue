<script setup lang="ts">
import { definePageJson } from 'weapp-vite/json'
import { computed, onShow, ref } from 'wevu'
import { clearAuthSession } from '@/api/auth-token'
import { getProfileAPI } from '@/api/profile'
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
import { HOME_ROUTE, reLaunchToLogin } from '@/pages/login/guard'

/**
 * 40606：设备已被锁定（miniapp 独立页）。
 *
 * - 由请求层 `onForbidden`（40606）`reLaunch` 进入；锁定不撤 RT、不清会话（解锁后同会话可恢复）；
 * - 文案 / 动作 / 严重级别来自 `@walnut/error-presentation`（`page: 'device-locked'`，
 *   `actions: ['route','refresh','logout']`）→ 主操作「重新检测」（`refresh` 仅用户手动入口，
 *   绝不自动重试）→ 回首页重新发起受保护请求；次操作「退出登录」→ 只清本地会话 + 登录页原因提示；
 * - 设备编号脱敏展示；完整值仅显式点击复制；
 * - 去抖 / 当前页判定在 `device-block.ts`：仍被锁定时回首页会再次 40606 → 回本页，但不会叠跳循环。
 */
definePageJson({
  navigationBarTitleText: '设备已被锁定',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

const { themeClass } = useTheme()
const pageTitle = usePageTitle('errors.deviceLocked.title', '设备已被锁定')

/** 同 device-blocked：只把原始字段 / 文案浅拷贝进页面状态，冻结的 resolution 不进页面数据代理。 */
function readPlainView() {
  const raw = readMiniAppDeviceBlockView('locked')
  return {
    severity: raw.severity,
    serverMessage: raw.serverMessage,
    maskedDeviceId: raw.maskedDeviceId,
    rawDeviceId: raw.rawDeviceId,
    canRecheck: raw.canRecheck,
    canLogout: raw.canLogout,
    copy: { ...raw.resolution.copy },
  }
}

const view = ref(readPlainView())
const copyText = computed(() => translateMiniAppErrorCopy(view.value.copy, t))
const title = computed(() => copyText.value.title || '设备已被锁定')
const message = computed(
  () => copyText.value.message || '此设备已被管理员锁定，解锁后可重新检测并继续使用。',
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
  copyDeviceId()
  try {
    wx.showModal({
      title: '联系管理员',
      content:
        '请将设备编号发送给管理员处理。管理员解锁后，回到本页点击「重新检测」即可继续使用；本页不会自动重试。',
      showCancel: false,
    })
  } catch {
    // 弹窗不可用时 feedback 仍给出复制结果。
  }
}

async function recheck(): Promise<void> {
  if (busy.value) return
  busy.value = true
  feedback.value = '正在重新检测设备状态…'
  // 仅用户手动入口：清掉旧状态，用一次受保护请求重新走 DeviceGuard。
  clearMiniAppDeviceBlockState()
  try {
    await getProfileAPI()
    clearMiniAppDeviceBlockState()
    wx.reLaunch({ url: HOME_ROUTE })
  } catch {
    // 仍被锁定：请求层 onForbidden 已记录最新状态（同页不叠跳）；其它失败只给提示，不自动重试。
    view.value = readPlainView()
    feedback.value = '设备仍处于锁定状态，或检测失败。请在管理员解锁后再次点击「重新检测」。'
  } finally {
    busy.value = false
  }
}

async function logout(): Promise<void> {
  if (busy.value) return
  busy.value = true
  // 锁定不撤 RT；退出只清本地会话（不发会撞 40606 的 signout API），回登录页带一次性「设备已锁定」提示。
  rememberMiniAppDeviceLoginNotice('locked')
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
      subtitle="此设备已被暂时锁定"
      :show-scan="false"
    >
      <view class="device-block" data-testid="device-locked-page">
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
          <text class="device-block__device-id" data-testid="device-locked-device-id">
            {{ view.maskedDeviceId }}
          </text>
        </view>
        <text class="device-block__hint">
          管理员解锁后，点击「重新检测」即可继续使用；解锁前无法访问受保护功能。本页不会自动重试，也不会自动清除会话。
        </text>
        <view class="device-block__actions">
          <wd-button
            v-if="view.canRecheck"
            type="primary"
            block
            :disabled="busy"
            data-testid="device-locked-recheck"
            @click="recheck"
          >
            重新检测
          </wd-button>
          <wd-button
            v-if="view.canLogout"
            block
            :disabled="busy"
            data-testid="device-locked-logout"
            @click="logout"
          >
            {{ busy ? '正在退出…' : '退出登录' }}
          </wd-button>
          <wd-button block data-testid="device-locked-contact" @click="contactAdmin">
            联系管理员
          </wd-button>
          <wd-button block data-testid="device-locked-copy" @click="copyDeviceId">
            复制设备编号
          </wd-button>
        </view>
        <text v-if="feedback" class="device-block__feedback" role="status">{{ feedback }}</text>
        <text class="device-block__footnote">
          「重新检测」只会回到首页重新发起正常请求，不会自动重试或撤销其他设备的会话；仍被锁定时会再次回到本页。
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
  background-color: rgba(245, 158, 11, 0.16);
}

.device-block__badge--error {
  background-color: rgba(239, 68, 68, 0.14);
}

.device-block__badge-text {
  color: #f59e0b;
  font-size: 56rpx;
  font-weight: 700;
}

.device-block__badge--error .device-block__badge-text {
  color: #ef4444;
}

.device-block__title {
  color: var(--app-text);
  font-size: 36rpx;
  font-weight: 700;
}

.device-block__message {
  margin-top: 20rpx;
  color: var(--app-text-secondary);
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
