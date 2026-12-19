import type { AppLockState } from './state'
import { Capacitor } from '@capacitor/core'
import { shallowRef } from 'vue'
import { sessionApi, sessionStore } from '@/api'
import { createBiometricGateway } from '@/native/biometric'
import { mfaStepUpTracker } from '@/session/mfa-step-up'
import { createAppLockController } from './controller'

/**
 * App 级指纹锁单例（Vue 响应式 facade）。
 *
 * - 只在原生壳里真正有指纹能力；浏览器开发态 / 非 Android 自动是 disabled（不影响现有登录/单测）。
 * - `initialize()` 由 `main.ts` 在 mount 前 await：先拿到原生 status 并 `boot`（冷启动必锁），
 *   App.vue 再按 gate 决定是否渲染业务 RouterView。
 * - 后台 / 回前台：原生 `@capacitor/app` 的 `appStateChange` 为主；`visibilitychange` 兜底。
 *   两者幂等（backgroundedAt 非空时忽略重复 hidden；为空时忽略重复 visible）。
 * - 会话失效由 `sessionStore.subscribe` 感知（不轮询）；显式登出走 `logout()` 清 vault。
 */

async function clearLocalSession(): Promise<void> {
  sessionStore.clearAuthSession()
  mfaStepUpTracker.clear()
  await sessionStore.flush()
}

async function signOutSession(): Promise<void> {
  try {
    await sessionApi.signout()
  } finally {
    // sessionApi.signout 设计上会清本地；这里再兜一层，保证恢复路径绝不带着会话回业务页。
    if (sessionStore.hasSession()) {
      await clearLocalSession()
    }
  }
}

async function navigateToLogin(): Promise<void> {
  // 动态 import 避免 app-lock ↔ router ↔ views ↔ app-lock 的顶层循环依赖。
  const { router } = await import('@/router')
  await router.replace({ name: 'login' })
}

const controller = createAppLockController({
  biometric: createBiometricGateway(),
  session: {
    hasSession: () => sessionStore.hasSession(),
    subscribe: (listener) => sessionStore.subscribe(listener),
    signOut: signOutSession,
    clearLocal: clearLocalSession,
  },
  navigateToLogin,
})

const stateRef = shallowRef<AppLockState>(controller.getState())
controller.subscribe(() => {
  stateRef.value = controller.getState()
})

let foregroundAttached = false
let initialized = false

function attachNativeAppState(): void {
  if (!Capacitor.isNativePlatform()) return
  void import('@capacitor/app')
    .then(({ App }) => {
      void App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          controller.handleAppVisible()
        } else {
          controller.handleAppHidden()
        }
      })
    })
    .catch(() => {
      // 插件缺失时仍有 visibilitychange 兜底。
    })
}

function attachForegroundListeners(): void {
  if (foregroundAttached) return
  foregroundAttached = true
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        controller.handleAppHidden()
      } else if (document.visibilityState === 'visible') {
        controller.handleAppVisible()
      }
    })
  }
  attachNativeAppState()
}

/** main.ts 在 mount 前 await。永不 reject（原生失败按 disabled 继续，不阻塞现有登录流程）。 */
async function initialize(): Promise<void> {
  if (initialized) return
  initialized = true
  try {
    await controller.initialize()
  } catch {
    // controller.initialize 自身兜底；这里再兜一层，避免坏插件阻塞首屏。
  }
  attachForegroundListeners()
}

export const appLock = {
  /** 当前门禁快照（读取 shallowRef，在 computed / 模板中自动被 Vue 追踪）。 */
  get state(): AppLockState {
    return stateRef.value
  },
  initialize,
  refreshStatus: controller.refreshStatus,
  enableLock: controller.enableLock,
  verify: controller.verify,
  disableLock: controller.disableLock,
  lockNow: controller.lockNow,
  useAnotherWay: controller.useAnotherWay,
  logout: controller.logout,
  retryAfterBlock: controller.retryAfterBlock,
  dismissNotice: controller.dismissNotice,
  openEnrollmentSettings: controller.openEnrollmentSettings,
  handleAppHidden: controller.handleAppHidden,
  handleAppVisible: controller.handleAppVisible,
}

export type { AppLockState }
