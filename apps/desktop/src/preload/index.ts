import type { DesktopEnvironment } from '../shared/desktop-api'
import { contextBridge, ipcRenderer } from 'electron'
import { IPC_GET_ENVIRONMENT, IPC_GET_VERSION, IPC_NOTIFY } from '../shared/ipc'

/**
 * 暴露给站点的壳 API（shim 单模块，D3 的 Tauri 期权靠这条边界保留）。
 *
 * 注意：`app` 在 sandbox 化的 preload 里不可用（preload 只有 contextBridge / ipcRenderer 等
 * 有限能力），所以版本号 / 环境信息经 IPC 向主进程取 —— 对站点而言仍是同步的纯读 API，
 * 返回 Promise。
 *
 * 新增能力只加字段、不改已发布字段的语义；站点不认识新字段时应能继续工作。
 */
const desktop = {
  getVersion: (): Promise<string> => ipcRenderer.invoke(IPC_GET_VERSION) as Promise<string>,
  getEnvironment: (): Promise<DesktopEnvironment> =>
    ipcRenderer.invoke(IPC_GET_ENVIRONMENT) as Promise<DesktopEnvironment>,
  /**
   * 系统通知（最小封装）。标题 / 正文由调用方给，主进程只做类型与长度兜底；
   * 站点不用它时完全无害（不注册任何监听）。
   */
  notify: (title: string, body: string): Promise<void> =>
    ipcRenderer.invoke(IPC_NOTIFY, { title, body }) as Promise<void>,
}

contextBridge.exposeInMainWorld('desktop', desktop)

export type DesktopApi = typeof desktop
