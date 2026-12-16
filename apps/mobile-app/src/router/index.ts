import { createRouter, createWebHashHistory } from 'vue-router'
import { sessionStore } from '@/api'
import { canUseQrConfirm, getSessionRealm } from '@/session/session'
import HomeView from '@/views/home/index.vue'
import LoginView from '@/views/login/index.vue'

/**
 * 最小路由表：登录 / 首页 / 扫码确认。
 *
 * hash history 是 Capacitor 的稳妥默认。单载体：`/scan` 始终注册，登录后的 admin / app
 * 会话都可进入（同域确认由服务端按票校验；未登录 / 非法 realm 重定向回首页/登录页）。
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

  if (to.name === 'scan' && !canUseQrConfirm(getSessionRealm(session))) {
    return { name: 'home' }
  }

  return true
})
