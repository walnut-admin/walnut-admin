import type { components } from '@walnut/api-types'
import type { MobileHttpClient } from '@/http/fetch-client'
import type { ExpectedSessionIdentity, SessionStore, StoredAuthSession } from '@/session/session'
import { AuthRoutes, SystemEndpointRoutes } from '@walnut/contract'
import { applyAuthResponse, MobileSessionError } from '@/session/session'

/**
 * MFA(TOTP) 第二因子（仅 admin realm 会话有义务 / 权限）。
 *
 * 登录后 GET /auth/mfa/status 看 totp；用户输入 6 位码/备用码 → POST
 * /system/user/mfa/totp/verify（AT+Device+native 签名）。verify 返回轮换后的 AT/RT，
 * 并写入一次性「第二因子已证明」ticket；WebAuthn 不在 M1。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.2
 */
type MfaStatus = components['schemas']['AuthMfaStatusDTO']
type MfaTotpVerifyRequest = components['schemas']['SysUserMfaDeviceVerifyTotpDTO']
type MfaTokenRotation = components['schemas']['AuthTokenRotationDTO']

export interface MfaApi {
  getStatus: () => Promise<MfaStatus[]>
  verifyTotp: (code: string, trusted?: boolean) => Promise<StoredAuthSession>
}

export function createMfaApi(deps: {
  client: Pick<MobileHttpClient, 'get' | 'post'>
  store: SessionStore
  identity: ExpectedSessionIdentity
}): MfaApi {
  return {
    async getStatus(): Promise<MfaStatus[]> {
      const response = await deps.client.get<MfaStatus[]>({ url: AuthRoutes.MFA_STATUS })
      return Array.isArray(response) ? response : []
    },

    async verifyTotp(code: string, trusted = false): Promise<StoredAuthSession> {
      const response = await deps.client.post<MfaTokenRotation>({
        url: SystemEndpointRoutes.USER_MFA_TOTP_VERIFY,
        data: { code: code.trim(), trusted } satisfies MfaTotpVerifyRequest,
      })

      try {
        // AuthRefreshEntryGuard 已在服务端换锁旧 RT：轮换响应必须回新 jti，
        // 不能沿用会话里已被撤销的旧 RT（applyAuthResponse 的 refresh 模式会回落旧值）。
        if (typeof response?.refreshToken !== 'string' || response.refreshToken === '') {
          throw new MobileSessionError(
            'MISSING_REFRESH_TOKEN',
            'MFA verify response is missing refreshToken (non-browser clients must persist it)',
          )
        }
        const session = applyAuthResponse(deps.store, response, deps.identity, {
          requireRefreshToken: true,
        })
        // 安全存储是异步写队列：MFA 轮换出的 RT 必须先落盘再返回，避免杀进程后旧 RT 已失效。
        await deps.store.flush()
        if (deps.store.getSession() === null) {
          throw new MobileSessionError(
            'INVALID_TOKEN_PAYLOAD',
            'MFA verify response could not be persisted to secure storage',
          )
        }
        return session
      } catch (error) {
        // 轮换响应残缺 / 串端 / 落盘失败：不留下半截会话（旧 RT 已不可用）。
        deps.store.clearAuthSession()
        await deps.store.flush()
        throw error
      }
    },
  }
}

/** 只有 admin realm 有 MFA 通道；app realm 会话不应调用本模块。 */
export function hasTotpChannel(status: MfaStatus[]): boolean {
  return status.some((item) => item.type === 'totp' && item.enabled)
}
