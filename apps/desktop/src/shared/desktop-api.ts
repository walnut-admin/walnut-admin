/**
 * preload 暴露给站点的只读环境信息（`desktop.getEnvironment()` 的返回形状）。
 *
 * 与 `desktop.getVersion()` 同属「壳↔站点版本协商」的契约面：站点据此判断壳能力 / 平台，
 * 新增字段只增不改（老站点不认识新字段没关系，删字段才会破坏兼容窗口）。
 */
export interface DesktopEnvironment {
  /** 壳版本（package.json 的 version，随 fixed 组锁步） */
  appVersion: string
  /** Electron 运行时版本 */
  electron: string
  /** Chromium 版本 */
  chrome: string
  /** Electron 内置 Node 版本 */
  node: string
  /** `process.platform`（win32 / darwin / linux…） */
  platform: string
  /** `process.arch`（x64 / arm64…） */
  arch: string
}
