<script lang="ts" setup>
import type { TabsInst } from 'naive-ui'
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useAppI18n } from '@/locales/index'
import { isAuthTabEnabled, pickEnabledAuthTab } from './capability-tabs'
import DesktopLoginButton from './common/DesktopLoginButton.vue'
import SignInWitEmail from './common/email.vue'
import SignInWithOpaque from './common/opaque.vue'
import SignInWithQR from './common/QR.vue'

import SignInWitSMS from './common/SMS.vue'
import SharedOther from './shared/other.vue'
import { useAuthLoginCapabilityView } from './useAuthLoginCapabilityView'

defineOptions({
  name: 'AuthSignin',
  defaultView: false,
})

const { t, locale } = useAppI18n()

const tabsInstRef = ref<TabsInst>()
const opaqueRef = useTemplateRef<{ setFormData: (n: string, p: string) => Record<string, never> }>(
  'opaque',
)
const { view: loginCapabilities, appStoreAuthCapabilities } = useAuthLoginCapabilityView()

const pickEnabledTab = (includeQr: boolean) =>
  pickEnabledAuthTab(loginCapabilities.value, includeQr)
const isTabEnabled = (tab: string) => isAuthTabEnabled(tab, loginCapabilities.value)
const loginTabs = computed(() => loginCapabilities.value)

onMounted(() => {
  // 兜底：App.vue 已发起过首轮探测；失败后进入登录页重试一次（失败仍回落 public settings）。
  if (
    !appStoreAuthCapabilities.getLoaded &&
    !appStoreAuthCapabilities.getLoading &&
    appStoreAuthCapabilities.getLoadError
  ) {
    void appStoreAuthCapabilities.onInitAuthCapabilities()
  }
})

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
  () => [locale, loginCapabilities.value],
  () => {
    // 能力 / 公开设置是异步拉的：当前 tab 被关掉 / 首次加载晚于挂载时切到真实可用的 pane。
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
        v-if="loginTabs.opaque"
        name="opaque"
        display-directive="show:lazy"
        :tab="t('form.app.auth.tab.account')"
      >
        <SignInWithOpaque ref="opaque" class="mt-2 w-72 text-justify" />
      </n-tab-pane>

      <n-tab-pane
        v-if="loginTabs.sms"
        name="SMS"
        display-directive="show:lazy"
        :tab="t('form.app.auth.tab.sms')"
      >
        <SignInWitSMS class="mt-2 w-72 text-justify" />
      </n-tab-pane>

      <n-tab-pane
        v-if="loginTabs.email"
        name="email"
        display-directive="show:lazy"
        :tab="t('form.app.auth.tab.email')"
      >
        <SignInWitEmail class="mt-2 w-72 text-justify" />
      </n-tab-pane>

      <n-tab-pane
        v-if="loginTabs.qr"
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
