import { defineWalnutVitestConfig } from '@walnut/vitest-config'

export default defineWalnutVitestConfig({
  // 业务层 core 只跑 Node 环境（无 DOM / Vue）；行为测试与源码同目录。
  // `__tests__/` 放读源码的结构边界守卫（sign-sdk 唯一例外 / 无 DOM·axios·auth SDK）——
  // 这类测试要 node:fs 与相对路径扫描，不进 tsconfig 的 src 类型面（同 utils-core 的 entries drift）。
  test: {
    include: ['src/**/*.test.ts', '__tests__/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src'],
      exclude: ['src/**/*.test.ts', 'src/types.ts'],
    },
  },
})
