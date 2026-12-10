import { defineWalnutVitestConfig } from '@walnut/vitest-config'

export default defineWalnutVitestConfig({
  // 机制包只跑 Node 环境（不碰 DOM / Vue）；测试与源码同目录（共享预设的缺省 include）。
  // 覆盖率只统计产品源码：把 co-located 的 *.test.ts 从分母里排掉，否则数字会被测试自身抬高。
  test: {
    coverage: {
      provider: 'v8',
      include: ['src'],
      // types.ts 只有 interface / declare module，没有可执行语句（编译产物为空），
      // 把它算进分母只会得到一条误导性的 0%。
      exclude: ['src/**/*.test.ts', 'src/types.ts'],
    },
  },
})
