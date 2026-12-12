import { createRouter, createWebHashHistory } from 'vue-router'
import { sessionStore } from '@/api'
import HomeView from '@/views/home/index.vue'
import LoginView from '@/views/login/index.vue'
import ScanView from '@/views/scan/index.vue'

/**
 * 最小路由表：登录 / 会话首页 / 扫码占位（M2）。
 *
 * 用 hash history：Capacitor 打包产物从 `file://` / `https://localhost` 加载，
 * history 模式在原生壳里需要额外的 fallback 配置；hash 是 Capacitor 的稳妥默认。
 */
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/login' },
    { path: '/login', name: 'login', component: LoginView },
    { path: '/home', name: 'home', component: HomeView },
    { path: '/scan', name: 'scan', component: ScanView },
    { path: '/:pathMatch(.*)*', redirect: '/login' },
  ],
})

router.beforeEach((to) => {
  const hasSession = sessionStore.hasSession()

  if (!hasSession && to.name !== 'login') {
    return { name: 'login' }
  }

  if (hasSession && to.name === 'login') {
    return { name: 'home' }
  }

  return true
})
