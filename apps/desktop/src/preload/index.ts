import { contextBridge, ipcRenderer } from 'electron'
import { IPC_GET_VERSION } from '../shared/ipc'

/**
 * 暴露给站点的壳 API。
 *
 * 注意：`app` 在 sandbox 化的 preload 里不可用（preload 只有 contextBridge / ipcRenderer 等
 * 有限能力），所以版本号经 IPC 向主进程取 —— 对站点而言仍是 `desktop.getVersion()`，
 * 返回 Promise<string>。
 */
const desktop = {
  getVersion: (): Promise<string> => ipcRenderer.invoke(IPC_GET_VERSION) as Promise<string>,
}

contextBridge.exposeInMainWorld('desktop', desktop)

export type DesktopApi = typeof desktop
