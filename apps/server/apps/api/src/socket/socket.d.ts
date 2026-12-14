import type { Socket } from 'socket.io'
import type { IWalnutAdminSocketEventDataMap, WalnutAdminSocketEvents } from './socket.const'

// Server -> Client 事件（服务端发送给客户端）
interface ISocketServerToClientEvents {
  // 显式定义每个事件 - 不使用映射类型
  [WalnutAdminSocketEvents.LOCK]: (
    data: IWalnutAdminSocketEventDataMap[typeof WalnutAdminSocketEvents.LOCK],
  ) => void
  [WalnutAdminSocketEvents.UNLOCK]: (
    data: IWalnutAdminSocketEventDataMap[typeof WalnutAdminSocketEvents.UNLOCK],
  ) => void
  [WalnutAdminSocketEvents.FORCE_QUIT]: (
    data: IWalnutAdminSocketEventDataMap[typeof WalnutAdminSocketEvents.FORCE_QUIT],
  ) => void
}

// Client -> Server 事件：本命名空间只做服务端推送（LOCK / UNLOCK / FORCE_QUIT），
// 客户端不向服务端发业务事件；原 dev 遗留的 `hello` 已随 C0 死物清理解除。
interface ISocketClientToServerEvents {}

// 服务器之间的事件（集群模式下使用）
interface ISocketInterServerEvents {
  ping: () => void
}

// Socket 实例上挂载的自定义数据
interface ISocketData {
  userId: string
  deviceId: string
  fingerprint: string
  /**
   * AT 的会话 id（32 hex）。P2 收口：会话撤销事件带 sessionId 时按它精确断开 ——
   * 同设备多端 / 同用户多设备时不再误伤其它在线会话。滚动发布窗口的旧 AT 可能没有
   * sid，此时回落为空串，只参与 device / user 维度的匹配。
   */
  sid: string
  /**
   * R3-B1：握手时 AT 的授权版本（`av`）。socket reconcile 直接与
   * `AUTH:USER:VERSION:<userId>` 比较，不需要重新解析 AT；旧 AT 缺省为 0。
   */
  av: number
  /** R3-B1：reconcile 判定口径的一部分（旧 AT / 旧会话按 admin 兼容） */
  realm: string
  /** R3-B1：客户端类型（旧 AT / 旧会话按 admin-web 兼容） */
  ct: string
}

type ISocket = Socket<
  ISocketClientToServerEvents,
  ISocketServerToClientEvents,
  ISocketInterServerEvents,
  ISocketData
>
