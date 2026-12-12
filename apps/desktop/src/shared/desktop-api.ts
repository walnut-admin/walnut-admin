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

/** 深链白名单里的三条路径（与主进程解析器的 route 一一对应）。 */
export type DesktopDeepLinkRoute = 'auth/device' | 'auth/qr' | 'qr/confirm'

/**
 * `walnut-admin://auth/device?intent=...&challenge=...` 投递给 renderer 的形状。
 *
 * intent / challenge 是公开值（没有 verifier 换不到会话），可以进 renderer；
 * `ref` 是主进程日志同款的 sha256 摘要（前 8 字节），只用于关联排查。
 */
export interface DesktopAuthDeviceDeepLink {
  route: 'auth/device'
  intent: string
  challenge: string
  ref: string
}

/**
 * ticket 类深链（`auth/qr` / `qr/confirm`）投递给 renderer 的形状。
 *
 * **ticket 不进 renderer**：这里只有摘要 `ref`。raw URL / query / fragment 一律不过 IPC。
 */
export interface DesktopTicketDeepLink {
  route: 'auth/qr' | 'qr/confirm'
  ref: string
}

/** 主进程 → renderer 的深链事件（`desktop.onDeepLink()` 的回调参数）。 */
export type DesktopDeepLink = DesktopAuthDeviceDeepLink | DesktopTicketDeepLink
