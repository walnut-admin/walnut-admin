import type { components } from '@walnut/api-types'
import type { IOtpType } from '@walnut/contract'
import type { AppLoginResult } from './app-session'
import {
  AuthRoutes,
  ClientType,
  OtpType,
  WalnutAdminConstAppResponseCode as ResponseCode,
} from '@walnut/contract'
import { httpClient } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'
import { prepareStorageVault } from '@/utils/storage-crypto'
import { applyAuthTokenPayload, resolveUserNameFromAccessToken } from './app-session'
import { clearPersistedAuthCredentials } from './auth-token'
import { ensureDeviceRegistered } from './device'

/**
 * 小程序手机 / 邮箱 OTP 登录（app realm）。
 *
 * 协议真源：`/auth/otp/send|verify` + `@walnut/api-types` 的 OTP DTO，不发明第二套类型。
 * 发送前登记设备（DeviceGuard 要求 `d1_`）；端声明由 axios 逐笔写 header，verify 另带
 * body `clientType` 兼容剥离 header 的网关。LINK: plans/auth-app-realm-otp-plan.md §4.2
 */

export type OtpSendRequest = components['schemas']['OtpSendDTO']
export type OtpVerifyRequest = components['schemas']['OtpVerifyDTO']
export type AuthSuccessResponse = components['schemas']['AuthSuccessDTO']

/** 与服务端发送冷却（60s）一致；页面用它禁用「重新获取」。 */
export const OTP_RESEND_SECONDS = 60

export type MiniAppOtpErrorCode =
  | 'REALM_CONFLICT'
  | 'RATE_LIMITED'
  | 'CHANNEL_DISABLED'
  | 'CHANNEL_UNAVAILABLE'
  | 'INVALID_IDENTIFIER'
  | 'INVALID_VERIFY_CODE'
  | 'INVALID_CREDENTIALS'
  | 'SIGNUP_BANNED'
  | 'ACCOUNT_BANNED'
  | 'DUPLICATE_SIGN_IN'
  | 'SESSION_ENDED'
  | 'UNKNOWN'

/** 页面可分支的 OTP 错误（与传输层 `MiniAppHttpError` 解耦）。 */
export class MiniAppOtpError extends Error {
  readonly code: MiniAppOtpErrorCode
  /** 后端业务码；本地错误（设备登记失败等）为空。 */
  readonly httpCode?: number

  constructor(code: MiniAppOtpErrorCode, message: string, httpCode?: number) {
    super(message)
    this.name = 'MiniAppOtpError'
    this.code = code
    this.httpCode = httpCode
  }
}

/** 业务码 → 页面错误码（计划 §6.1 的客户端消费口径）。 */
const OTP_HTTP_ERROR_MAP: Readonly<Record<number, MiniAppOtpErrorCode>> = {
  [ResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT]: 'REALM_CONFLICT',
  [ResponseCode.TOO_MANY_REQUESTS]: 'RATE_LIMITED',
  [ResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED]: 'RATE_LIMITED',
  [ResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN]: 'CHANNEL_DISABLED',
  [ResponseCode.SERVICE_UNAVAILABLE_DEPENDENCY_DOWN]: 'CHANNEL_UNAVAILABLE',
  [ResponseCode.SERVICE_UNAVAILABLE]: 'CHANNEL_UNAVAILABLE',
  [ResponseCode.BAD_REQUEST_DATA_ERROR]: 'INVALID_IDENTIFIER',
  [ResponseCode.BAD_REQUEST]: 'INVALID_VERIFY_CODE',
  [ResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS]: 'INVALID_CREDENTIALS',
  [ResponseCode.UNAUTHORIZED_SIGNUP_BANNED]: 'SIGNUP_BANNED',
  [ResponseCode.UNAUTHORIZED_ACCOUNT_BANNED]: 'ACCOUNT_BANNED',
  [ResponseCode.UNAUTHORIZED_DUPLICATE_AUTH]: 'DUPLICATE_SIGN_IN',
  [ResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED]: 'SESSION_ENDED',
}

/** 把传输层 / 本地错误翻成页面可分支的 `MiniAppOtpError`。 */
export function toMiniAppOtpError(error: unknown): MiniAppOtpError {
  if (error instanceof MiniAppOtpError) return error

  if (error instanceof MiniAppHttpError) {
    const mapped = OTP_HTTP_ERROR_MAP[error.code]
    if (mapped !== undefined) return new MiniAppOtpError(mapped, error.message, error.code)
    return new MiniAppOtpError('UNKNOWN', error.message, error.code)
  }

  return new MiniAppOtpError('UNKNOWN', error instanceof Error ? error.message : String(error))
}

export function otpSendAPI(data: OtpSendRequest) {
  return httpClient.post<boolean>({ url: AuthRoutes.OTP_SEND, data })
}

export function otpVerifyAPI(data: OtpVerifyRequest) {
  return httpClient.post<AuthSuccessResponse>({ url: AuthRoutes.OTP_VERIFY, data })
}

export interface SendOtpInput {
  type: IOtpType
  identifier: string
}

/**
 * 发送验证码。服务端恒 `200 true`（未知标识 + 关闭注册时静默不发码），
 * 因此页面不区分「已发 / 静默」，只按成功提示「请查收」。
 */
export async function sendOtpCode(input: SendOtpInput): Promise<boolean> {
  try {
    await ensureDeviceRegistered()
    return await otpSendAPI({
      type: input.type,
      identifier: input.identifier.trim(),
    })
  } catch (error) {
    throw toMiniAppOtpError(error)
  }
}

export interface OtpLoginInput extends SendOtpInput {
  verifyCode: string
}

/**
 * 验证码登录：服务端签发 app realm AT / RT / sessionKey，成功后落本地存储。
 * 用户名从 AT payload 解出（OTP 登录不要求手填昵称 / 用户名）。
 */
export async function loginWithOtp(input: OtpLoginInput): Promise<AppLoginResult> {
  try {
    await ensureDeviceRegistered()
    const response = await otpVerifyAPI({
      type: input.type,
      identifier: input.identifier.trim(),
      verifyCode: input.verifyCode.trim(),
      // header 优先；body 兼容旧服务端 / 网关剥离 header 的场景。
      clientType: ClientType.MINIAPP,
    })

    const vaultReady = await prepareStorageVault()
    if (!vaultReady) {
      // 加密存储不可用：先显式清掉旧持久化凭据，登录态 fail-closed 退化为内存态。
      clearPersistedAuthCredentials()
    }
    return await applyAuthTokenPayload(
      response,
      resolveUserNameFromAccessToken(response.accessToken),
      '',
      { mode: 'login' },
    )
  } catch (error) {
    throw toMiniAppOtpError(error)
  }
}

/** 手机号 / 邮箱的客户端快速判定（服务端仍会做权威规范化与 40099）。 */
export function isLoginIdentifierValid(type: IOtpType, raw: string): boolean {
  const value = raw.trim()
  if (!value) return false

  if (type === OtpType.EMAIL) {
    if (value.length > 254) return false
    const [local, domain, extra] = value.split('@')
    return Boolean(local) && Boolean(domain) && extra === undefined
  }

  const digits = value.replace(/[\s()-]/g, '')
  return /^\+?\d{6,20}$/.test(digits)
}
