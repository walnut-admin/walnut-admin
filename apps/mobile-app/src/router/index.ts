import type { RouteRecordRaw, RouterHistory } from 'vue-router'
import { createRouter, createWebHashHistory } from 'vue-router'
import { sessionStore } from '@/api'
import { canUseQrConfirm, getSessionRealm } from '@/session/session'
import HomeView from '@/views/home/index.vue'
import LoginView from '@/views/login/index.vue'

/**
 * 最小路由表：登录 / 首页 / 个人资料 / 扫码确认。
 *
 * hash history 是 Capacitor 的稳妥默认。单载体：`/profile` 与 `/scan` 始终注册，登录后的
 * admin / app 会话都可进入（同域确认由服务端按票校验；未登录 / 非法 realm 重定向）。
 */
export const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/login' },
  { path: '/login', name: 'login', component: LoginView },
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
