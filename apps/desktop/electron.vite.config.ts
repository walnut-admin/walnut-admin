import type { UserConfig } from 'vite'
import { resolve } from 'node:path'
import process from 'node:process'
import { defineConfig } from 'electron-vite'

// 渲染层 dev server 的端口可由 `DESKTOP_DEV_RENDERER_PORT` 指定（`dev:smoke` 用它挑空闲端口）；
// 不设时走 Vite 默认（5173，被占用会自动顺延）。strictPort 刻意不开：首选端口在探测与监听
// 之间被抢占时，让 Vite 自己换一个，比整个冒烟失败更有用。
const rendererPort = Number(process.env.DESKTOP_DEV_RENDERER_PORT)

// 三段的产物全部落 dist/（turbo 的 build.outputs 已覆盖 dist/**）：
//   · main    → dist/main/index.js    （CJS：package.json 没有 "type": "module"）
//   · preload → dist/preload/index.js （CJS；sandbox 下的 preload 不支持 ESM）
//   · renderer→ dist/renderer/index.html
// renderer 的 outDir 必须是绝对路径：Vite 的相对 outDir 是按 renderer root（src/renderer）解析的，
// 写成 'dist/renderer' 会落进 src/renderer/dist/renderer。
const rendererConfig: UserConfig = {
  server: Number.isInteger(rendererPort) && rendererPort > 0 ? { port: rendererPort } : undefined,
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
