import type { UserConfig } from 'vite'
import { resolve } from 'node:path'
import process from 'node:process'
import { defineConfig } from 'electron-vite'

// 三段的产物全部落 dist/（turbo 的 build.outputs 已覆盖 dist/**）：
//   · main    → dist/main/index.js    （CJS：package.json 没有 "type": "module"）
//   · preload → dist/preload/index.js （CJS；sandbox 下的 preload 不支持 ESM）
//   · renderer→ dist/renderer/index.html
// renderer 的 outDir 必须是绝对路径：Vite 的相对 outDir 是按 renderer root（src/renderer）解析的，
// 写成 'dist/renderer' 会落进 src/renderer/dist/renderer。
const rendererConfig: UserConfig = {
  build: {
    outDir: resolve(process.cwd(), 'dist/renderer'),
    emptyOutDir: true,
  },
}

export default defineConfig({
  main: {
    build: { outDir: 'dist/main' },
  },
  preload: {
    build: { outDir: 'dist/preload' },
  },
  renderer: rendererConfig,
})
