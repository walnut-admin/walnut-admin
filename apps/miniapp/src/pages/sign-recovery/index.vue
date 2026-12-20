<script setup lang="ts">
import type { SignRecoveryMode } from './recovery-flow'
import type { SignRecoveryRequirement } from '@/api/sign-recovery'
import type { WdInputEvent } from '@/types/wot-events'
import { definePageJson } from 'weapp-vite/json'
import { computed, onLoad, onShow, ref } from 'wevu'
import { signout } from '@/api/auth'
import { clearAuthSession } from '@/api/auth-token'
import { getSignRecoveryRequirement, resetSigningKey } from '@/api/sign-handshake'
import { readSignRecoveryRequirement } from '@/api/sign-recovery'
import PageShell from '@/components/PageShell/index.vue'
import { usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import { guardProtectedPageOnShow, reLaunchToLogin } from '@/pages/login/guard'
import { readWotInputValue } from '@/utils/wot-event'
import {
  describeSignRecoveryError,
  performSignRecoveryRelogin,
  resolveSignRecoveryMode,
} from './recovery-flow'

/**
 * R2-B 旧签名密钥丢失恢复页（miniapp）：业务请求 prepare 时自动 reset 被拒 → 请求层
 * `showMiniAppSignRecovery` navigateTo 本页；也可从「我的」页「设备签名密钥」手动进入。
 *
 * 恢复方式（都走服务端既有安全校验，不绕过、不伪造成功）：
 * 1) 直接申请 `reset {}`：刚重新登录（5 分钟 fresh-login 窗口）时由服务端直接放行；
 * 2) 内联 MFA（TOTP 动态码 / 备用码）：`reset { method:'mfa', credential }`；
 * 3) 退出并重新登录：重新登录（新 sessionKey）后闸门解除，下一次带签请求自动 reset。
 */
definePageJson({
  navigationBarTitleText: '安全重置',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

const { themeClass } = useTheme()
usePageTitle('miniapp.signRecovery.title', '安全重置本设备密钥')

const requirement = ref<SignRecoveryRequirement | null>(null)
const mode = ref<SignRecoveryMode>('attempt')
const code = ref('')
const busy = ref(false)
const errorMessage = ref('')
const infoMessage = ref('')

const canShowTotp = computed(() => mode.value === 'mfa')

onLoad(() => {
  const current = getSignRecoveryRequirement()
  requirement.value = current
  mode.value = resolveSignRecoveryMode(current)
})

onShow(() => {
  guardProtectedPageOnShow()
})

function onCodeInput(event: WdInputEvent): void {
  code.value = readWotInputValue(event)
}

function enterRequirement(next: SignRecoveryRequirement | null): void {
  requirement.value = next
  mode.value = resolveSignRecoveryMode(next)
}

/** `reset {}`：fresh-login 窗口内直接放行；40119 → 展示内联 MFA 表单。 */
async function attemptReset(): Promise<void> {
  if (busy.value) return
  busy.value = true
  errorMessage.value = ''
  infoMessage.value = '正在向服务端申请安全重置…'
  try {
    await resetSigningKey({})
    infoMessage.value = '本机签名密钥已安全重置并重新登记。'
    mode.value = 'done'
  } catch (reason) {
    // 40119 / 40000 / 42900 / 会话类：按服务端返回重新决定下一步（mfa / relogin）；不当作成功。
    // 直接进入本页时还没有会话级闸门 → 从本次错误本身推出恢复需求；有闸门时以服务端最新响应为准。
    enterRequirement(readSignRecoveryRequirement(reason) ?? getSignRecoveryRequirement())
    errorMessage.value = describeSignRecoveryError(reason)
    infoMessage.value = ''
  } finally {
    busy.value = false
  }
}

async function submitTotp(): Promise<void> {
  if (busy.value) return
  const credential = code.value.trim()
  if (credential === '') {
    errorMessage.value = '请输入 MFA 动态码或备用码'
    return
  }
  busy.value = true
  errorMessage.value = ''
  infoMessage.value = ''
  try {
    await resetSigningKey({ method: 'mfa', credential })
    code.value = ''
    infoMessage.value = '本机签名密钥已安全重置并重新登记。'
    mode.value = 'done'
  } catch (reason) {
    // 错码 / 方式不可用 / 限流：留在本页可重试或改走重新登录。
    errorMessage.value = describeSignRecoveryError(reason)
  } finally {
    busy.value = false
  }
}

function relogin(): void {
  if (busy.value) return
  busy.value = true
  void performSignRecoveryRelogin({
    signout,
    clearSession: clearAuthSession,
    reLaunchToLogin,
  })
}

function goHome(): void {
  wx.reLaunch({ url: '/pages/home/index' })
}

function goBack(): void {
  try {
    const pages = getCurrentPages()
    if (pages.length > 1) {
      wx.navigateBack({ delta: 1 })
      return
    }
  } catch {
    // 页面栈尚未就绪：直接回首页。
  }
  wx.reLaunch({ url: '/pages/home/index' })
}
</script>

<template>
  <view class="sign-recovery-root">
    <PageShell
      :class="themeClass"
      title="安全重置本设备密钥"
      subtitle="本机设备签名密钥已丢失或损坏"
      :show-scan="false"
    >
      <view v-if="mode === 'done'" class="sign-recovery" data-testid="sign-recovery-done">
        <text class="sign-recovery__success">
          {{ infoMessage || '本机签名密钥已安全重置并重新登记。' }}
        </text>
        <text class="sign-recovery__hint">
          服务端已清除旧公钥与 aesKey，并完成首次登记；新的签名材料已生效，可以返回首页继续使用。
        </text>
        <view class="sign-recovery__actions">
          <wd-button type="primary" block @click="goHome">返回首页</wd-button>
        </view>
      </view>

      <view v-else class="sign-recovery" data-testid="sign-recovery-page">
        <text class="sign-recovery__message">
          本机设备签名密钥已丢失或损坏（清理数据 / 换机 / 密钥损坏），而服务端仍登记着旧公钥。
          换钥必须证明持有旧私钥；为避免任何降级，不会只凭登录态放行。请通过服务端的高敏验证完成重置：
          输入 MFA 验证码，或退出后重新登录（重新登录证明）。
        </text>

        <template v-if="mode === 'attempt'">
          <text class="sign-recovery__hint">
            如果你刚刚重新登录（5 分钟内），可以直接申请安全重置，无需再输入验证码。
          </text>
          <text v-if="infoMessage" class="sign-recovery__info">{{ infoMessage }}</text>
          <text
            v-if="errorMessage"
            class="sign-recovery__error"
            role="alert"
            data-testid="sign-recovery-error"
          >
            {{ errorMessage }}
          </text>
          <view class="sign-recovery__actions">
            <wd-button type="primary" block :disabled="busy" @click="attemptReset">
              {{ busy ? '正在申请…' : '安全检查并重置' }}
            </wd-button>
            <wd-button block :disabled="busy" @click="goBack">返回</wd-button>
          </view>
        </template>

        <template v-else-if="canShowTotp">
          <text class="sign-recovery__hint">
            请输入当前账号的 MFA 验证码（6 位动态码）或一枚备用码；服务端验证通过后才会重置。
          </text>
          <view class="sign-recovery__field">
            <text class="sign-recovery__label">MFA 验证码 / 备用码</text>
            <wd-input
              :model-value="code"
              placeholder="000000 或备用码"
              clearable
              data-testid="sign-recovery-code"
              @input="onCodeInput"
            />
          </view>
          <text
            v-if="errorMessage"
            class="sign-recovery__error"
            role="alert"
            data-testid="sign-recovery-error"
          >
            {{ errorMessage }}
          </text>
          <view class="sign-recovery__actions">
            <wd-button
              type="primary"
              block
              :disabled="busy || code.trim() === ''"
              data-testid="sign-recovery-verify"
              @click="submitTotp"
            >
              {{ busy ? '验证中…' : '验证并重置' }}
            </wd-button>
            <wd-button block :disabled="busy" @click="relogin">
              退出并重新登录（重新登录后自动重置）
            </wd-button>
            <wd-button block plain :disabled="busy" @click="goBack">返回</wd-button>
          </view>
        </template>

        <template v-else>
          <text class="sign-recovery__hint" data-testid="sign-recovery-relogin-hint">
            {{
              requirement?.reason === 'no-verify-method'
                ? '当前账号没有可用的 MFA 方式，无法内联验证；请退出后重新登录，重新登录后会自动完成安全重置。'
                : requirement?.reason === 'rate-limited'
                  ? '安全重置尝试过于频繁（服务端限流 8 次 / 60 秒）；请稍后再试，或退出后重新登录。'
                  : '当前无法直接完成安全重置；请退出后重新登录，重新登录后会自动完成安全重置。'
            }}
          </text>
          <text
            v-if="errorMessage"
            class="sign-recovery__error"
            role="alert"
            data-testid="sign-recovery-error"
          >
            {{ errorMessage }}
          </text>
          <view class="sign-recovery__actions">
            <wd-button
              type="primary"
              block
              :disabled="busy"
              data-testid="sign-recovery-relogin"
              @click="relogin"
            >
              {{ busy ? '正在退出…' : '退出并重新登录' }}
            </wd-button>
            <wd-button block plain :disabled="busy" @click="goBack">返回</wd-button>
          </view>
        </template>

        <text class="sign-recovery__footnote">
          重置只会清服务端登记的旧公钥 / aesKey
          并重新登记本机设备密钥；不会修改密码、不会撤销其它设备。
          「退出并重新登录」会结束本机会话，重新登录后下一次带签请求会自动完成重置。
        </text>
      </view>
    </PageShell>
  </view>
</template>

<style>
.sign-recovery-root {
  min-height: 100vh;
}

.sign-recovery {
  display: flex;
  flex-direction: column;
  gap: 20rpx;
  padding: 32rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 24rpx;
  background-color: var(--app-surface);
}

.sign-recovery__message {
  padding: 20rpx 24rpx;
  border-radius: 16rpx;
  background-color: rgba(8, 47, 73, 0.65);
  color: #bae6fd;
  font-size: 26rpx;
  line-height: 1.65;
}

.sign-recovery__success {
  padding: 20rpx 24rpx;
  border-radius: 16rpx;
  background-color: rgba(6, 78, 59, 0.7);
  color: #a7f3d0;
  font-size: 26rpx;
  line-height: 1.6;
}

.sign-recovery__hint {
  color: var(--app-text-secondary);
  font-size: 25rpx;
  line-height: 1.65;
}

.sign-recovery__info {
  color: #7dd3fc;
  font-size: 25rpx;
  line-height: 1.6;
}

.sign-recovery__error {
  color: #ef4444;
  font-size: 25rpx;
  line-height: 1.6;
}

.sign-recovery__field {
  display: flex;
  flex-direction: column;
  gap: 12rpx;
}

.sign-recovery__label {
  color: var(--app-text-secondary);
  font-size: 25rpx;
}

.sign-recovery__actions {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
  margin-top: 8rpx;
}

.sign-recovery__footnote {
  margin-top: 8rpx;
  color: var(--app-text-secondary);
  font-size: 22rpx;
  line-height: 1.6;
  opacity: 0.8;
}
</style>
