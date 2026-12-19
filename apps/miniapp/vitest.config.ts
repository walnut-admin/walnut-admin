import { fileURLToPath, URL } from 'node:url'
import { defineWalnutVitestConfig } from '@walnut/vitest-config'

// 微信小程序的**纯逻辑**单测：HTTP adapter 的 URL 映射 / 信封解包 / i18n 查表 / token 存取。
// 不引入 jsdom / 小程序运行时 —— 所有被测模块都不碰微信全局（storage / wx.request 走注入或
// 只在运行期调用）。`@` 别名与 `weapp-vite.config.ts` 的 `resolve.alias` 保持一致：vitest
const config = defineWalnutVitestConfig({
  coverageInclude: ['src'],
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.spec.ts', 'test/node/**/*.test.ts'],
  },
})

export default {
  ...config,
  resolve: {
    ...config.resolve,
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
}
