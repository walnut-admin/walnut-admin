import { defineWalnutVitestConfig } from '@walnut/vitest-config'

// 微信开发者工具里的**真机链路**用例（automator）。与 `test` 分开：
//   1. 需要先 `build:weapp` 出 dist（projectPath 指向编译产物工程）；
//   2. 需要本机装了微信开发者工具并在设置里打开「安全设置 → CLI / HTTP 调用」；
//   3. 缺工具时整组用例优雅 skip，不把「没装工具」判成失败。
export default defineWalnutVitestConfig({
  test: {
    include: ['test/**/*.e2e.spec.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
})
