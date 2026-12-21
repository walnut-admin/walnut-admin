import { createApp } from 'vue'
import { appLock } from '@/app-lock'
import { configureMobileHttpFlows } from '@/http/business/flows'
import { sessionStorageReady } from '@/http/http'
import App from './App.vue'
import { router } from './router'
import './styles.css'

/** 安全存储 hydrate 的最长等待：坏插件 / 慢 Keystore 不能阻塞首屏。 */
const BOOT_READY_TIMEOUT_MS = 2_000

async function bootstrap(): Promise<void> {
  // 必须在 mount 前完成：路由守卫与 API 读的都是 hydrate 后的同步缓存。
  // 控制器内部对单步操作也有 2s 超时；这里再兜一层，超时按 unavailable 继续挂载。
  await Promise.race([
    sessionStorageReady.then(() => undefined),
    new Promise<void>((resolve) => {
      setTimeout(resolve, BOOT_READY_TIMEOUT_MS)
    }),
  ])

  // 指纹门禁必须先于 mount 完成 boot：冷启动若已启用指纹锁，App.vue 直接渲染锁屏，
  // 业务路由（/home）不会 mount，restore() 也不会在解锁前发出。
  // initialize 内部对 status 探测有 1.5s 超时并永不 reject；失败按 disabled 继续，不阻塞现有登录流程。
  await appLock.initialize()

  // 40118 / 40119 的端侧落点：http 层不直接 import router（避免 http ↔ router 循环），
  // 由组合根晚绑定；40118 replace 到锁定页（不能返回），40119 push 到指引页（可返回原页面）。
  configureMobileHttpFlows({
    toAccountLocked: () => router.replace({ name: 'account-locked' }),
    toStepUp: () => router.push({ name: 'step-up' }),
    // 已在恢复页时不再叠页：恢复页自己的 reset 失败也会触发 onSignRecoveryRequired。
    toSignRecovery: () =>
      router.currentRoute.value.name === 'sign-recovery'
        ? undefined
        : router.push({ name: 'sign-recovery' }),
    // 40606/40607 → 设备锁定 / 禁用页（replace，不可返回；允许无会话到达）。
    toDeviceBlocked: () =>
      router.currentRoute.value.name === 'device-blocked'
        ? undefined
        : router.replace({ name: 'device-blocked' }),
    toDeviceLocked: () =>
      router.currentRoute.value.name === 'device-locked'
        ? undefined
        : router.replace({ name: 'device-locked' }),
    // 40114/40115 非登录页统一落点：登录页的 MFA 步骤（守卫放行 ?step=mfa）。
    toMfaRequired: () =>
      router.currentRoute.value.name === 'login'
        ? undefined
        : router.replace({ name: 'login', query: { step: 'mfa' } }),
    currentRouteName: () =>
      typeof router.currentRoute.value.name === 'string'
        ? router.currentRoute.value.name
        : undefined,
  })

  createApp(App).use(router).mount('#app')
}

void bootstrap()
