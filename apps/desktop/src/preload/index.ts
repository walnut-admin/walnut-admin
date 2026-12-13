import type { IpcRendererEvent } from 'electron'
import type {
  DesktopDeepLink,
  DesktopDeviceDecisionResult,
  DesktopDeviceIntentEvent,
  DesktopDeviceKeyInfo,
  DesktopEnvironment,
} from '../shared/desktop-api'
import { contextBridge, ipcRenderer } from 'electron'
import {
  IPC_DEEP_LINK_EVENT,
  IPC_DEEP_LINK_READY,
  IPC_DEVICE_ATTACHED,
  IPC_DEVICE_CONFIRM,
  IPC_DEVICE_INTENT_EVENT,
  IPC_DEVICE_INTENT_READY,
  IPC_DEVICE_KEY_INFO,
  IPC_GET_ENVIRONMENT,
  IPC_GET_VERSION,
  IPC_NOTIFY,
} from '../shared/ipc'

/**
 * 深链 ready 只需在**本 preload 上下文**里发一次：首个订阅者出现就说明 renderer 已经开始
 * 消费事件；主进程收到后才把冷启动排队的项发过来。reload 后 preload 重新求值，标志复位。
 */
let deepLinkReadySignaled = false

/** 设备登录 ready 与深链独立：两条订阅通道可以分别出现 / reload。 */
let deviceIntentReadySignaled = false

/**
 * 暴露给站点的壳 API（shim 单模块， 的 Tauri 期权靠这条边界保留）。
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
  /**
   * 订阅深链事件；主进程只投递已解析、已脱敏的形状（ticket 类只带摘要 ref）。
   * 返回取消订阅函数；首个订阅者出现时向主进程发 ready 握手，冷启动排队项随后按序到达。
   */
  onDeepLink: (listener: (link: DesktopDeepLink) => void): (() => void) => {
    if (typeof listener !== 'function')
      throw new TypeError('[desktop] onDeepLink 的 listener 必须是函数')

    const handler = (_event: IpcRendererEvent, link: DesktopDeepLink): void => listener(link)
    ipcRenderer.on(IPC_DEEP_LINK_EVENT, handler)

    if (!deepLinkReadySignaled) {
      deepLinkReadySignaled = true
      // 握手失败（主进程未注册 / 来源校验拒绝）不能静默：复位标志，下一个订阅者重试。
      void ipcRenderer.invoke(IPC_DEEP_LINK_READY).catch((error: unknown) => {
        deepLinkReadySignaled = false
        console.error('[desktop] deep link ready 握手失败', error)
      })
    }

    return () => {
      ipcRenderer.removeListener(IPC_DEEP_LINK_EVENT, handler)
    }
  },
  /**
   * 订阅「待确认的设备登录 intent」。事件只含 `intentId + challenge + ref`（公开值），
   * renderer 收后用自己的 AT 调 detail / attach；对话框展示字段由主进程从服务端签名
   * 摘要获取，**不接受** renderer 提交的 origin / account / matchCode。
   */
  onDeviceIntent: (listener: (event: DesktopDeviceIntentEvent) => void): (() => void) => {
    if (typeof listener !== 'function')
      throw new TypeError('[desktop] onDeviceIntent 的 listener 必须是函数')

    const handler = (_event: IpcRendererEvent, intent: DesktopDeviceIntentEvent): void =>
      listener(intent)
    ipcRenderer.on(IPC_DEVICE_INTENT_EVENT, handler)

    if (!deviceIntentReadySignaled) {
      deviceIntentReadySignaled = true
      void ipcRenderer.invoke(IPC_DEVICE_INTENT_READY).catch((error: unknown) => {
        deviceIntentReadySignaled = false
        console.error('[desktop] device intent ready 握手失败', error)
      })
    }

    return () => {
      ipcRenderer.removeListener(IPC_DEVICE_INTENT_EVENT, handler)
    }
  },
  /**
   * 请求主进程弹原生确认框并签名。主进程只读 `intentId + decision`，任何额外展示字段
   * 都被忽略；返回值是 `{ keyId, signature, issuedAt, decision, ... }`（不含 token），
   * renderer 自己原样提交给服务端 approve / deny 端点。
   */
  confirmDeviceIntent: (
    intentId: string,
    decision: 'approve' | 'deny',
  ): Promise<DesktopDeviceDecisionResult> =>
    ipcRenderer.invoke(IPC_DEVICE_CONFIRM, {
      intentId,
      decision,
    }) as Promise<DesktopDeviceDecisionResult>,
  /** 通知主进程：壳内会话已完成 attach（主进程会刷新匿名摘要；摘要不含账号）。 */
  notifyDeviceIntentAttached: (intentId: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC_DEVICE_ATTACHED, { intentId }) as Promise<boolean>,
  /**
   * 读取本机设备公钥 / 注册状态（壳内 renderer 用它的 publicKey 调注册端点）。
   * 只返回公开材料，绝不含私钥或文件路径。
   */
  getDeviceKeyInfo: (): Promise<DesktopDeviceKeyInfo> =>
    ipcRenderer.invoke(IPC_DEVICE_KEY_INFO) as Promise<DesktopDeviceKeyInfo>,
}

contextBridge.exposeInMainWorld('desktop', desktop)

export type DesktopApi = typeof desktop
