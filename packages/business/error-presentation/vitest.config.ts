import { defineWalnutVitestConfig } from '@walnut/vitest-config'

export default defineWalnutVitestConfig({
  // 纯数据 + 纯函数：只需 Node 环境（无 DOM / Vue / 网络）。行为测试与源码同目录；
  // `__tests__/` 放读源码的结构边界守卫（仅依赖 @walnut/contract、无 UI/网络/DOM 全局、包卫生）。
  test: {
    include: ['src/**/*.test.ts', '__tests__/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src'],
      exclude: ['src/**/*.test.ts', 'src/types.ts'],
    },
  },
})
