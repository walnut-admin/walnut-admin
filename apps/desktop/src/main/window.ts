import type { BrowserWindowConstructorOptions } from 'electron'

export const WINDOW_TITLE = 'Walnut Admin'
export const WINDOW_WIDTH = 1280
export const WINDOW_HEIGHT = 800

/**
 * 主窗口参数（纯函数，便于单测守住安全默认值）。
 *
 * `preloadPath` 由调用方传入：本文件既被 Electron 主进程 import，也被 vitest 在纯 Node 里
 * import —— 不在模块顶层碰 `__dirname`，测试才不会依赖 Electron 运行时。
 */
export function createMainWindowOptions(preloadPath: string): BrowserWindowConstructorOptions {
  return {
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    title: WINDOW_TITLE,
    webPreferences: {
      preload: preloadPath,
      // 安全默认态（Electron 官方安全清单）：渲染层不拿 Node，preload 与页面隔离，
      // preload 跑在 sandbox 里。三者都不允许为「方便」关掉。
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  }
}
