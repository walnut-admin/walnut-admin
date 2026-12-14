import { createRouter, createWebHashHistory } from 'vue-router'
import { sessionStore } from '@/api'
import { canUseAdminCapabilities, getSessionRealm } from '@/session/session'
import HomeView from '@/views/home/index.vue'
import LoginView from '@/views/login/index.vue'

/**
 * 最小路由表：登录 / 首页 / 扫码确认。
 *
 * hash history 是 Capacitor 的稳妥默认。单载体：`/scan` 始终注册，但只有 admin realm
 * 会话能进入；app realm 会被重定向回首页，fetch-client 也在请求层按 realm 拒绝 `/auth/qr`。
 */
const routes = [
  { path: '/', redirect: '/login' },
  { path: '/login', name: 'login', component: LoginView },
  { path: '/home', name: 'home', component: HomeView },
  {
    path: '/scan',
    name: 'scan',
    // 懒加载：相机 / 解码代码只在真正进入扫码页时才加载。
    component: () => import('@/views/scan/index.vue'),
  },
  { path: '/:pathMatch(.*)*', redirect: '/login' },
]

export const router = createRouter({
  history: createWebHashHistory(),
  routes,
})

router.beforeEach((to) => {
  const session = sessionStore.getSession()

  if (session === null && to.name !== 'login') {
    return { name: 'login' }
  }

  if (session !== null && to.name === 'login') {
    return { name: 'home' }
  }

  if (to.name === 'scan' && !canUseAdminCapabilities(getSessionRealm(session))) {
    return { name: 'home' }
  }

  return true
})
