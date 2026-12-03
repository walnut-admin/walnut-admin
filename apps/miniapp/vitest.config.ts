import { defineWalnutVitestConfig } from '@walnut/vitest-config'

// 微信小程序的**纯逻辑**单测：HTTP adapter 的 URL 映射 / 信封解包。
// 不引入 jsdom / Taro 运行时 —— adapter 用注入的 request 函数，单测不碰微信全局。
export default defineWalnutVitestConfig({
  coverageInclude: ['src'],
  test: {
    include: ['src/**/*.test.ts'],
  },
})
