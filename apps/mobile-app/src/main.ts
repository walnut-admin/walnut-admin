import { createApp } from 'vue'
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

  createApp(App).use(router).mount('#app')
}

void bootstrap()
