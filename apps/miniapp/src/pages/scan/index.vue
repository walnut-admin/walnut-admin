<script setup lang="ts">
import { definePageJson } from 'weapp-vite/json'
import { computed, onLoad, onShow, onUnload } from 'wevu'
import { getAccessToken } from '@/api/auth-token'
import { qrApi } from '@/api/qr'
import PageShell from '@/components/PageShell/index.vue'
import { t } from '@/i18n'
import { usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import { guardProtectedPageOnShow, reLaunchToLogin } from '@/pages/login/guard'
import { MFA_ROUTE } from '@/pages/login/post-login'
import { createQrScanController } from './scan-controller'
import { createWxQrScanner } from './scanner'

/**
 * 扫码确认页（管理员在 miniapp 确认 admin-web 登录）。
 *
 * - 入口：登录后 PageShell 右上角扫码图标（仅 admin realm / 能力允许时显示）；
 * - 取图：`wx.scanCode({ onlyFromCamera: false })`，相机优先、相册由微信原生 UI 兜底；
 * - 确认页只展示服务端 `QrScanResponse` 白名单字段；确认端**不持有** Web AT / RT；
 * - 默认动作是「拒绝」；40054 / 40122 明确提示暂不能确认，绝不显示成功。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

definePageJson({
  navigationBarTitleText: '扫码确认',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

const { themeClass } = useTheme()
usePageTitle('miniapp.scan.title', '扫码确认')

const controller = createQrScanController({
  api: qrApi,
  scanner: createWxQrScanner(),
  isSessionAlive: () => Boolean(getAccessToken()),
})

const {
  phase,
  scan,
  error,
  errorCode,
  sessionEnded,
  cancelled,
  busy,
  secondsLeft,
  start,
  approve,
  deny,
  reset,
  dispose,
} = controller

const pageTitle = computed(() => t('miniapp.scan.title', '扫码确认'))
const pageSubtitle = computed(() =>
  t('miniapp.scan.subtitle', '扫描网页登录页上的二维码，确认后网页即可进入管理后台'),
)
const intro = computed(() =>
  t(
    'miniapp.scan.intro',
    '只确认你自己刚在浏览器上发起的登录；相机不可用时可用微信扫码界面的相册入口。',
  ),
)
const startLabel = computed(() => t('miniapp.scan.start', '打开相机扫码'))
const scanningLabel = computed(() => t('miniapp.scan.scanning', '正在打开扫码界面…'))
const cancelledLabel = computed(() =>
  t('miniapp.scan.cancelled', '已取消扫码；可重新打开相机，或从微信扫码界面的相册入口选择。'),
)
const rescanLabel = computed(() => t('miniapp.scan.rescan', '重新扫描'))
const approveLabel = computed(() => t('miniapp.scan.approve', '确认登录'))
const denyLabel = computed(() => t('miniapp.scan.deny', '不是我，拒绝'))
const backLabel = computed(() => t('miniapp.scan.back', '返回'))
const reloginLabel = computed(() => t('app.user.relogin', '重新登录'))
const mfaLabel = computed(() => t('miniapp.scan.mfa', '先完成二次验证'))
const approvedLabel = computed(() => t('miniapp.scan.approved', '已确认，请回到网页'))
const deniedLabel = computed(() => t('miniapp.scan.denied', '已拒绝本次登录'))
const confirmTitle = computed(() => t('miniapp.scan.confirmTitle', '授权这台浏览器登录管理后台'))
const matchHint = computed(() =>
  t('miniapp.scan.matchHint', '请与网页上的 6 位短码逐位核对；不一致时不要确认。'),
)
const warning = computed(() =>
  t('miniapp.scan.warning', '只确认你自己刚在浏览器上发起的登录，不要确认陌生人发来的二维码。'),
)
const expiredLabel = computed(() =>
  t('miniapp.scan.expired', '二维码已过期，请让网页刷新后重新扫码。'),
)
const unconfirmedLabel = computed(() =>
  t('miniapp.scan.unconfirmed', '当前服务端尚未放开小程序确认（K7c 前），本次操作没有成功。'),
)

const expired = computed(() => phase.value === 'confirm' && secondsLeft.value <= 0)
const showUnconfirmedHint = computed(
  () => errorCode.value === 'CLIENT_NOT_ALLOWED' || errorCode.value === 'SCANNER_MISMATCH',
)
const mfaRequired = computed(() => errorCode.value === 'MFA_REQUIRED')

onLoad(() => {
  void start()
})

onShow(() => {
  guardProtectedPageOnShow()
})

onUnload(dispose)

function pad(value: number): string {
  return value < 10 ? `0${value}` : `${value}`
}

function formatTime(value: number | undefined): string {
  if (value === undefined || value <= 0) return '未知'

  const date = new Date(value)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`
}

function handleStart() {
  void start()
}

function scanAgain() {
  reset()
  void start()
}

function handleApprove() {
  void approve()
}

function handleDeny() {
  void deny()
}

function goMfa() {
  wx.redirectTo({
    url: `${MFA_ROUTE}?redirect=${encodeURIComponent('/pages/scan/index')}`,
  })
}

function goLogin() {
  reLaunchToLogin()
}

function goBack() {
  const pages = getCurrentPages()

  if (pages.length > 1) {
    wx.navigateBack({ delta: 1 })
    return
  }

  wx.reLaunch({ url: '/pages/home/index' })
}
</script>

<template>
  <PageShell :class="themeClass" :title="pageTitle" :subtitle="pageSubtitle" :show-scan="false">
    <view class="scan">
      <template v-if="phase === 'idle' || phase === 'scanning'">
        <view class="scan__card">
          <text class="scan__hint">{{ intro }}</text>
          <text v-if="phase === 'scanning'" class="scan__notice">{{ scanningLabel }}</text>
          <text v-if="cancelled" class="scan__notice">{{ cancelledLabel }}</text>
          <text v-if="error" class="scan__error">{{ error }}</text>
          <text v-if="showUnconfirmedHint" class="scan__notice">{{ unconfirmedLabel }}</text>

          <view class="scan__actions">
            <wd-button type="primary" block :disabled="busy" @click="handleStart">
              {{ startLabel }}
            </wd-button>
            <wd-button v-if="mfaRequired" type="primary" block @click="goMfa">
              {{ mfaLabel }}
            </wd-button>
            <wd-button v-if="sessionEnded" type="primary" block @click="goLogin">
              {{ reloginLabel }}
            </wd-button>
            <wd-button block @click="goBack">{{ backLabel }}</wd-button>
          </view>
        </view>
      </template>

      <template v-else-if="phase === 'confirm' || phase === 'submitting'">
        <view class="scan__card">
          <text class="scan__title">{{ confirmTitle }}</text>

          <view class="scan__facts">
            <view class="scan__fact">
              <text class="scan__fact-label">站点</text>
              <text class="scan__fact-value">{{ scan?.origin || '未知' }}</text>
            </view>
            <view class="scan__fact">
              <text class="scan__fact-label">浏览器 / 系统</text>
              <text class="scan__fact-value">{{ scan?.uaLabel || '未知' }}</text>
            </view>
            <view class="scan__fact">
              <text class="scan__fact-label">地点</text>
              <text class="scan__fact-value">{{ scan?.region || '未知' }}</text>
            </view>
            <view class="scan__fact">
              <text class="scan__fact-label">发起时间</text>
              <text class="scan__fact-value">{{ formatTime(scan?.createdAt) }}</text>
            </view>
            <view class="scan__fact">
              <text class="scan__fact-label">确认账号</text>
              <text class="scan__fact-value">{{ scan?.account.userNameMasked || '未知' }}</text>
            </view>
          </view>

          <view class="scan__match">
            <text class="scan__match-label">页面短码</text>
            <text class="scan__match-code">{{ scan?.matchCode || '------' }}</text>
            <text class="scan__match-hint">{{ matchHint }}</text>
          </view>

          <text class="scan__warning">{{ warning }}</text>
          <text v-if="expired" class="scan__error">{{ expiredLabel }}</text>
          <text v-if="error" class="scan__error">{{ error }}</text>
          <text v-if="showUnconfirmedHint" class="scan__notice">{{ unconfirmedLabel }}</text>
          <text v-if="secondsLeft > 0" class="scan__remaining"> 剩余 {{ secondsLeft }} 秒 </text>

          <view class="scan__actions">
            <!-- 默认动作 = 拒绝：放在首位，确认是显式高风险动作。 -->
            <wd-button block :disabled="busy || expired || sessionEnded" @click="handleDeny">
              {{ denyLabel }}
            </wd-button>
            <wd-button
              type="primary"
              block
              :disabled="busy || expired || sessionEnded"
              @click="handleApprove"
            >
              {{ approveLabel }}
            </wd-button>
            <wd-button block :disabled="busy" @click="scanAgain">{{ rescanLabel }}</wd-button>
            <wd-button v-if="sessionEnded" block @click="goLogin">{{ reloginLabel }}</wd-button>
          </view>
        </view>
      </template>

      <template v-else-if="phase === 'approved'">
        <view class="scan__card">
          <text class="scan__success">{{ approvedLabel }}</text>
          <text class="scan__hint">
            浏览器会在几秒内自动登录。若不是你本人操作，请立即修改密码。
          </text>
          <view class="scan__actions">
            <wd-button type="primary" block @click="goBack">{{ backLabel }}</wd-button>
          </view>
        </view>
      </template>

      <template v-else-if="phase === 'denied'">
        <view class="scan__card">
          <text class="scan__title">{{ deniedLabel }}</text>
          <text class="scan__hint">网页上的登录请求不会被批准。你可以重新扫描新的二维码。</text>
          <view class="scan__actions">
            <wd-button type="primary" block @click="scanAgain">{{ rescanLabel }}</wd-button>
            <wd-button block @click="goBack">{{ backLabel }}</wd-button>
          </view>
        </view>
      </template>
    </view>
  </PageShell>
</template>

<style>
.scan {
  display: flex;
  flex-direction: column;
  gap: 24rpx;
}

.scan__card {
  padding: 32rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 24rpx;
  background-color: var(--app-surface);
}

.scan__title {
  display: block;
  margin-bottom: 24rpx;
  color: var(--app-text);
  font-size: 30rpx;
  font-weight: 600;
}

.scan__hint {
  display: block;
  margin-top: 16rpx;
  color: var(--app-text-muted);
  font-size: 24rpx;
  line-height: 1.6;
}

.scan__notice {
  display: block;
  margin-top: 20rpx;
  padding: 18rpx 22rpx;
  border: 1rpx dashed var(--app-border);
  border-radius: 14rpx;
  color: var(--app-text-muted);
  font-size: 24rpx;
  line-height: 1.6;
}

.scan__facts {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}

.scan__fact {
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}

.scan__fact-label {
  color: var(--app-text-muted);
  font-size: 22rpx;
}

.scan__fact-value {
  color: var(--app-text);
  font-size: 27rpx;
  word-break: break-all;
}

.scan__match {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8rpx;
  margin-top: 28rpx;
  padding: 24rpx;
  border-radius: 18rpx;
  background-color: var(--app-bg);
}

.scan__match-label {
  color: var(--app-text-muted);
  font-size: 22rpx;
}

.scan__match-code {
  color: var(--app-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 56rpx;
  letter-spacing: 12rpx;
}

.scan__match-hint {
  color: var(--app-text-muted);
  font-size: 22rpx;
  line-height: 1.5;
  text-align: center;
}

.scan__warning {
  display: block;
  margin-top: 24rpx;
  padding: 18rpx 22rpx;
  border-radius: 14rpx;
  background-color: rgba(245, 158, 11, 0.14);
  color: #b45309;
  font-size: 24rpx;
  line-height: 1.6;
}

.scan__error {
  display: block;
  margin-top: 20rpx;
  color: var(--app-danger);
  font-size: 26rpx;
  line-height: 1.6;
}

.scan__remaining {
  display: block;
  margin-top: 18rpx;
  color: var(--app-text-muted);
  font-size: 22rpx;
  text-align: center;
}

.scan__success {
  display: block;
  margin-bottom: 12rpx;
  color: var(--app-primary, #4f6ef7);
  font-size: 32rpx;
  font-weight: 600;
  text-align: center;
}

.scan__actions {
  margin-top: 32rpx;
}

.scan__actions wd-button + wd-button {
  margin-top: 16rpx;
}
</style>
