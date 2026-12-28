import { defineWalnutVitestConfig } from '@walnut/vitest-config'

// 微信开发者工具里的**真机链路**用例（automator）。与 `test` 分开：
//   1. 需要先 `build:weapp` 出 `dist/app.json`；automator 打开的是应用根目录
//      （`apps/miniapp`），由根目录 `project.config.json` 的 `miniprogramRoot: "dist/"` 找产物
export default defineWalnutVitestConfig({
  test: {
    include: ['test/**/*.e2e.spec.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    // automator 的 launch 本身允许 300s（DevTools 冷启动 + 重负载编译）；hook 必须不早于它超时。
    hookTimeout: 300_000,
  },
})
