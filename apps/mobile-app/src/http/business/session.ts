import type { BusinessFetchRequestConfig } from '@walnut/request/fetch'
import type {
  SessionCredentials,
  SessionEndReason,
  SessionPort,
  SessionSnapshot,
} from '@walnut/request/types'
import type { MobileSigningPort } from '@/crypto/mobile-crypto-session'
import type { MobileSessionKeySession } from '@/crypto/session-key/session'
import type { MobileAuthClient, MobileSessionClearedReason } from '@/session/auth-client'
import type { SessionStore } from '@/session/session'
import { AuthRoutes } from '@walnut/contract'
import {
  createMobileAuthClient,
  isTerminalMobileRefreshError,
  registerMobileAuthClient,
} from '@/session/auth-client'
import { rememberMobileSessionEndNoticeFromError } from './session-end-notice'

export type SessionClearedReason = MobileSessionClearedReason

export interface MobileSessionBridgeDeps {
  store: SessionStore
  now: () => number
  /** 已归一的请求函数（同一个 fetch 适配器客户端）；refresh / signout 也走它。 */
  request: <T = unknown>(config: BusinessFetchRequestConfig) => Promise<T>
  /** Round6 登录后 RSA 握手 + 浏览器式签名材料端口（替代旧 signKey 协调器）。 */
  signing: MobileSigningPort
  /**
   * Sign v3 会话 P-256 编排：登出时先 best-effort revoke 当前 key 再清会话。
   * 缺省（旧单测）按无 v3 处理；生产组合根（fetch-client）必传。
   */
  sessionKey?: Pick<MobileSessionKeySession, 'revokeForLogout'>
  onCleared?: (reason: SessionClearedReason) => void
}

export interface MobileSessionBridge {
  port: SessionPort
  /** `@walnut/auth-sdk` 会话状态机（测试 / 诊断用；页面不要直接消费）。 */
  authClient: MobileAuthClient
  /** 直接刷新：SDK 单飞 / 陈旧守卫 + 旧 `clearOnFailure` 失败矩阵（能力拒绝保留、终态清态）。 */
  refresh: (options?: { clearOnFailure?: boolean }) => Promise<void>
  /** body RT 撤服务端会话（best-effort）后清本地。 */
  signout: () => Promise<void>
  /** endSession 的 revoke 步骤：body RT best-effort 撤会话，错误全吞。 */
  revokeQuietly: () => Promise<void>
  /** 旧 `onSessionExpired` 映射（保留导出；清理回调现在由 SDK `session:cleared` 事件驱动）。 */
  notifySessionExpired: (reason: SessionEndReason) => void
}

/**
 * mobile-app `SessionPort`：由 auth-sdk 会话状态机驱动（薄适配）；响应码 → 动作 / 重试 /
 * endSession 单飞仍归 request（40122 / 40114·40115 / 40112·40113 / 40109·40121 不变）。
 * 端侧保留 body RT 与直接 refresh 终态清态；签名材料由 `crypto/mobile-crypto-session` 提供，
 * 这里只把 SessionPort 的 ensureSignMaterial / invalidateSignMaterial 转发过去。
 */
export function createMobileSessionBridge(deps: MobileSessionBridgeDeps): MobileSessionBridge {
  const { store, now, request, signing, sessionKey, onCleared } = deps

  const authClient = createMobileAuthClient({
    store,
    now,
    request: (config) => request(config),
    ...(onCleared === undefined ? {} : { onCleared }),
  })
  // 登录提交（`applyAuthResponse` → `session/auth-client`）与 SessionPort / 直接 refresh 共用同一实例，
  // 这样 `version` / 在途 refresh 作废跨「登录 + 请求层」一致。
  registerMobileAuthClient(store, authClient)

  async function revokeQuietly(): Promise<void> {
    const refreshToken = store.getSession()?.refreshToken ?? ''
    if (!refreshToken) {
      return
    }

    try {
      // RT 只放 body：不进 URL、不进日志；endSession:'none' 防 40102 重入等待自己。
      await request<boolean>({
        url: AuthRoutes.SIGNOUT,
        method: 'POST',
        data: { refreshToken },
        _walnut: {
          policy: { auth: 'none', sign: 'none', endSession: 'none', notify: 'none' },
        },
      })
    } catch {
      // 撤会话失败不阻断本地清态（见 40109 / 40121 的收口）。
    }
  }

  /**
   * 直接 `client.refresh()` 的旧失败矩阵：SDK 的 classifier 负责 clearOnFailure=true 的通用清态
   * （能力拒绝 / CAP / refreshRace 保留）；`clearOnFailure:false` 时终态 / 重复认证仍要清态（恢复路径），
   * 这里补收口（SDK clearSession → 事件 → onCleared；不再自行清 store）。
   */
  async function refresh(input: { clearOnFailure?: boolean } = {}): Promise<void> {
    const clearOnFailure = input.clearOnFailure ?? true
    try {
      await authClient.refresh({ clearOnFailure })
    } catch (error) {
      if (isTerminalMobileRefreshError(error)) {
        if (store.getSession() !== null) {
          await authClient.clearSession('expired')
        }
        // 直接刷新（RSA 握手 40605 / 首页手动刷新）的终态不经 request 的 endSession：
        // 清态后补记登录页一次性原因（meta.revokeReason 透传），否则 40102 updatePass
        // 回登录页会丢失凭据变更提示。请求层 40101 触发的刷新仍走 onSessionExpired。
        rememberMobileSessionEndNoticeFromError(error)
      }
      throw error
    }
  }

  async function signout(): Promise<void> {
    // Sign v3：先 best-effort revoke 当前会话 P-256 key（已签名 DELETE，需在会话仍有效时发），
    // 再清本地 key 记录；任何失败都不阻断登出（本地会话仍会清掉）。
    try {
      await sessionKey?.revokeForLogout()
    } catch {
      // best-effort：不阻塞撤 RT / 清本地会话。
    }
    await revokeQuietly()
    // `'logout'`：SDK 清 step-up / 会话记录 + flush；事件不触发 onCleared（旧 signout 语义）。
    await authClient.clearSession('logout')
    // 设备 RSA 私钥保留（设备级）；只清内存 aesKey / 签名状态。
    await signing.invalidateSignMaterial()
  }

  const port: SessionPort = {
    getSnapshot(): SessionSnapshot {
      return authClient.getSnapshot()
    },

    getCredentials(): SessionCredentials {
      const credentials = authClient.getCredentials()
      return {
        accessToken: credentials.accessToken,
        refreshToken: credentials.refreshToken,
        deviceId: credentials.deviceId === '' ? null : credentials.deviceId,
        version: credentials.version,
      }
    },

    async refresh(): Promise<unknown> {
      // `clearOnFailure:false`：40101 触发的刷新由 request 层 `handleRefreshFailure` 统一收口终态；
      // 缺 RT / 串端 / 落盘失败仍由 classifier 清态（旧 refreshOnce 语义）。
      return authClient.refresh()
    },

    async ensureSignMaterial(force = false): Promise<unknown> {
      // 无会话 / 无 AT 时不做 RSA 握手（登录前入口由 server @NativePreAuth 免签）。
      const session = store.getSession()
      if (session === null || session.accessToken === '') return null
      return signing.ensureSignMaterial(force)
    },

    async invalidateSignMaterial(): Promise<void> {
      await signing.invalidateSignMaterial()
    },

    clearSession: async (reason?: SessionEndReason): Promise<void> => {
      // SDK：step-up + 会话记录 → await store.flush()；事件桥接 onCleared（logout 除外）。
      await authClient.clearSession(reason)
      await signing.invalidateSignMaterial()
    },

    subscribe(listener) {
      return authClient.subscribe(listener)
    },
  }

  function notifySessionExpired(reason: SessionEndReason): void {
    onCleared?.(
      reason === 'duplicate-auth'
        ? 'duplicate'
        : reason === 'client-mismatch'
          ? 'client-mismatch'
          : 'expired',
    )
  }

  return {
    port,
    authClient,
    refresh,
    signout,
    revokeQuietly,
    notifySessionExpired,
  }
}
