import type { IOtpType } from '@walnut/contract'
import type { AppLoginResult } from './app-session'
import {
  AuthRoutes,
  ClientType,
  WalnutAdminConstAppResponseCode as ResponseCode,
} from '@walnut/contract'
import { httpClient } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'
import { prepareStorageVault } from '@/utils/storage-crypto'
import { applyAuthTokenPayload, resolveUserNameFromAccessToken } from './app-session'
import { clearPersistedAuthCredentials } from './auth-token'
import { ensureDeviceRegistered } from './device'

/**
 * 小程序 app realm 账号密码（B4，无 WASM）：登录 / 设置 / 修改 / reauth OTP。
 *
 * 协议真源：`/auth/app/password/*` + `@walnut/api-types` 的 DTO。口令只在请求体出现；
 * 客户端不做本地哈希（等价于把哈希当口令，仍可重放）。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §4.4 / §9
 */

export interface AppPasswordLoginInput {
  type: IOtpType
  identifier: string
  password: string
}

export interface AppPasswordSetInput {
  password: string
  reauthToken: string
}

export interface AppPasswordChangeInput {
  currentPassword: string
  newPassword: string
}

export interface AppPasswordReauthTicket {
  reauthToken: string
  expiresIn: number
}

export type MiniAppPasswordErrorCode =
  | 'INVALID_CREDENTIALS'
  | 'INVALID_VERIFY_CODE'
  | 'REALM_CONFLICT'
  | 'SIGNUP_BANNED'
  | 'CHANNEL_DISABLED'
  | 'RATE_LIMITED'
  | 'PASSWORD_POLICY'
  | 'SESSION_ENDED'
  | 'UNKNOWN'

/** 页面可分支的密码错误（与传输层 `MiniAppHttpError` 解耦）。 */
export class MiniAppPasswordError extends Error {
  readonly code: MiniAppPasswordErrorCode
  readonly httpCode?: number

  constructor(code: MiniAppPasswordErrorCode, message: string, httpCode?: number) {
    super(message)
    this.name = 'MiniAppPasswordError'
    this.code = code
    this.httpCode = httpCode
  }
}

/** 业务码 → 页面错误码（40103 / 40137 / 40108 / 50301 / 42901 / 40000 / 40120）。 */
const PASSWORD_HTTP_ERROR_MAP: Readonly<Record<number, MiniAppPasswordErrorCode>> = {
  [ResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS]: 'INVALID_CREDENTIALS',
  [ResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT]: 'REALM_CONFLICT',
  [ResponseCode.UNAUTHORIZED_SIGNUP_BANNED]: 'SIGNUP_BANNED',
  [ResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN]: 'CHANNEL_DISABLED',
  [ResponseCode.TOO_MANY_REQUESTS]: 'RATE_LIMITED',
  [ResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED]: 'RATE_LIMITED',
  [ResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE]: 'SESSION_ENDED',
}

/**
 * 40000 在口令端点是「口令不合规」，在 reauth OTP 端点是「验证码错误」——
 * 同一个 HTTP 码按调用面分流，避免把「验证码错」显示成密码策略。
 */
export function toMiniAppPasswordError(
  error: unknown,
  badRequestCode: MiniAppPasswordErrorCode = 'PASSWORD_POLICY',
): MiniAppPasswordError {
  if (error instanceof MiniAppPasswordError) return error

  if (error instanceof MiniAppHttpError) {
    if (error.code === ResponseCode.BAD_REQUEST) {
      return new MiniAppPasswordError(badRequestCode, error.message, error.code)
    }

    const mapped = PASSWORD_HTTP_ERROR_MAP[error.code]
    if (mapped !== undefined) return new MiniAppPasswordError(mapped, error.message, error.code)
    return new MiniAppPasswordError('UNKNOWN', error.message, error.code)
  }

  return new MiniAppPasswordError('UNKNOWN', error instanceof Error ? error.message : String(error))
}

/**
 * 密码登录：服务端签发 app realm AT / RT / sessionKey（与 OTP 同一 AuthSuccessDTO）。
 * 用户名从 AT payload 解出；失败统一抛 `MiniAppPasswordError`。
 */
export async function loginWithPassword(input: AppPasswordLoginInput): Promise<AppLoginResult> {
  try {
    await ensureDeviceRegistered()
    const response = await httpClient.post<{
      accessToken: string
      sessionKey: string
      refreshToken?: string
      clientType?: string
    }>({
      url: AuthRoutes.APP_PASSWORD_LOGIN,
      data: {
        type: input.type,
        identifier: input.identifier.trim(),
        password: input.password,
        // header 优先；body 兼容剥离 header 的网关
        clientType: ClientType.MINIAPP,
      },
    })

    const vaultReady = await prepareStorageVault()
    if (!vaultReady) {
      // 加密存储不可用：先显式清掉旧持久化凭据，登录态 fail-closed 退化为内存态。
      clearPersistedAuthCredentials()
    }
    return applyAuthTokenPayload(
      response,
      resolveUserNameFromAccessToken(response.accessToken),
      '',
      { mode: 'login' },
    )
  } catch (error) {
    throw toMiniAppPasswordError(error)
  }
}

/** 向本人已验证的登录邮箱/手机号发送 reauth 验证码（设置密码前置） */
export async function sendPasswordReauthOtp(type: IOtpType): Promise<boolean> {
  try {
    return await httpClient.post<boolean>({
      url: AuthRoutes.APP_PASSWORD_REAUTH_OTP_SEND,
      data: { type },
    })
  } catch (error) {
    throw toMiniAppPasswordError(error)
  }
}

/** 校验 reauth 码，换一次性 `app-password-set` ticket（TTL 300s） */
export async function verifyPasswordReauthOtp(input: {
  type: IOtpType
  verifyCode: string
}): Promise<AppPasswordReauthTicket> {
  try {
    return await httpClient.post<AppPasswordReauthTicket>({
      url: AuthRoutes.APP_PASSWORD_REAUTH_OTP_VERIFY,
      data: { type: input.type, verifyCode: input.verifyCode.trim() },
    })
  } catch (error) {
    throw toMiniAppPasswordError(error, 'INVALID_VERIFY_CODE')
  }
}

/** 首次设置密码：消费 reauth ticket；成功后服务端撤销全部会话（客户端需重新登录） */
export async function setAppPassword(input: AppPasswordSetInput): Promise<boolean> {
  try {
    return await httpClient.post<boolean>({
      url: AuthRoutes.APP_PASSWORD_SET,
      data: { password: input.password, reauthToken: input.reauthToken },
    })
  } catch (error) {
    throw toMiniAppPasswordError(error)
  }
}

/** 修改密码：当前口令证明 + 新口令；成功后同样全端下线 */
export async function changeAppPassword(input: AppPasswordChangeInput): Promise<boolean> {
  try {
    return await httpClient.post<boolean>({
      url: AuthRoutes.APP_PASSWORD_CHANGE,
      data: { currentPassword: input.currentPassword, newPassword: input.newPassword },
    })
  } catch (error) {
    throw toMiniAppPasswordError(error)
  }
}
