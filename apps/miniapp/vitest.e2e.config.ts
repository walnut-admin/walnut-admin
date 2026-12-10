import { defineWalnutVitestConfig } from '@walnut/vitest-config'

// 微信开发者工具里的**真机链路**用例（automator）。与 `test` 分开：
//   1. 需要先 `build:weapp` 出 `dist/app.json`；automator 打开的是应用根目录
//      （`apps/miniapp`），由根目录 `project.config.json` 的 `miniprogramRoot: "dist/"` 找产物
//      —— weapp-vite 不往产物里复制 project.config.json（S10 / D17）。
//   2. 需要本机装了微信开发者工具并在设置里打开「安全设置 → CLI / HTTP 调用」；
//   3. 缺 `dist/app.json` 或缺工具时整组用例优雅 skip，不把环境缺失判成失败。
export default defineWalnutVitestConfig({
  test: {
    include: ['test/**/*.e2e.spec.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    // automator 的 launch 本身允许 180s（DevTools 冷启动）；hook 必须不早于它超时。
    hookTimeout: 180_000,
  },
})
