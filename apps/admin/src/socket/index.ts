import type { IWalnutAdminConstAppSettingForceQuitStrategy } from '@walnut/contract/setting'
import type { IWalnutAdminSocketEventDataMap } from '@walnut/contract/socket'
import { WalnutAdminConstAppSettingForceQuitStrategy as ForceQuitStrategy } from '@walnut/contract/setting'
import { io } from 'socket.io-client'
import { AppConstRequestHeaders } from '@/const/app'
import { useAppEnvProxy } from '@/hooks/app/useAppEnv'
import { AppSocketEvents } from '@/socket/event'
import { useAppStoreFingerprint } from '@/store/modules/app/app-fingerprint'
import { useAppStoreLocale } from '@/store/modules/app/app-locale'
import { useStoreCompForceQuit } from '@/store/modules/component/comp-force-quit'
import { getAccessTokenValue } from '@/store/modules/user/access-token'
import { getSocketEventHandlers, getSocketInstance, setSocketInstance } from './instance'

// 连接的句柄 / 事件表 / 销毁逻辑在 `./instance`（叶子模块）：user-auth 只依赖它，
// 本文件反向依赖一次 user-auth（仅 FORCE_QUIT 的登出），方向单一不构成循环。
export { destroySocket, registerSocketEvent, unregisterSocketEvent } from './instance'

const { ws } = useAppEnvProxy()
const useProxy = +ws[0] === 1
const url = useProxy ? `/${ws[4]}` : `${ws[2]}/${ws[4]}`
const path = useProxy ? ws[1] : ws[3]

export function setupSocket() {
  const existing = getSocketInstance()
  if (existing) {
    console.info('[Socket] Already initialized')
    return Promise.resolve(existing)
  }

  // 登录态直接读持久化原语（同一枚 ref），不走 user-auth store：store 模块 import 本文件
  // （`Signout` 要 destroySocket），反向 import store 会成环。
  const appStoreLocale = useAppStoreLocale()
  const appStoreFingerprint = useAppStoreFingerprint()

  const socket = io(url, {
    path,
    withCredentials: true,
    // 多副本 / 无 sticky LB：直接 websocket，避免 polling 握手跨实例导致 400 / 反复重连。
    transports: ['websocket'],
    extraHeaders: {
      [AppConstRequestHeaders.AUTHORIZATION]: `Bearer ${getAccessTokenValue()}`,
      [AppConstRequestHeaders.LANGUAGE]: appStoreLocale.getLocale,
      [AppConstRequestHeaders.FINGERPRINT]: appStoreFingerprint.getFingerprint,
    },
  })

  setSocketInstance(socket)

  socket.on('connect', () => {
    console.info('[Socket] Connected')
  })

  socket.on('error', (err) => {
    console.error('[Socket] Error:', err)
  })

  // 注册 FORCE_QUIT 事件
  socket.on(
    AppSocketEvents.FORCE_QUIT,
    async (payload: IWalnutAdminSocketEventDataMap['force:quit']) => {
      // 只处理当前活跃 socket 的事件：destroySocket 后旧实例的迟到事件不得触发登出
      if (getSocketInstance() !== socket) {
        return
      }
      console.log('[Socket] FORCE_QUIT received:', payload.strategy)

      const strategyMap: Record<
        IWalnutAdminConstAppSettingForceQuitStrategy,
        () => Promise<void> | void
      > = {
        // 只有这一路需要 user-auth store：在事件回调里动态取，模块求值图里不出现这条边
        [ForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT]: async () => {
          const { useAppStoreUserAuth } = await import('@/store/modules/user/user-auth')
          await useAppStoreUserAuth().Signout()
        },
        [ForceQuitStrategy.FORCE_COUNTDOWN_MODAL]: () => {
          useStoreCompForceQuit().onOpenForceQuitModal()
        },
        [ForceQuitStrategy.MANUAL_COUNTDOWN_MODAL]: () => {
          useStoreCompForceQuit().onOpenForceQuitModal(true)
        },
      }

      const handler = strategyMap[payload.strategy]
      if (handler) await handler()
    },
  )

  // 重新注册所有已注册的事件
  getSocketEventHandlers().forEach((handler, event) => {
    socket.on(event, handler)
    console.info(`[Socket] Re-registered event: ${event}`)
  })

  console.info('[Socket] Initialized successfully')
  return Promise.resolve(socket)
}
