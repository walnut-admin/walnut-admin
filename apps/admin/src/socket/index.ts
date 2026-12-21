import { describeSessionEndNotice } from '@walnut/error-presentation'
import { io } from 'socket.io-client'
import { useAppEnvProxy } from '@/hooks/app/useAppEnv'
import { AppSocketEvents } from '@/socket/event'
import { useAppStoreFingerprint } from '@/store/modules/app/app-fingerprint'
import { useAppStoreLocale } from '@/store/modules/app/app-locale'
import { useStoreCompForceQuit } from '@/store/modules/component/comp-force-quit'
import { getAccessTokenValue } from '@/store/modules/user/access-token'
import { rememberLoginNotice } from '@/utils/http/business/error-flow-state'
import { loginNoticeFromSessionEnd } from '@/utils/http/business/error-presentation'
import { attachSocketConnectionLogging, buildAppSocketClientOptions } from './connection'
import { createForceQuitHandler } from './force-quit'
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

  // 浏览器 WebSocket 不透传 extraHeaders：AT / 指纹经 Socket.IO `auth` 握手载荷发送
  // （每次重连读取最新 token），服务端中间件保留 header 回退兼容 Node 客户端。
  const socket = io(
    url,
    buildAppSocketClientOptions({
      path,
      getToken: getAccessTokenValue,
      getFingerprint: () => appStoreFingerprint.getFingerprint,
      getLanguage: () => appStoreLocale.getLocale,
    }),
  )

  setSocketInstance(socket)

  attachSocketConnectionLogging(socket)

  socket.on('error', (err) => {
    console.error('[Socket] Error:', err)
  })

  // 服务端发 FORCE_QUIT 时 RT / 会话已被撤销：立即退出只清本地（Signout(false)），
  // 不再调 signout API（旧实现在这里 Signout() 造成重复 signout → 40102）。
  const handleForceQuit = createForceQuitHandler({
    log: (strategy) => console.log('[Socket] FORCE_QUIT received:', strategy),
    signoutLocally: async () => {
      // socket 只带 strategy、不带 revokeReason：强制下线统一按 forceQuit 文案落登录页一次性 banner。
      // F5：该提示是「通用原因」（低优先级）；同会话已记录的具体终态原因（40109/40121 等）不会被覆盖。
      rememberLoginNotice(
        loginNoticeFromSessionEnd(describeSessionEndNotice({ revokeReason: 'forceQuitOnline' })),
      )
      // 只有这一路需要 user-auth store：在事件回调里动态取，模块求值图里不出现这条边
      const { useAppStoreUserAuth } = await import('@/store/modules/user/user-auth')
      await useAppStoreUserAuth().Signout(false)
    },
    openCountdownModal: (showQuitButton) => {
      useStoreCompForceQuit().onOpenForceQuitModal(showQuitButton)
    },
  })

  // 注册 FORCE_QUIT 事件
  socket.on(AppSocketEvents.FORCE_QUIT, async (payload) => {
    // 只处理当前活跃 socket 的事件：destroySocket 后旧实例的迟到事件不得触发登出
    if (getSocketInstance() !== socket) {
      return
    }
    await handleForceQuit(payload)
  })

  // 重新注册所有已注册的事件
  getSocketEventHandlers().forEach((handler, event) => {
    socket.on(event, handler)
    console.info(`[Socket] Re-registered event: ${event}`)
  })

  console.info('[Socket] Initialized successfully')
  return Promise.resolve(socket)
}
