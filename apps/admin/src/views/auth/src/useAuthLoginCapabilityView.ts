import { computed } from 'vue'
import { useAppStoreAuthCapabilities } from '@/store/modules/app/app-auth-capabilities'
import { useAppStoreSettingBackend } from '@/store/modules/app/app-setting-backend'
import { mapAuthCapabilitiesToLoginView } from './capability-tabs'

/**
 * 登录页共享能力视图：统一从 `/auth/capabilities` 派生入口显隐，加载前 / 失败时
 * 回落到 public settings（login 表单组件保持独立，不合并成自动识别输入）。
 */
export function useAuthLoginCapabilityView() {
  const appStoreBackendSettings = useAppStoreSettingBackend()
  const appStoreAuthCapabilities = useAppStoreAuthCapabilities()

  const view = computed(() =>
    mapAuthCapabilitiesToLoginView(appStoreAuthCapabilities.getCapabilities, {
      opaqueEnabled: Boolean(appStoreBackendSettings.getOpaqueEnabled),
      opaqueForgetEnabled: Boolean(appStoreBackendSettings.getOpaqueForgetEnabled),
      phoneEnabled: Boolean(appStoreBackendSettings.getPhoneEnabled),
      emailEnabled: Boolean(appStoreBackendSettings.getEmailEnabled),
      qrcodeEnabled: Boolean(appStoreBackendSettings.getQrcodeEnabled),
      googleEnabled: Boolean(appStoreBackendSettings.getGoogleEnabled),
      githubEnabled: Boolean(appStoreBackendSettings.getGitHubEnabled),
      giteeEnabled: Boolean(appStoreBackendSettings.getGiteeEnabled),
      deviceLoginEnabled: Boolean(appStoreBackendSettings.getDeviceLoginEnabled),
    }),
  )

  return { view, appStoreAuthCapabilities, appStoreBackendSettings }
}
