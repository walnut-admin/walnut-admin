import { fileURLToPath, URL } from 'node:url'
import { defaultClientConditions } from 'vite'
import { defineConfig } from 'weapp-vite/config'

// Batch 1 最小骨架：只接 `@` 别名、workspace 包的 `source` 条件与源码根目录。
// Wot UI（S3）与 Tailwind 4（S4）的配置段留到 Batch 3 —— spike 已验形态，届时按需补。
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
  },
})
