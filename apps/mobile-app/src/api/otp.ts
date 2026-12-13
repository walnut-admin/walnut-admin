import type { components } from '@walnut/api-types'
import type { IOtpType } from '@walnut/contract'
import type { DeviceApi } from './device'
import type { MobileHttpClient } from '@/http/fetch-client'
import type { ExpectedSessionIdentity, SessionStore, StoredAuthSession } from '@/session/session'
import {
  AuthRoutes,
  OtpType,
  WalnutAdminConstAppResponseCode as ResponseCode,
} from '@walnut/contract'
import { normalizeLoginIdentifier } from '@walnut/utils'
import { FetchHttpError } from '@/http/fetch-client'
import { applyAuthResponse, MobileSessionError } from '@/session/session'

/**
 * OTP 登录（admin-mobile → admin realm；app → app realm）。
 *
 * /auth/otp/send|verify 两端共用，服务端按 x-client-type 推导 realm/策略/RT 通道；
 * 发送端恒 200 true。登录成功立即落 AT/RT/sessionKey（RT 只在响应体），用户名从 AT 解出。
 * MFA 不在本模块处理（登录页按目标形态决定是否进入 TOTP）。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §4.2/§5.1
 */

export type OtpSendRequest = components['schemas']['OtpSendDTO']
export type OtpVerifyRequest = components['schemas']['OtpVerifyDTO']
export type AuthSuccessResponse = components['schemas']['AuthSuccessDTO']

/** 与服务端发送冷却（60s）一致；页面用它禁用「重新获取」。 */
export const OTP_RESEND_SECONDS = 60

export type MobileOtpErrorCode =
  | 'INVALID_IDENTIFIER'
  | 'INVALID_VERIFY_CODE'
  | 'REALM_CONFLICT'
  | 'RATE_LIMITED'
  | 'CHANNEL_DISABLED'
  | 'CHANNEL_UNAVAILABLE'
  | 'SIGNUP_BANNED'
  | 'ACCOUNT_BANNED'
  | 'DUPLICATE_SIGN_IN'
  | 'SESSION_ENDED'
  | 'CLIENT_MISMATCH'
  | 'UNKNOWN'

export class MobileOtpError extends Error {
  readonly code: MobileOtpErrorCode
  /** 后端业务码；本地错误（标识非法 / 设备登记失败）为空。 */
  readonly httpCode?: number

  constructor(code: MobileOtpErrorCode, message: string, httpCode?: number) {
    super(message)
    this.name = 'MobileOtpError'
    this.code = code
    this.httpCode = httpCode
  }
}

const OTP_HTTP_ERROR_MAP: Readonly<Record<number, MobileOtpErrorCode>> = {
  [ResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT]: 'REALM_CONFLICT',
  [ResponseCode.TOO_MANY_REQUESTS]: 'RATE_LIMITED',
  [ResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED]: 'RATE_LIMITED',
  [ResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN]: 'CHANNEL_DISABLED',
  [ResponseCode.SERVICE_UNAVAILABLE_DEPENDENCY_DOWN]: 'CHANNEL_UNAVAILABLE',
  [ResponseCode.SERVICE_UNAVAILABLE]: 'CHANNEL_UNAVAILABLE',
  [ResponseCode.BAD_REQUEST_DATA_ERROR]: 'INVALID_IDENTIFIER',
  [ResponseCode.BAD_REQUEST]: 'INVALID_VERIFY_CODE',
  [ResponseCode.UNAUTHORIZED_SIGNUP_BANNED]: 'SIGNUP_BANNED',
  [ResponseCode.UNAUTHORIZED_ACCOUNT_BANNED]: 'ACCOUNT_BANNED',
  [ResponseCode.UNAUTHORIZED_DUPLICATE_AUTH]: 'DUPLICATE_SIGN_IN',
  [ResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_CLIENT_MISMATCH]: 'CLIENT_MISMATCH',
  [ResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED]: 'CLIENT_MISMATCH',
}

export function toMobileOtpError(error: unknown): MobileOtpError {
  if (error instanceof MobileOtpError) return error

  if (error instanceof MobileSessionError) {
    return new MobileOtpError(
      error.code === 'CLIENT_MISMATCH' ? 'CLIENT_MISMATCH' : 'UNKNOWN',
      error.message,
    )
  }

  if (error instanceof FetchHttpError) {
    const mapped = OTP_HTTP_ERROR_MAP[error.code]
    return mapped === undefined
      ? new MobileOtpError('UNKNOWN', error.message, error.code)
      : new MobileOtpError(mapped, error.message, error.code)
  }

  return new MobileOtpError('UNKNOWN', error instanceof Error ? error.message : String(error))
}

export interface SendOtpInput {
  type: IOtpType
  identifier: string
}

export interface LoginWithOtpInput extends SendOtpInput {
  verifyCode: string
}

export interface OtpApi {
  send: (input: SendOtpInput) => Promise<boolean>
  login: (input: LoginWithOtpInput) => Promise<StoredAuthSession>
}

export function createOtpApi(deps: {
  client: Pick<MobileHttpClient, 'post'>
  store: SessionStore
  identity: ExpectedSessionIdentity
  device: DeviceApi
}): OtpApi {
  function normalize(input: SendOtpInput): string {
    const result = normalizeLoginIdentifier(input.type, input.identifier)
    if (!result.ok) {
      throw new MobileOtpError('INVALID_IDENTIFIER', 'invalid login identifier')
    }
    return result.value
  }

  return {
    async send(input: SendOtpInput): Promise<boolean> {
      try {
        const identifier = normalize(input)
        await deps.device.ensureRegistered()
        return await deps.client.post<boolean>({
          url: AuthRoutes.OTP_SEND,
          data: { type: input.type, identifier } satisfies OtpSendRequest,
        })
      } catch (error) {
        throw toMobileOtpError(error)
      }
    },

    async login(input: LoginWithOtpInput): Promise<StoredAuthSession> {
      try {
        const identifier = normalize(input)
        await deps.device.ensureRegistered()

        const response = await deps.client.post<AuthSuccessResponse>({
          url: AuthRoutes.OTP_VERIFY,
          data: {
            type: input.type,
            identifier,
            verifyCode: input.verifyCode.trim(),
            // header 优先；body 兼容旧服务端 / 网关剥离 header 的场景。
            clientType: deps.identity.clientType,
          } satisfies OtpVerifyRequest,
        })

        try {
          const session = applyAuthResponse(deps.store, response, deps.identity, {
            requireRefreshToken: true,
            requireSessionKey: true,
            // 登录是换会话：旧 RT / sessionKey / signKey 一律不继承。
            mode: 'login',
          })
          // 安全存储是异步写队列：登录返回前先落盘，避免紧接着杀进程丢 RT。
          await deps.store.flush()
          if (deps.store.getSession() === null) {
            throw new MobileOtpError('UNKNOWN', '安全存储写入失败，请稍后重试')
          }
          return session
        } catch (error) {
          // 端不一致 / 响应残缺：不留下半截会话。
          deps.store.clearAuthSession()
          await deps.store.flush()
          throw error
        }
      } catch (error) {
        throw toMobileOtpError(error)
      }
    },
  }
}

/** 手机号 / 邮箱的客户端快速判定（服务端仍做权威规范化与 40099）。 */
export function isLoginIdentifierValid(type: IOtpType, raw: string): boolean {
  return normalizeLoginIdentifier(type === OtpType.EMAIL ? 'email' : 'sms', raw).ok
}
