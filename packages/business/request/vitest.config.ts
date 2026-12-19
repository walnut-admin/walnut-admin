import { defineWalnutVitestConfig } from '@walnut/vitest-config'

export default defineWalnutVitestConfig({
  // 业务层 core 只跑 Node 环境（无 DOM / Vue）；测试与源码同目录（共用预设的默认 include）。
  // 覆盖率只统计产品源码：把 co-located 的 *.test.ts 从分母里排掉。
  test: {
    coverage: {
      provider: 'v8',
      include: ['src'],
      exclude: ['src/**/*.test.ts', 'src/types.ts'],
    },
  },
})
