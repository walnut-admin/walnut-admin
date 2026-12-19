import type { AuthClient } from '@walnut/auth-sdk'
import type { BusinessFetchRequestConfig } from '@walnut/request/fetch'
import type {
  SessionCredentials,
  SessionEndReason,
  SessionPort,
  SessionSnapshot,
} from '@walnut/request/types'
import type { MobileSessionClearedReason } from '@/session/auth-client'
import type { SessionStore, SignCredentials } from '@/session/session'
import { AuthRoutes } from '@walnut/contract'
import {
  createMobileAuthClient,
  isTerminalMobileRefreshError,
  registerMobileAuthClient,
} from '@/session/auth-client'

export type SessionClearedReason = MobileSessionClearedReason

export interface MobileSessionBridgeDeps {
  store: SessionStore
  now: () => number
  /** 已归一的请求函数（同一个 fetch 适配器客户端）；refresh / signKey / signout 也走它。 */
  request: <T = unknown>(config: BusinessFetchRequestConfig) => Promise<T>
  onCleared?: (reason: SessionClearedReason) => void
}

export interface MobileSessionBridge {
  port: SessionPort
  /** `@walnut/auth-sdk` 会话状态机（测试 / 诊断用；页面不要直接消费）。 */
  authClient: AuthClient<SignCredentials>
  /** 单飞签发 / 复用 signKey（SDK 签名材料协调器）；40122 转 `SignChannelUnavailableError`。 */
  ensureSignKey: (force?: boolean) => Promise<SignCredentials>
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
 * mobile-app `SessionPort`：由 auth-sdk 会话状态机驱动（薄适配）。旧 pendingRefresh / pendingSignKey /
 * 手写 version / settleLegacyRefreshFailure 已在 SDK；响应码 → 动作 / 重试 / endSession 单飞仍归
 * request（40122 / 40114·40115 / 40112·40113 / 40109·40121 不变）。端侧保留 body RT（非 MFA）、
 * signKey 签发 + flush、直接 refresh 终态在 clearOnFailure:false 时仍清态。
 */
export function createMobileSessionBridge(deps: MobileSessionBridgeDeps): MobileSessionBridge {
  const { store, now, request, onCleared } = deps

  const authClient = createMobileAuthClient({
    store,
    now,
    request: (config) => request(config),
    ...(onCleared === undefined ? {} : { onCleared }),
  })
  // 登录提交（`applyAuthResponse` → `session/auth-client`）与 SessionPort / 直接 refresh 共用同一实例，
  // 这样 `version` / 在途 refresh 作废 / signKey 单飞跨「登录 + 请求层」一致。
  registerMobileAuthClient(store, authClient)

  function ensureSignKey(force = false): Promise<SignCredentials> {
    return authClient.ensureSignMaterial(force)
  }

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
      if (store.getSession() !== null && isTerminalMobileRefreshError(error)) {
        await authClient.clearSession('expired')
      }
      throw error
    }
  }

  async function signout(): Promise<void> {
    await revokeQuietly()
    // `'logout'`：SDK 清 step-up / signKey / 会话记录 + flush；事件不触发 onCleared（旧 signout 语义）。
    await authClient.clearSession('logout')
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
      const session = store.getSession()
      // 旧 shouldSign：无会话 / 无 AT 时不签发 signKey（匿名请求不猜签名通道）。
      if (session === null || session.accessToken === '') return null
      return authClient.ensureSignMaterial(force)
    },

    async invalidateSignMaterial(): Promise<void> {
      await authClient.invalidateSignMaterial()
    },

    clearSession: async (reason?: SessionEndReason): Promise<void> => {
      // SDK：signKey + step-up + 会话记录 → await store.flush()；事件桥接 onCleared（logout 除外）。
      await authClient.clearSession(reason)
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
    ensureSignKey,
    refresh,
    signout,
    revokeQuietly,
    notifySessionExpired,
  }
}
