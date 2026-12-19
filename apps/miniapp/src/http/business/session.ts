import type { Axios } from '@walnut/http/instance'
import type { BusinessRuntime } from '@walnut/request/runtime'
import type { SessionCredentials, SessionPort, SessionSnapshot } from '@walnut/request/types'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { MiniAppHttpError } from '@/http/http-client'
import { getMiniAppAuthClient } from './auth-client'
import { isClientNotAllowedError } from './errors'

export interface MiniAppSessionDeps {
  getClient: () => Axios
  getRuntime: () => BusinessRuntime
  /** 旧 `endAuthSession` 的 revoke 步骤；现在 40109/40121 的 revoke 由 request 层 endSession 协调器注入。 */
  revokeServerSession: () => Promise<void>
}

/**
 * miniapp `SessionPort`：由 auth-sdk 会话状态机驱动（薄适配；refresh 单飞 / 陈旧守卫 / signKey 协调器在
 * SDK，响应码 → 动作 / 重试 / endSession 单飞仍在 request）。端侧保留：无 AT 不签发（force 清态 + 抛
 * 签名错误）；40122 保留；签发失败（非 40122）且会话仍存活 → `runtime.endSession` 旧收口。
 */
export function createMiniAppSessionPort(deps: MiniAppSessionDeps): SessionPort {
  const client = () => getMiniAppAuthClient()

  return {
    getSnapshot(): SessionSnapshot {
      return client().getSnapshot()
    },

    getCredentials(): SessionCredentials {
      const credentials = client().getCredentials()
      return {
        accessToken: credentials.accessToken,
        refreshToken: credentials.refreshToken,
        deviceId: credentials.deviceId === '' ? null : credentials.deviceId,
        version: credentials.version,
      }
    },

    async refresh(): Promise<unknown> {
      return client().refresh()
    },

    async ensureSignMaterial(force = false): Promise<unknown> {
      const authClient = client()
      const accessTokenAtStart = authClient.getAccessToken()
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
        return await authClient.ensureSignMaterial(force)
      } catch (error) {
        // 40122 能力拒绝：保留 AT/RT 与已有 signKey，错误原样抛给上层（对齐 mobile-app）。
        if (isClientNotAllowedError(error)) throw error
        // 其它签发失败：终态码已由嵌套 signKey 请求 / 40112 自愈在 request 层收口（清态）；这里只对
        // 仍存活、且未被重登替换的会话补旧端「签发失败 = 会话不可用」的收口（网络 / 5xx）。
        if (
          authClient.getAccessToken() !== '' &&
          authClient.getAccessToken() === accessTokenAtStart
        ) {
          await deps.getRuntime().endSession({ reason: 'signature-invalid', revoke: false })
        }
        throw error
      }
    },

    async invalidateSignMaterial(): Promise<void> {
      await client().invalidateSignMaterial()
    },

    async clearSession(reason): Promise<void> {
      await client().clearSession(reason)
    },

    subscribe(listener) {
      return client().subscribe(listener)
    },
  }
}
