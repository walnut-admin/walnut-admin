import { defineWalnutVitestConfig } from '@walnut/vitest-config'

/**
 * 包级单测（node 环境）：纯 TS / 纯端口，不依赖 DOM / 浏览器 / wx。
 * 本包零运行时依赖（`@walnut/contract` 仅 type-only import），无需 alias。
 */
export default defineWalnutVitestConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
})
