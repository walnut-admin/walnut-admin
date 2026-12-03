import { resolve } from 'node:path'
import vue from '@vitejs/plugin-vue'
import { defineConfig, loadEnv } from 'vite'
import { buildDevProxyTable } from './build/proxy.ts'

/**
 * mobile-app 的 web 内核独立于 admin 的 Vite 插件表（D4）：
 * 这里只要 Vue 单文件组件 + 一条 dev 代理，不引 `@walnut/vite-config` 的整套业务插件
 * （iconify / 组件自动注册 / sentry / CSP 等都属于桌面端的耦合面）。
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, '')

  return {
    plugins: [vue()],

    resolve: {
      alias: {
        '@': resolve(import.meta.dirname, 'src'),
      },
    },

    server: {
      host: env.VITE_HOST || '127.0.0.1',
      port: Number(env.VITE_PORT) || 5173,
      strictPort: true,
      proxy: buildDevProxyTable(env),
    },

    build: {
      outDir: 'dist',
      emptyOutDir: true,
      target: 'esnext',
    },
  }
})
