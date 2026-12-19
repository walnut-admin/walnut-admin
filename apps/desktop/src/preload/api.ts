import type { IpcRenderer, IpcRendererEvent } from 'electron'
import type {
  DesktopDeepLink,
  DesktopDeviceDecisionResult,
  DesktopDeviceIntentEvent,
  DesktopDeviceKeyInfo,
  DesktopEnvironment,
  DesktopLoopbackStatus,
} from '../shared/desktop-api'
import { sanitizeDesktopDeepLinkEvent } from '../shared/deep-link-guard'
import {
  IPC_DEEP_LINK_EVENT,
  IPC_DEEP_LINK_READY,
  IPC_DEVICE_ATTACHED,
  IPC_DEVICE_CONFIRM,
  IPC_DEVICE_INTENT_EVENT,
  IPC_DEVICE_INTENT_READY,
  IPC_DEVICE_KEY_INFO,
  IPC_GET_ENVIRONMENT,
  IPC_GET_LOOPBACK_STATUS,
  IPC_GET_VERSION,
  IPC_NOTIFY,
} from '../shared/ipc'

/** preload 实际使用的 ipcRenderer 最小面（单测用替身，不依赖 Electron 运行时）。 */
export type DesktopIpcRenderer = Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>

/**
 * 创建暴露给站点的壳 API：深链事件在 preload 里再校验 / 重建，非法载荷直接丢弃且不打印原文；
 * QR ticket 只交给 `onDeepLink` 监听器（不存储、不写日志）。ready 握手在本 preload 上下文
 * 里只在首个订阅者出现时发一次，reload 后标志复位。
 */
export function createDesktopApi(ipc: DesktopIpcRenderer) {
  let deepLinkReadySignaled = false
  /** 设备登录 ready 与深链独立：两条订阅通道可以分别出现 / reload。 */
  let deviceIntentReadySignaled = false

  return {
    getVersion: (): Promise<string> => ipc.invoke(IPC_GET_VERSION) as Promise<string>,
    getEnvironment: (): Promise<DesktopEnvironment> =>
      ipc.invoke(IPC_GET_ENVIRONMENT) as Promise<DesktopEnvironment>,
    /**
     * 本机 loopback 诊断状态（固定端口尝试 / 发现面可用性 / 降级原因）。
     * 只读且无副作用；返回形状是白名单，不含上游地址、文件路径、密钥或 token。
     */
    getLoopbackStatus: (): Promise<DesktopLoopbackStatus> =>
      ipc.invoke(IPC_GET_LOOPBACK_STATUS) as Promise<DesktopLoopbackStatus>,
    /**
     * 系统通知（最小封装）。标题 / 正文由调用方给，主进程只做类型与长度兜底；
     * 站点不用它时完全无害（不注册任何监听）。
     */
    notify: (title: string, body: string): Promise<void> =>
      ipc.invoke(IPC_NOTIFY, { title, body }) as Promise<void>,
    /**
     * 订阅深链事件；主进程只投递已解析、已白名单化的形状（见 `DesktopDeepLink`）。
     * `auth/qr` / `qr/confirm` 的 ticket 只经此通道交给壳内 QR 处理逻辑；调用方只能在内存里
     * 使用并在使用 / 出错后清除，不得写入 URL / 存储 / 日志。
     * 返回取消订阅函数；首个订阅者出现时向主进程发 ready 握手，冷启动排队项随后按序到达。
     */
    onDeepLink: (listener: (link: DesktopDeepLink) => void): (() => void) => {
      if (typeof listener !== 'function')
        throw new TypeError('[desktop] onDeepLink 的 listener 必须是函数')

      const handler = (_event: IpcRendererEvent, payload: unknown): void => {
        const link = sanitizeDesktopDeepLinkEvent(payload)
        if (link === null) {
          // 不记录 payload / 原始 URL / ticket。
          console.error('[desktop] 丢弃非法 deep link 事件')
          return
        }
        listener(link)
      }
      ipc.on(IPC_DEEP_LINK_EVENT, handler)

      if (!deepLinkReadySignaled) {
        deepLinkReadySignaled = true
        // 握手失败（主进程未注册 / 来源校验拒绝）不能静默：复位标志，下一个订阅者重试。
        void Promise.resolve(ipc.invoke(IPC_DEEP_LINK_READY)).catch((error: unknown) => {
          deepLinkReadySignaled = false
          console.error('[desktop] deep link ready 握手失败', error)
        })
      }

      return () => {
        ipc.removeListener(IPC_DEEP_LINK_EVENT, handler)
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
      ipc.on(IPC_DEVICE_INTENT_EVENT, handler)

      if (!deviceIntentReadySignaled) {
        deviceIntentReadySignaled = true
        void Promise.resolve(ipc.invoke(IPC_DEVICE_INTENT_READY)).catch((error: unknown) => {
          deviceIntentReadySignaled = false
          console.error('[desktop] device intent ready 握手失败', error)
        })
      }

      return () => {
        ipc.removeListener(IPC_DEVICE_INTENT_EVENT, handler)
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
      ipc.invoke(IPC_DEVICE_CONFIRM, {
        intentId,
        decision,
      }) as Promise<DesktopDeviceDecisionResult>,
    /** 通知主进程：壳内会话已完成 attach（主进程会刷新匿名摘要；摘要不含账号）。 */
    notifyDeviceIntentAttached: (intentId: string): Promise<boolean> =>
      ipc.invoke(IPC_DEVICE_ATTACHED, { intentId }) as Promise<boolean>,
    /**
     * 读取本机设备公钥 / 注册状态（壳内 renderer 用它的 publicKey 调注册端点）。
     * 只返回公开材料，绝不含私钥或文件路径。
     */
    getDeviceKeyInfo: (): Promise<DesktopDeviceKeyInfo> =>
      ipc.invoke(IPC_DEVICE_KEY_INFO) as Promise<DesktopDeviceKeyInfo>,
  }
}

export type DesktopApi = ReturnType<typeof createDesktopApi>
