import { createRouter, createWebHashHistory } from 'vue-router'
import { sessionStore } from '@/api'
import { MOBILE_APP_TARGET_CONFIG } from '@/http/clientType'
import HomeView from '@/views/home/index.vue'
import LoginView from '@/views/login/index.vue'

/**
 * 最小路由表：登录 / 会话首页 / 扫码确认（M2，仅 admin-mobile）。
 *
 * 用 hash history：Capacitor 打包产物从 `file://` / `https://localhost` 加载，
 * history 模式在原生壳里需要额外的 fallback 配置；hash 是 Capacitor 的稳妥默认。
 *
 * `/scan` 只在 admin-mobile 形态注册：app 形态即使手动拼 hash 也只会命中兜底路由，
 * 配合 `clientType.ts` 对 `/auth/qr` 的静态禁止，扫码确认不会串到 C 端包。
 */
const routes = [
  { path: '/', redirect: '/login' },
  { path: '/login', name: 'login', component: LoginView },
  { path: '/home', name: 'home', component: HomeView },
  ...(MOBILE_APP_TARGET_CONFIG.allowsQrConfirm
    ? [
        {
          path: '/scan',
          name: 'scan',
          // 懒加载：相机 / 解码代码只在管理员 App 真正进入扫码页时才加载。
          component: () => import('@/views/scan/index.vue'),
        },
      ]
    : []),
  { path: '/:pathMatch(.*)*', redirect: '/login' },
]

export const router = createRouter({
  history: createWebHashHistory(),
  routes,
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
