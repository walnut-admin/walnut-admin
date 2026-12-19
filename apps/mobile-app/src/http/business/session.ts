import type { components } from '@walnut/api-types'
import type { BusinessFetchRequestConfig } from '@walnut/request/fetch'
import type {
  SessionCredentials,
  SessionEndReason,
  SessionPort,
  SessionSnapshot,
} from '@walnut/request/types'
import type {
  AuthTokenResponseLike,
  SessionStore,
  SignCredentials,
  StoredAuthSession,
} from '@/session/session'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
} from '@walnut/contract'
import { resolveCodePolicy } from '@walnut/request/code-policy'
import { mfaStepUpTracker } from '@/session/mfa-step-up'
import {
  applyAuthResponse,
  getSessionRealm,
  isSignCredentialsUsable,
  MobileSessionError,
} from '@/session/session'
import { MOBILE_APP_CLIENT_TYPE } from '../clientType'
import { FetchHttpError, SignChannelUnavailableError } from '../errors'
import { MOBILE_CODE_OVERRIDES } from './policy'

type SignKeyResponse = components['schemas']['AuthMiniAppSignKeyResponseDTO']

export type SessionClearedReason = 'duplicate' | 'client-mismatch' | 'expired'

export interface MobileSessionBridgeDeps {
  store: SessionStore
  now: () => number
  /** 已归一的请求函数（同一个 fetch 适配器客户端）；refresh / signKey / signout 也走它。 */
  request: <T = unknown>(config: BusinessFetchRequestConfig) => Promise<T>
  onCleared?: (reason: SessionClearedReason) => void
}

export interface MobileSessionBridge {
  port: SessionPort
  /** 单飞签发 / 复用 signKey；40122 转 `SignChannelUnavailableError`。 */
  ensureSignKey: (force?: boolean) => Promise<SignCredentials>
  /** 单飞刷新；直接调用保留旧 `clearOnFailure` 失败矩阵（40122/CAP 保留、终态清态）。 */
  refresh: (options?: { clearOnFailure?: boolean }) => Promise<void>
  /** body RT 撤服务端会话（best-effort）后清本地。 */
  signout: () => Promise<void>
  /** endSession 的 revoke 步骤：body RT best-effort 撤会话，错误全吞。 */
  revokeQuietly: () => Promise<void>
  /** endSession 的 onSessionExpired 映射：duplicate-auth → duplicate；client-mismatch → 原样；其余 expired。 */
  notifySessionExpired: (reason: SessionEndReason) => void
}

/**
 * mobile-app 的 SessionPort 桥接（旧 session store / secure storage / MFA 标记）。
 * 单飞 refresh / signKey 与 admin 同构：40101 的动作由 `@walnut/request` 判定，端口只执行 refresh；
 * 清本地会话同时清 F3-R step-up 标记并 `await store.flush()`；core 已处理的终态不在原语内清态，
 * 直接 `client.refresh()` 的旧失败矩阵由 `settleLegacyRefreshFailure` 收口（缺 RT/串端仍在原语清）。
 */
export function createMobileSessionBridge(deps: MobileSessionBridgeDeps): MobileSessionBridge {
  const { store, now, request, onCleared } = deps

  let pendingSignKey: Promise<SignCredentials> | null = null
  let pendingRefresh: Promise<void> | null = null

  // 与 admin 同口径：AT 变化即版本 +1（陈旧守卫用）；refresh 后 AT 更换，旧请求自然 stale。
  let versionedToken: string | null = null
  let sessionVersion = 0
  function versionFor(accessToken: string): number {
    if (accessToken !== versionedToken) {
      versionedToken = accessToken
      sessionVersion += 1
    }
    return sessionVersion
  }

  function currentSession(): StoredAuthSession | null {
    return store.getSession()
  }

  async function clearLocal(): Promise<void> {
    store.clearAuthSession()
    // F3-R：清会话必须同时清本地 MFA step-up 标记，避免旧标记残留。
    mfaStepUpTracker.clear()
    // 安全存储是异步写：先确认删除落盘，再通知 UI 回登录，避免旧会话被迟到写复活。
    await store.flush()
  }

  async function notifyCleared(reason: SessionClearedReason): Promise<void> {
    await clearLocal()
    onCleared?.(reason)
  }

  function toSignCredentials(response: SignKeyResponse): SignCredentials {
    if (
      typeof response?.signKey !== 'string' ||
      response.signKey === '' ||
      typeof response.signKeyId !== 'string' ||
      response.signKeyId === '' ||
      typeof response.expiresAt !== 'number' ||
      !Number.isFinite(response.expiresAt)
    ) {
      throw new Error('[mobile-app] sign key endpoint returned a malformed payload')
    }

    return {
      signKey: response.signKey,
      signKeyId: response.signKeyId,
      expiresAt: response.expiresAt,
    }
  }

  function ensureSignKey(force = false): Promise<SignCredentials> {
    const existing = store.getSignCredentials()
    if (!force && existing !== null && isSignCredentialsUsable(existing, now())) {
      return Promise.resolve(existing)
    }

    if (force) {
      store.clearSignCredentials()
    }

    pendingSignKey ??= (async () => {
      try {
        // SignFree + JWT + Device：还没有 signKey 时也要能签发（不能再走签名）。
        const response = await request<SignKeyResponse>({
          url: SecurityRoutes.SIGN_MINIAPP_KEY,
          method: 'POST',
          _walnut: { policy: { auth: 'auto', sign: 'none', notify: 'none' } },
        })
        const credentials = toSignCredentials(response)
        store.setSignCredentials(credentials)
        // signKey 也是机密：安全存储写完再继续请求；写失败会降级为内存态。
        await store.flush()
        return credentials
      } catch (error) {
        if (
          error instanceof FetchHttpError &&
          error.code === Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED
        ) {
          // 服务端拒绝该载体的 sign 通道（例如部署版本未开）：会话有效，不能清态。
          throw new SignChannelUnavailableError(
            error.code,
            'server has no native sign channel for this client',
          )
        }
        throw error
      }
    })().finally(() => {
      pendingSignKey = null
    })

    return pendingSignKey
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

  function refreshOnce(): Promise<void> {
    if (pendingRefresh !== null) {
      return pendingRefresh
    }

    const sessionAtStart = store.getSession()
    if (sessionAtStart === null || sessionAtStart.refreshToken === '') {
      return (async () => {
        await notifyCleared('expired')
        throw new MobileSessionError(
          'MISSING_REFRESH_TOKEN',
          'no refresh token available for this session',
        )
      })()
    }

    const task = (async () => {
      const response = await request<AuthTokenResponseLike>({
        url: AuthRoutes.REFRESH,
        method: 'POST',
        data: { refreshToken: sessionAtStart.refreshToken },
        _walnut: {
          policy: { auth: 'none', sign: 'none', endSession: 'none', notify: 'none' },
        },
      })

      if ((store.getSession()?.accessToken ?? '') !== sessionAtStart.accessToken) {
        // 刷新期间用户重新登录：不要把旧响应写回去。
        return
      }

      try {
        applyAuthResponse(
          store,
          response,
          { clientType: MOBILE_APP_CLIENT_TYPE },
          {
            // 非浏览器端每次轮换都必须回新 jti；缺失说明端通道不对，不能继续用旧 RT。
            requireRefreshToken: true,
            mode: 'refresh',
          },
        )
        // 新 RT 必须先落盘：服务端已轮换旧 RT，丢掉新值等于丢会话。
        await store.flush()
        if (store.getSession() === null) {
          throw new MobileSessionError(
            'INVALID_TOKEN_PAYLOAD',
            'refresh response could not be persisted to secure storage',
          )
        }
      } catch (error) {
        if (error instanceof MobileSessionError) {
          await notifyCleared(error.code === 'CLIENT_MISMATCH' ? 'client-mismatch' : 'expired')
        }
        throw error
      }
    })()

    pendingRefresh = task.finally(() => {
      pendingRefresh = null
    })
    return pendingRefresh
  }

  /**
   * 直接 `client.refresh()` 的旧失败矩阵（40122/CAP 保留会话；终态/重复认证清态；
   * 其它错误按 `clearOnFailure`）。由 `@walnut/request` 触发的 40101 刷新走
   * `handleRefreshFailure`（终态/重复认证 → endSession 单飞；其它保留会话），不经过这里。
   */
  async function settleLegacyRefreshFailure(
    error: unknown,
    clearOnFailure: boolean,
  ): Promise<void> {
    // 缺 RT / 响应串端 / 落盘失败已在 refreshOnce 内清态并回调。
    if (error instanceof MobileSessionError) return
    if (store.getSession() === null) return

    if (error instanceof FetchHttpError) {
      const policy = resolveCodePolicy(error.code, 'mobile-app', MOBILE_CODE_OVERRIDES, error.meta)
      if (
        policy.action === 'capability' ||
        policy.action === 'cap' ||
        policy.action === 'refreshRace'
      ) {
        return
      }
      if (policy.action === 'terminal' || policy.action === 'duplicateAuth') {
        await notifyCleared('expired')
        return
      }
    }

    if (clearOnFailure) {
      await notifyCleared('expired')
    }
  }

  async function refresh(input: { clearOnFailure?: boolean } = {}): Promise<void> {
    try {
      await refreshOnce()
    } catch (error) {
      await settleLegacyRefreshFailure(error, input.clearOnFailure ?? true)
      throw error
    }
  }

  async function signout(): Promise<void> {
    await revokeQuietly()
    await clearLocal()
  }

  const port: SessionPort = {
    getSnapshot(): SessionSnapshot {
      const session = currentSession()
      const accessToken = session?.accessToken ?? ''
      return {
        status: session === null ? 'anonymous' : 'authenticated',
        version: versionFor(accessToken),
        session:
          session === null
            ? null
            : {
                userName: session.userName,
                userId: null,
                realm: getSessionRealm(session),
                clientType: MOBILE_APP_CLIENT_TYPE,
                sid: null,
                mfaVerified: false,
              },
        deviceId: store.getDeviceId() || null,
        signMaterialExpiresAt: store.getSignCredentials()?.expiresAt ?? null,
        storageDegraded: false,
      }
    },

    getCredentials(): SessionCredentials {
      const session = currentSession()
      const accessToken = session?.accessToken ?? ''
      return {
        accessToken,
        refreshToken: session?.refreshToken ?? '',
        deviceId: store.getDeviceId() || null,
        version: versionFor(accessToken),
      }
    },

    refresh: () => refreshOnce(),

    async ensureSignMaterial(force = false): Promise<unknown> {
      const session = currentSession()
      // 旧 shouldSign：无会话 / 无 AT 时不签发 signKey（匿名请求不猜签名通道）。
      if (session === null || session.accessToken === '') return null
      return ensureSignKey(force)
    },

    async invalidateSignMaterial(): Promise<void> {
      store.clearSignCredentials()
      await store.flush()
    },

    clearSession: async (): Promise<void> => {
      await clearLocal()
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
    ensureSignKey,
    refresh: (input) => refresh(input),
    signout,
    revokeQuietly,
    notifySessionExpired,
  }
}
