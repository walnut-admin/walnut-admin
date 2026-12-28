<script setup lang="ts">
import type { AuthCapabilities } from '@/api/auth-capabilities'
import { computed, onMounted, ref } from 'wevu'
import { loadAuthCapabilitiesCached } from '@/api/auth-capabilities'
import { getAccessToken } from '@/api/auth-token'
import { usePageTransition } from '@/composables/usePageTransition'
import { SCAN_ROUTE, shouldShowQrEntry } from '@/pages/scan/entry'

const props = defineProps<{
  title: string
  subtitle?: string
  /** 显式关闭扫码入口（登录 / MFA / 扫码页自身）；默认按会话自动判定。 */
  showScan?: boolean
}>()

// 过渡名来自可注入配置（src/transitions/page-transition.ts），默认 fade；
// 页面不传 prop、不写死名字，后续菜单接口可统一改写 routeNames。
const { transitionClass } = usePageTransition()

/** 统一能力探测结果：undefined = 未加载 / 未请求，null = 探测失败 */
const authCapabilities = ref<AuthCapabilities | null | undefined>(undefined)

onMounted(() => {
  if (props.showScan === false || !getAccessToken()) return

  void loadAuthCapabilitiesCached().then((value) => {
    authCapabilities.value = value
  })
})

/**
 * 扫码入口显隐：已登录会话统一按服务端声明的载体确认能力 `carrier.qrConfirmUi` 判定；
 * 探测未完成/失败时统一隐藏（fail-closed）。`showScan=false` 可强制隐藏。
 */
const scanVisible = computed(() => {
  if (props.showScan === false) return false

  return shouldShowQrEntry({
    authenticated: getAccessToken() !== '',
    capabilities: authCapabilities.value,
  })
})

function openScanPage(): void {
  wx.navigateTo({
    url: SCAN_ROUTE,
    fail: () => {
      wx.showToast({ title: '扫码入口暂不可用', icon: 'none' })
    },
  })
}
</script>

<template>
  <view class="page-shell" :class="transitionClass">
    <view class="page-shell__header">
      <view class="page-shell__heading">
        <text class="page-shell__title">{{ title }}</text>
        <text v-if="subtitle" class="page-shell__subtitle">{{ subtitle }}</text>
      </view>

      <view v-if="scanVisible" class="page-shell__scan" @tap="openScanPage">
        <view class="page-shell__scan-icon">
          <view class="page-shell__scan-line" />
        </view>
        <text class="page-shell__scan-label">扫码</text>
      </view>
    </view>
    <view class="page-shell__body">
      <slot />
    </view>
  </view>
</template>
