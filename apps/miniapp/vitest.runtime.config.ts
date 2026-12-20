import { defineWalnutVitestConfig } from '@walnut/vitest-config'

// 小程序 headless runtime：真实 weapp-vite 编译 + @mpcore/test 模拟器（S9 /）。
// 产物由 globalSetup 编译一次、9 个 spec 经 harness 复用；spec 间无共享状态，可按文件并行（上限 4 worker）。
export default defineWalnutVitestConfig({
  coverageInclude: false,
  test: {
    include: ['test/runtime/**/*.spec.ts'],
    globalSetup: ['./test/runtime/global-setup.ts'],
    fileParallelism: true,
    maxWorkers: 4,
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
})
