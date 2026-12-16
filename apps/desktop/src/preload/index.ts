import { contextBridge, ipcRenderer } from 'electron'
import { createDesktopApi } from './api'

export type { DesktopApi } from './api'

/**
 * 暴露给站点的壳 API（shim 单模块）。
 *
 * 注意：`app` 在 sandbox 化的 preload 里不可用（preload 只有 contextBridge / ipcRenderer 等
 * 有限能力），所以版本号 / 环境信息经 IPC 向主进程取 —— 对站点而言仍是同步的纯读 API，
 * 返回 Promise。
 *
 * 新增能力只加字段、不改已发布字段的语义；站点不认识新字段时应能继续工作。
 */
const desktop = createDesktopApi(ipcRenderer)

contextBridge.exposeInMainWorld('desktop', desktop)
