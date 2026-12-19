import type { components } from '@walnut/api-types'
import type { HttpClient } from '@/http/http-client'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as ResponseCode,
  SystemEndpointRoutes,
} from '@walnut/contract'
import { httpClient } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'

/**
 * MFA（TOTP / 备用码）第二因子 API —— 复用服务端既有端点，不新造协议：
 * `GET /auth/mfa/status` + `POST /system/user/mfa/totp/verify`。
 *
 * K7c 起服务端 `RequireClientType` 已包含 miniapp / mobile-app：管理员在 miniapp
 * 用 OTP 登录后走同一条 TOTP 第二因子通道；若端被策略关闭，40122 仍映射为
 * CLIENT_NOT_ALLOWED 并明确提示，不伪装成功。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/mobile-miniapp-plan.md
 */

export type MfaStatus = components['schemas']['AuthMfaStatusDTO']
export type MfaVerifyRequest = components['schemas']['SysUserMfaDeviceVerifyTotpDTO']
export type MfaTokenRotation = components['schemas']['AuthTokenRotationDTO']

export type MiniAppMfaErrorCode =
  | 'MFA_REQUIRED'
  | 'MFA_VERIFY_FAILED'
  | 'INVALID_CODE'
  | 'NOT_ENROLLED'
  | 'SESSION_ENDED'
  | 'CLIENT_MISMATCH'
  | 'CLIENT_NOT_ALLOWED'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE'
  | 'UNKNOWN'

export class MiniAppMfaError extends Error {
  readonly code: MiniAppMfaErrorCode
  /** 服务端业务码；本地错误为空。 */
  readonly httpCode?: number

  constructor(code: MiniAppMfaErrorCode, message: string, httpCode?: number) {
    super(message)
    this.name = 'MiniAppMfaError'
    this.code = code
    this.httpCode = httpCode
  }
}

const MFA_HTTP_ERROR_MAP: Readonly<Record<number, MiniAppMfaErrorCode>> = {
  [ResponseCode.UNAUTHORIZED_MFA_REQUIRED]: 'MFA_REQUIRED',
  [ResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED]: 'MFA_VERIFY_FAILED',
  [ResponseCode.BAD_REQUEST]: 'INVALID_CODE',
  [ResponseCode.BAD_REQUEST_DATA_ERROR]: 'INVALID_CODE',
  [ResponseCode.NOT_FOUND_DATA_NOT_FOUND]: 'NOT_ENROLLED',
  [ResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_CLIENT_MISMATCH]: 'CLIENT_MISMATCH',
  [ResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED]: 'CLIENT_NOT_ALLOWED',
  [ResponseCode.TOO_MANY_REQUESTS]: 'RATE_LIMITED',
  [ResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED]: 'RATE_LIMITED',
  [ResponseCode.SERVICE_UNAVAILABLE]: 'UNAVAILABLE',
  [ResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN]: 'UNAVAILABLE',
  [ResponseCode.SERVICE_UNAVAILABLE_DEPENDENCY_DOWN]: 'UNAVAILABLE',
  [ResponseCode.SERVICE_UNAVAILABLE_MAINTENANCE]: 'UNAVAILABLE',
}

const MFA_ERROR_MESSAGES: Readonly<Record<MiniAppMfaErrorCode, string>> = {
  MFA_REQUIRED: '当前操作需要 MFA 验证，请输入动态验证码或备用码。',
  MFA_VERIFY_FAILED: '验证码错误或已失效，请重新输入。',
  INVALID_CODE: '验证码格式或内容不正确，请检查后重试。',
  NOT_ENROLLED: '当前账号尚未绑定 TOTP，请先在账号中心（Web / App）完成 MFA 绑定。',
  SESSION_ENDED: '当前登录会话已结束，请重新登录。',
  CLIENT_MISMATCH: '登录端类型不匹配，请重新登录。',
  CLIENT_NOT_ALLOWED: '当前端暂不能完成 MFA 验证，请稍后重试。',
  RATE_LIMITED: '操作过于频繁，请稍后重试。',
  UNAVAILABLE: 'MFA 服务暂不可用，请稍后再试。',
  UNKNOWN: 'MFA 验证失败，请稍后再试。',
}

export function toMiniAppMfaError(error: unknown): MiniAppMfaError {
  if (error instanceof MiniAppMfaError) return error

  if (error instanceof MiniAppHttpError) {
    const code = MFA_HTTP_ERROR_MAP[error.code] ?? 'UNKNOWN'
    return new MiniAppMfaError(code, error.message, error.code)
  }

  return new MiniAppMfaError('UNKNOWN', error instanceof Error ? error.message : String(error))
}

/** UI 文案：未登记的本地错误保留原始 message。 */
export function describeMiniAppMfaError(error: unknown): string {
  const mfaError = toMiniAppMfaError(error)
  if (mfaError.code === 'UNKNOWN' && mfaError.message !== '') {
    return mfaError.message
  }
  return MFA_ERROR_MESSAGES[mfaError.code]
}

export interface MfaApi {
  getStatus: () => Promise<MfaStatus[]>
  verifyTotp: (code: string, trusted?: boolean) => Promise<MfaTokenRotation>
}

export function createMfaApi(client: Pick<HttpClient, 'get' | 'post'>): MfaApi {
  return {
    async getStatus(): Promise<MfaStatus[]> {
      const response = await client.get<MfaStatus[]>({ url: AuthRoutes.MFA_STATUS })
      return Array.isArray(response) ? response : []
    },

    async verifyTotp(code: string, trusted = false): Promise<MfaTokenRotation> {
      return await client.post<MfaTokenRotation>({
        url: SystemEndpointRoutes.USER_MFA_TOTP_VERIFY,
        data: { code: code.trim(), trusted } satisfies MfaVerifyRequest,
      })
    },
  }
}

/** 运行期单例：传输层复用 `axios-client`。 */
export const mfaApi: MfaApi = createMfaApi(httpClient)
