import { defineWalnutVitestConfig } from '@walnut/vitest-config'

// 纯逻辑单测：fetch adapter 的 URL 映射与 dev 代理表。
// 不引入 jsdom —— 这些函数不碰 DOM，node 环境足够。
export default defineWalnutVitestConfig({
  coverageInclude: ['src', 'build'],
  test: {
    include: ['src/**/*.test.ts', 'build/**/*.test.ts'],
  },
})
