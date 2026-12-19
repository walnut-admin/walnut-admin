import { createApp } from 'vue'
import { appLock } from '@/app-lock'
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

  createApp(App).use(router).mount('#app')
}

void bootstrap()
