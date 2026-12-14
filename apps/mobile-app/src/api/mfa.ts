import type { components } from '@walnut/api-types'
import type { MobileHttpClient } from '@/http/fetch-client'
import type { ExpectedSessionIdentity, SessionStore, StoredAuthSession } from '@/session/session'
import { AuthRoutes, SystemEndpointRoutes } from '@walnut/contract'
import { applyAuthResponse } from '@/session/session'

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

      return applyAuthResponse(deps.store, response, deps.identity, {
        requireRefreshToken: true,
      })
    },
  }
}

/** 只有 admin realm 有 MFA 通道；app realm 会话不应调用本模块。 */
export function hasTotpChannel(status: MfaStatus[]): boolean {
  return status.some((item) => item.type === 'totp' && item.enabled)
}
