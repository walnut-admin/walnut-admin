import { defineWalnutVitestConfig } from '@walnut/vitest-config'

// 小程序运行时的 **headless** 验证（S9 / D17）：
//   · `weapp-vite/test` 的 `buildTestArtifact()` 用真实 `weapp-vite.config.ts` 编译到临时产物目录
//     （`.weapp-vite/test-artifacts/`，已 gitignore），再由 `@mpcore/test` 的模拟器挂载页面；
//   · 不开 DevTools、不建浏览器 DOM、不依赖真实后端（网络由 `host.request` mock 提供）。
// 与 `test` 分开：这里要跑一次完整编译，耗时与纯逻辑单测不是一个量级，也不该进 `pnpm test`
// （turbo 的 test 任务不含它）。
export default defineWalnutVitestConfig({
  coverageInclude: false,
  test: {
    include: ['test/runtime/**/*.spec.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
})
