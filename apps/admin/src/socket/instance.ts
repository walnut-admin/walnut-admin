import type { IWalnutAdminSocketEvents } from '@walnut/contract/socket'
import type { Socket } from 'socket.io-client'
import { AppSocketEvents } from '@/socket/event'

/**
 * socket 连接的**可变状态与生命周期**（叶子模块：不 import 任何 store）。
 *
 * 为什么从 `socket/index.ts` 拆出来（循环依赖治理）：`user-auth` 的 `Signout` /
 * `ExecuteAfterSwitchRole()` 要 `destroySocket()`，而 `socket/index.ts` 的 `setupSocket()` 要读
 * user-auth store —— 两边都模块级 import 就是 `user-auth ↔ socket` 循环。把「句柄 + 事件表 +
 * 销毁」放到没有 store 依赖的本文件后，user-auth 只依赖它，反向的那条边只剩 `setupSocket`
 * 一处、方向单一。
 *
 */
let socket: Socket | null = null

// 事件处理器映射表
const eventHandlers: Map<IWalnutAdminSocketEvents, (payload: any) => void> = new Map()

export function getSocketInstance() {
  return socket
}

export function setSocketInstance(payload: Socket | null) {
  socket = payload
}

export function getSocketEventHandlers() {
  return eventHandlers
}

/**
 * 注册事件处理器（可以在 Vue 组件中调用）
 */
export function registerSocketEvent(
  event: IWalnutAdminSocketEvents,
  handler: (payload: any) => void,
) {
  eventHandlers.set(event, handler)

  // 如果 socket 已经初始化，立即注册
  if (socket) {
    socket.on(event, handler)
  }
}

/**
 * 取消注册事件
 */
export function unregisterSocketEvent(event: IWalnutAdminSocketEvents) {
  const handler = eventHandlers.get(event)
  if (handler && socket) {
    socket.off(event, handler)
  }
  eventHandlers.delete(event)
}

export function destroySocket() {
  const target = socket
  if (!target) {
    return
  }
  Object.values(AppSocketEvents).forEach((event) => {
    unregisterSocketEvent(event)
  })
  // 先摘模块句柄并移除全部监听（含直接挂载的 FORCE_QUIT），再断开：角色自切换窗口里
  // 服务端 bump 授权版本会立刻推 FORCE_QUIT；监听若还活着会触发 Signout 撤销 RT。
  socket = null
  target.removeAllListeners()
  target.disconnect()
  console.info('[Socket] Disconnected')
}
