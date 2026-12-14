<script lang="ts" setup>
import type { TabsInst } from 'naive-ui'
import { nextTick, ref, useTemplateRef, watch } from 'vue'
import { useAppI18n } from '@/locales/index'
import { useAppStoreSettingBackend } from '@/store/modules/app/app-setting-backend'
import DesktopLoginButton from './common/DesktopLoginButton.vue'
import SignInWitEmail from './common/email.vue'
import SignInWithOpaque from './common/opaque.vue'
import SignInWithQR from './common/QR.vue'

import SignInWitSMS from './common/SMS.vue'
import SharedOther from './shared/other.vue'

defineOptions({
  name: 'AuthSignin',
  defaultView: false,
})

const { t, locale } = useAppI18n()

const tabsInstRef = ref<TabsInst>()
const opaqueRef = useTemplateRef<{ setFormData: (n: string, p: string) => Record<string, never> }>(
  'opaque',
)
const appStoreBackendSettings = useAppStoreSettingBackend()

/**
 * 按后端公开设置挑一个真实可用的 tab（opaque → SMS → email，可选兜底 QR）。
 * 一个都没有时留在 opaque（与改造前的 `default-value` 同口径）。
 */
function pickEnabledTab(includeQr: boolean): string {
  if (appStoreBackendSettings.getOpaqueEnabled) return 'opaque'
  if (appStoreBackendSettings.getPhoneEnabled) return 'SMS'
  if (appStoreBackendSettings.getEmailEnabled) return 'email'
  if (includeQr && appStoreBackendSettings.getQrcodeEnabled) return 'QR'

  return 'opaque'
}

/** 当前 tab 的 pane 是否真实存在（设置异步到达后用于纠正无效 value） */
function isTabEnabled(tab: string): boolean {
  if (tab === 'opaque') return Boolean(appStoreBackendSettings.getOpaqueEnabled)
  if (tab === 'SMS') return Boolean(appStoreBackendSettings.getPhoneEnabled)
  if (tab === 'email') return Boolean(appStoreBackendSettings.getEmailEnabled)
  if (tab === 'QR') return Boolean(appStoreBackendSettings.getQrcodeEnabled)

  return false
}

/** 当前 tab；QR 创建失败 / 50301 时由子组件请求切到可用的降级入口 */
const activeTab = ref(pickEnabledTab(true))

function onQrFallback() {
  activeTab.value = pickEnabledTab(false)
}

/** 桌面一键登录失败 / 用户放弃 → 回到密码 / 验证码入口（不含 QR，避免二次降级） */
function onDeviceFallback() {
  activeTab.value = pickEnabledTab(false)
}

watch(
  () => [locale, appStoreBackendSettings.auth],
  () => {
    // 公开设置是异步拉的：当前 tab 被关掉 / 首次加载晚于挂载时切到真实可用的 pane。
    if (!isTabEnabled(activeTab.value)) activeTab.value = pickEnabledTab(true)

    nextTick(() => tabsInstRef.value?.syncBarPosition())
  },
  {
    deep: true,
    immediate: true,
  },
)

defineExpose({
  setFormData: (n: string, p: string) => opaqueRef.value?.setFormData(n, p),
})
</script>

<template>
  <div class="w-full text-center">
    <n-tabs
      ref="tabsInstRef"
      v-model:value="activeTab"
      :bar-width="28"
      animated
      pane-class="h-60"
      type="line"
      justify-content="space-around"
    >
      <n-tab-pane
        v-if="appStoreBackendSettings.getOpaqueEnabled"
        name="opaque"
        display-directive="show:lazy"
        :tab="t('form.app.auth.tab.account')"
      >
        <SignInWithOpaque ref="opaque" class="mt-2 w-72 text-justify" />
      </n-tab-pane>

      <n-tab-pane
        v-if="appStoreBackendSettings.getPhoneEnabled"
        name="SMS"
        display-directive="show:lazy"
        :tab="t('form.app.auth.tab.sms')"
      >
        <SignInWitSMS class="mt-2 w-72 text-justify" />
      </n-tab-pane>

      <n-tab-pane
        v-if="appStoreBackendSettings.getEmailEnabled"
        name="email"
        display-directive="show:lazy"
        :tab="t('form.app.auth.tab.email')"
      >
        <SignInWitEmail class="mt-2 w-72 text-justify" />
      </n-tab-pane>

      <n-tab-pane
        v-if="appStoreBackendSettings.getQrcodeEnabled"
        name="QR"
        display-directive="show:lazy"
        :tab="t('form.app.auth.tab.qr')"
      >
        <SignInWithQR class="mt-2 w-72 text-justify" @fallback="onQrFallback" />
      </n-tab-pane>
    </n-tabs>

    <!-- 本机桌面端一键登录：登录 tabs 之外的独立入口（计划 §4.9） -->
    <DesktopLoginButton @fallback="onDeviceFallback" />

    <SharedOther />
  </div>
</template>
