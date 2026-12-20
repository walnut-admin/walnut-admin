import type { RouteRecordRaw, RouterHistory } from 'vue-router'
import { createRouter, createWebHashHistory } from 'vue-router'
import { sessionStore } from '@/api'
import { decodeAccessTokenPayload } from '@/session/jwt'
import { mfaStepUpTracker } from '@/session/mfa-step-up'
import { canUseQrConfirm, getSessionRealm } from '@/session/session'
import HomeView from '@/views/home/index.vue'
import LoginView from '@/views/login/index.vue'
import { resolvePostLoginMfaDecision } from '@/views/login/login-flow'

/**
 * 最小路由表：登录 / 首页 / 个人资料 / 扫码确认。
 *
 * hash history 是 Capacitor 的稳妥默认。单载体：`/profile` 与 `/scan` 始终注册，登录后的
 * admin / app 会话都可进入（同域确认由服务端按票校验；未登录 / 非法 realm 重定向）。
 */
export const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/login' },
  { path: '/login', name: 'login', component: LoginView },
  {
    // 40118（账号锁定）：请求层 onAccountLocked → replace 进入；只读本地服务端文案 + 返回登录。
    path: '/account-locked',
    name: 'account-locked',
    component: () => import('@/views/account-locked/index.vue'),
  },
  {
    // 40119（敏感操作 step-up）：StepUpPort push 进入；用户确认后重放原请求一次。
    // 与登录 MFA（40114/40115）不共用页面 / 流程。
    path: '/step-up',
    name: 'step-up',
    component: () => import('@/views/step-up/index.vue'),
  },
  {
    // R2-B 旧签名密钥丢失恢复：自动 reset 被拒 / 个人资料页入口 push 进入；内联 MFA 或重新登录。
    // 只对已登录会话可达（未登录由守卫送回登录页）。
    path: '/sign-recovery',
    name: 'sign-recovery',
    component: () => import('@/views/sign-recovery/index.vue'),
  },
  { path: '/home', name: 'home', component: HomeView },
  {
    path: '/profile',
    name: 'profile',
    // 懒加载：资料表单只在真正进入资料页时加载。
    component: () => import('@/views/profile/index.vue'),
  },
  {
    path: '/scan',
    name: 'scan',
    // 懒加载：相机 / 解码代码只在真正进入扫码页时才加载。
    component: () => import('@/views/scan/index.vue'),
  },
  { path: '/:pathMatch(.*)*', redirect: '/login' },
]

/** 创建独立路由器实例（生产用 hash history；测试注入 memory history）。 */
export function createMobileRouter(history: RouterHistory = createWebHashHistory()) {
  const instance = createRouter({ history, routes })

  instance.beforeEach((to) => {
    const session = sessionStore.getSession()

    if (session === null && to.name !== 'login') {
      return { name: 'login' }
    }

    // F3：AT 的 `mfaVerified` 是设备信任语义（trusted=false 的 TOTP 成功后轮换 AT 仍为 false）；
    // 只对没有本地 step-up 完成标记（或标记已过期）的 verify 会话送回登录页，避免误伤已测会话。
    if (
      session !== null &&
      resolvePostLoginMfaDecision(decodeAccessTokenPayload(session.accessToken)) === 'verify' &&
      !mfaStepUpTracker.isVerified(session)
    ) {
      return to.name === 'login' ? true : { name: 'login' }
    }

    if (session !== null && to.name === 'login') {
      return { name: 'home' }
    }

    if (to.name === 'scan' && !canUseQrConfirm(getSessionRealm(session))) {
      return { name: 'home' }
    }

    return true
  })

  return instance
}

export const router = createMobileRouter()
