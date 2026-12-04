import type { BrowserWindowConstructorOptions } from 'electron'

export const WINDOW_TITLE = 'Walnut Admin'
export const WINDOW_WIDTH = 1280
export const WINDOW_HEIGHT = 800

/**
 * 主窗口的持久化分区：cookie / localStorage / IndexedDB 都落在这个 partition 下，
 * 与壳层（默认 session）和其它端（浏览器）互不干扰；`persist:` 前缀保证重启后保留登录态。
 */
export const DESKTOP_SESSION_PARTITION = 'persist:desktop'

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
      // P2：站点（admin dist）跑在独立持久分区里，cookie 天然随关机/重启保留。
      partition: DESKTOP_SESSION_PARTITION,
    },
  }
}
