import type { Axios } from '@walnut/http/instance'
import type { BusinessRuntime } from '@walnut/request/runtime'
import type { SessionCredentials, SessionPort, SessionSnapshot } from '@walnut/request/types'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { getAuthSession } from '@/api/auth-token'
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
 * miniapp `SessionPort`：auth-sdk 会话状态机薄适配（refresh 单飞 / 陈旧守卫 / 签名材料协调在 SDK，
 * 码 → 动作 / 重试 / endSession 单飞在 request）。`ensureSignMaterial` = 握手得到的 aesKey +
 * sessionKey；无 AT 不签（force 清态 + 抛错）；**旧记录缺 sessionKey** → 清态重登，不降级单因子 /
 * 明文；40122 保留会话；握手失败不缓存半成品，下一次请求可重试。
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
        // 本地已清态（迟到 40112/40113 + 无可用会话）：直接清态回登录、不重放无签名请求。
        await deps.getRuntime().endSession({ reason: 'signature-invalid', revoke: false })
        throw new MiniAppHttpError(
          Code.UNAUTHORIZED_INVALID_SIGNATURE,
          '当前会话不可用，无法重新签名',
        )
      }

      if ((getAuthSession()?.sessionKey ?? '') === '') {
        // 旧版本 sessionKey 只内存 → 升级后冷启动读不到；浏览器式双因子无法派生。fail-closed：
        // 清会话让用户重登（新登录响应会重新持久化 sessionKey），不退回单因子 / signKey。
        await deps.getRuntime().endSession({ reason: 'signature-invalid', revoke: false })
        throw new MiniAppHttpError(
          Code.UNAUTHORIZED_INVALID_SIGNATURE,
          '当前会话缺少签名密钥，请重新登录',
        )
      }

      try {
        return await authClient.ensureSignMaterial(force)
      } catch (error) {
        // 40122 能力拒绝：保留 AT/RT 与已有材料，错误原样抛给上层（对齐 mobile-app）。
        if (isClientNotAllowedError(error)) throw error
        // 握手失败（PoP / 网络 / 设备 RSA / 随机池）不主动清会话：错误抛给上层，下一次请求重试。
        // 终态认证码由嵌套请求的 runtime 自行 endSession；40112 重放耗尽由最外层 runtime 清态。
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
