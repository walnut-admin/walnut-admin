import type { AuthTokenPayload } from '@walnut/api-types'
import type { Axios } from '@walnut/http/instance'
import type { BusinessRuntime } from '@walnut/request/runtime'
import type { SessionCredentials, SessionPort, SessionSnapshot } from '@walnut/request/types'
import type { MiniAppSignKeyResponse } from '@/api/wechat-sign'
import {
  AuthRoutes,
  ClientType,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
} from '@walnut/contract'
import {
  clearAuthSession,
  clearPersistedAuthCredentials,
  clearSignCredentials,
  getAccessToken,
  getAuthSession,
  getDeviceId,
  getRefreshToken,
  getSignCredentials,
  setRefreshToken,
  updateAccessToken,
} from '@/api/auth-token'
import { ensureSignKey } from '@/api/wechat-sign'
import { MiniAppHttpError } from '@/http/http-client'
import { prepareStorageVault } from '@/utils/storage-crypto'
import { isClientNotAllowedError, readErrorCode } from './errors'

export interface MiniAppSessionDeps {
  getClient: () => Axios
  getRuntime: () => BusinessRuntime
  /** best-effort 撤服务端会话（带 `endSession: 'none'` 的 signout 传输；失败吞掉）。 */
  revokeServerSession: () => Promise<void>
}

/** `refresh` 的会话不可恢复判定（旧 `endAuthSession` 语义）：除 40122 能力拒绝外都清态。 */
function sessionEndReasonForCode(code: number | undefined): {
  reason: 'refresh-expired' | 'duplicate-auth' | 'client-mismatch' | 'signature-invalid'
  revoke: boolean
} {
  if (code === Code.UNAUTHORIZED_DUPLICATE_AUTH) return { reason: 'duplicate-auth', revoke: true }
  if (code === Code.UNAUTHORIZED_CLIENT_MISMATCH) {
    return { reason: 'client-mismatch', revoke: true }
  }
  return { reason: 'refresh-expired', revoke: false }
}

/**
 * miniapp `SessionPort`：桥接端侧 token store（AT / RT / signKey 分键加密存储）与旧单飞实现。
 * `refresh()` 单飞 POST /auth/refresh，保持「AT 未变才覆盖」与旧失败收口（40122 保留会话，其余清态）；
 * `ensureSignMaterial(force)` 走旧 `ensureSignKey` 单飞（40112 自愈 force + 清旧 key），签发失败清态；
 * `clearSession` 只做本地清理；撤回 / 导航归 runtime 的 endSession 协调器。
 */
export function createMiniAppSessionPort(deps: MiniAppSessionDeps): SessionPort {
  let sessionVersion = 0
  let versionedToken: string | null = null
  function versionFor(accessToken: string): number {
    if (accessToken !== versionedToken) {
      versionedToken = accessToken
      sessionVersion += 1
    }
    return sessionVersion
  }

  let refreshPromise: Promise<AuthTokenPayload> | null = null

  async function endAfterRefreshFailure(error: unknown, accessTokenAtStart: string): Promise<void> {
    if (isClientNotAllowedError(error)) return
    // 迟到的刷新失败不能清掉刷新期间刚建立的新会话（旧 refreshAccessToken 的同一守卫）。
    if (getAccessToken() !== accessTokenAtStart) return
    const code = readErrorCode(error)
    const { reason, revoke } = sessionEndReasonForCode(code)
    if (revoke) await deps.revokeServerSession()
    await deps.getRuntime().endSession({
      reason,
      revoke: false,
      ...(code === undefined ? {} : { code }),
    })
  }

  async function endAfterSignMaterialFailure(
    error: unknown,
    accessTokenAtStart: string,
  ): Promise<void> {
    if (isClientNotAllowedError(error)) return
    if (getAccessToken() !== accessTokenAtStart) return
    const code = readErrorCode(error)
    const { reason, revoke } = sessionEndReasonForCode(code)
    if (revoke) await deps.revokeServerSession()
    await deps.getRuntime().endSession({
      reason: reason === 'refresh-expired' ? 'signature-invalid' : reason,
      revoke: false,
      ...(code === undefined ? {} : { code }),
    })
  }

  function refreshAccessToken(): Promise<AuthTokenPayload> {
    refreshPromise ??= (async () => {
      const accessTokenAtStart = getAccessToken()

      try {
        const res = await deps.getClient().post<AuthTokenPayload>({ url: AuthRoutes.REFRESH })
        const vaultReady = await prepareStorageVault()
        if (getAccessToken() === accessTokenAtStart) {
          updateAccessToken(res.accessToken)
          if (res.refreshToken) setRefreshToken(res.refreshToken)
          if (!vaultReady) {
            // 轮换后的新凭据无法加密落盘：显式清掉旧持久化凭据，避免重启复活旧 AT/RT
            // （不动内存兜底，本进程仍可继续用轮换后的新会话）。
            clearPersistedAuthCredentials()
          }
        }
        return res
      } catch (error) {
        try {
          await endAfterRefreshFailure(error, accessTokenAtStart)
        } catch {
          // 收口失败不掩盖原始刷新错误（业务结论由 runtime 的 refresh 失败矩阵决定）。
        }
        throw error
      } finally {
        refreshPromise = null
      }
    })()

    return refreshPromise
  }

  return {
    getSnapshot(): SessionSnapshot {
      const accessToken = getAccessToken()
      const authSession = getAuthSession()
      const signCredentials = getSignCredentials()
      return {
        status: accessToken !== '' ? 'authenticated' : 'anonymous',
        version: versionFor(accessToken),
        session:
          accessToken === ''
            ? null
            : {
                userName: authSession?.userName ?? '',
                userId: null,
                realm: null,
                clientType: ClientType.MINIAPP,
                sid: null,
                mfaVerified: false,
              },
        deviceId: getDeviceId() || null,
        signMaterialExpiresAt: signCredentials?.expiresAt ?? null,
        storageDegraded: false,
      }
    },

    getCredentials(): SessionCredentials {
      const accessToken = getAccessToken()
      return {
        accessToken,
        refreshToken: getRefreshToken(),
        deviceId: getDeviceId() || null,
        version: versionFor(accessToken),
      }
    },

    refresh: refreshAccessToken,

    async ensureSignMaterial(force = false): Promise<unknown> {
      const accessTokenAtStart = getAccessToken()
      if (accessTokenAtStart === '') {
        if (!force) return null
        // 本地已清态（迟到 40112/40113 + 无可用会话）：旧层直接清态回登录、不重放无签名请求。
        await deps.getRuntime().endSession({ reason: 'signature-invalid', revoke: false })
        throw new MiniAppHttpError(
          Code.UNAUTHORIZED_INVALID_SIGNATURE,
          '当前会话不可用，无法重新签名',
        )
      }

      try {
        return await ensureSignKey(
          () =>
            deps.getClient().post<MiniAppSignKeyResponse>({
              url: SecurityRoutes.SIGN_MINIAPP_KEY,
            }),
          { force },
        )
      } catch (error) {
        try {
          await endAfterSignMaterialFailure(error, accessTokenAtStart)
        } catch {
          // 同上：保留 ensureSignKey 的原始错误（40122 包装 / 业务码）。
        }
        throw error
      }
    },

    async invalidateSignMaterial(): Promise<void> {
      clearSignCredentials()
    },

    async clearSession(): Promise<void> {
      clearAuthSession()
    },
  }
}
