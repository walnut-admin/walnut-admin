import { fileURLToPath, URL } from 'node:url'
import { defaultClientConditions } from 'vite'
import { defineConfig } from 'weapp-vite/config'

// Batch 2：在最小骨架之上补 axios 所需的 Web Runtime 预置注入。
// Wot UI（S3）与 Tailwind 4（S4）的配置段仍留到 Batch 3 —— spike 已验形态，届时按需补。
export default defineConfig({
  resolve: {
    // 共享包（@walnut/contract / @walnut/types / @walnut/utils）的 exports 带 `source`
    // 条件，命中后直接吃包内 `src`，旧构建链的 alias + compile.include 双层 hack 不再需要。
    // 必须 spread Vite 的默认 client 条件：显式设置 `conditions` 会整体替换默认值。
    conditions: ['source', ...defaultClientConditions],
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    // 与 project.config.json 的 `miniprogramRoot` 保持一致；显式写出，不依赖 CLI 隐式推导。
    outDir: 'dist',
  },
  weapp: {
    srcRoot: 'src',
    // axios 依赖 fetch / XMLHttpRequest / AbortController 等 Web API。`usage` 模式由
    // Rolldown 按使用点注入（可 tree-shake，不写全局），Web Runtime 由 @wevu/web-apis
    // 提供 —— D17 / S6 已验证构建级可行，真实请求待 L1 DevTools。
    appPrelude: {
      mode: 'usage',
      webRuntime: true,
    },
  },
})
