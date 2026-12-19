import type { components } from '@walnut/api-types'
import type { IOpaqueClientError } from '@walnut/contract'
import type { DeviceApi } from './device'
import type { MobileHttpClient } from '@/http/fetch-client'
import type { ExpectedSessionIdentity, SessionStore, StoredAuthSession } from '@/session/session'
import {
  detectOpaqueIdentifierType,
  finishOpaqueLogin,
  startOpaqueLogin,
} from '@walnut/client/auth/opaque'
import { normalizePassword } from '@walnut/client/auth/password'
import {
  AuthRoutes,
  OpaqueClientError,
  WalnutAdminConstAppResponseCode as ResponseCode,
} from '@walnut/contract'
import {
  MOBILE_OPAQUE_SERVER_IDENTIFIER,
  MOBILE_OPAQUE_SERVER_STATIC_PUBLIC_KEY,
} from '@/const/auth'
import { FetchHttpError } from '@/http/fetch-client'
import {
  applyAuthResponse,
  clearMobileSessionAfterCommitFailure,
  MobileSessionError,
} from '@/session/session'

/**
 * 统一 OPAQUE 密码登录（mobile-app 载体；realm 由账号决定）。
 *
 * `POST /auth/opaque/login/start` 接收 identifier（userName / 已验证邮箱 / 已验证手机号）
 * 并返回 canonical userName + start；客户端 finish 的 identifiers.client 与 finish 请求的
 * `userName` 必须使用该 canonical 值。登录成功复用 OTP 同一套 session 落盘 +
 * 安全存储 flush 语义（RT 只走 body，无 cookie jar）。
 */

export type MobileOpaqueLoginStartRequest = components['schemas']['AuthOpaqueUnifiedStartLoginDTO']
export type MobileOpaqueLoginStartResponse =
  components['schemas']['AuthOpaqueUnifiedStartLoginResultDTO']
export type MobileOpaqueLoginFinishRequest = components['schemas']['AuthOpaqueFinishSignInDTO']
export type MobileOpaqueClientErrorRequest = components['schemas']['AuthOpaqueClientErrorDTO']
export type MobileOpaqueAuthSuccess = components['schemas']['AuthSuccessDTO']

export type MobileOpaqueErrorCode =
  | 'INVALID_IDENTIFIER'
  | 'PASSWORD_REQUIRED'
  | 'INVALID_CREDENTIALS'
  | 'REALM_CONFLICT'
  | 'RATE_LIMITED'
  | 'CHANNEL_DISABLED'
  | 'CHANNEL_UNAVAILABLE'
  | 'SIGNUP_BANNED'
  | 'ACCOUNT_BANNED'
  | 'DUPLICATE_SIGN_IN'
  | 'SESSION_ENDED'
  | 'CLIENT_MISMATCH'
  | 'SERVER_KEY_MISMATCH'
  | 'OPAQUE_UNAVAILABLE'
  | 'UNKNOWN'

export class MobileOpaqueError extends Error {
  readonly code: MobileOpaqueErrorCode
  /** 后端业务码；本地错误（标识/口令为空、OPAQUE 客户端失败）为空。 */
  readonly httpCode?: number

  constructor(code: MobileOpaqueErrorCode, message: string, httpCode?: number) {
    super(message)
    this.name = 'MobileOpaqueError'
    this.code = code
    this.httpCode = httpCode
  }
}

const OPAQUE_HTTP_ERROR_MAP: Readonly<Record<number, MobileOpaqueErrorCode>> = {
  [ResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS]: 'INVALID_CREDENTIALS',
  [ResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT]: 'REALM_CONFLICT',
  [ResponseCode.TOO_MANY_REQUESTS]: 'RATE_LIMITED',
  [ResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED]: 'RATE_LIMITED',
  [ResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN]: 'CHANNEL_DISABLED',
  [ResponseCode.SERVICE_UNAVAILABLE_DEPENDENCY_DOWN]: 'CHANNEL_UNAVAILABLE',
  [ResponseCode.SERVICE_UNAVAILABLE]: 'CHANNEL_UNAVAILABLE',
  [ResponseCode.BAD_REQUEST_DATA_ERROR]: 'INVALID_IDENTIFIER',
  [ResponseCode.BAD_REQUEST]: 'INVALID_IDENTIFIER',
  [ResponseCode.UNAUTHORIZED_SIGNUP_BANNED]: 'SIGNUP_BANNED',
  [ResponseCode.UNAUTHORIZED_ACCOUNT_BANNED]: 'ACCOUNT_BANNED',
  [ResponseCode.UNAUTHORIZED_DUPLICATE_AUTH]: 'DUPLICATE_SIGN_IN',
  [ResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_CLIENT_MISMATCH]: 'CLIENT_MISMATCH',
  [ResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED]: 'CHANNEL_DISABLED',
}

export function toMobileOpaqueError(error: unknown): MobileOpaqueError {
  if (error instanceof MobileOpaqueError) return error

  if (error instanceof MobileSessionError) {
    return new MobileOpaqueError(
      error.code === 'CLIENT_MISMATCH' ? 'CLIENT_MISMATCH' : 'UNKNOWN',
      error.message,
    )
  }

  if (error instanceof FetchHttpError) {
    const mapped = OPAQUE_HTTP_ERROR_MAP[error.code]
    return mapped === undefined
      ? new MobileOpaqueError('UNKNOWN', error.message, error.code)
      : new MobileOpaqueError(mapped, error.message, error.code)
  }

  return new MobileOpaqueError('UNKNOWN', error instanceof Error ? error.message : String(error))
}

export interface MobileOpaqueLoginInput {
  identifier: string
  password: string
}

export interface MobileOpaquePrimitives {
  startLogin: typeof startOpaqueLogin
  finishLogin: typeof finishOpaqueLogin
}

export interface OpaqueApi {
  login: (input: MobileOpaqueLoginInput) => Promise<StoredAuthSession>
}

export function createOpaqueApi(deps: {
  client: Pick<MobileHttpClient, 'post'>
  store: SessionStore
  identity: ExpectedSessionIdentity
  device: DeviceApi
  serverIdentifier?: string
  expectedServerStaticPublicKey?: string
  primitives?: MobileOpaquePrimitives
}): OpaqueApi {
  const primitives: MobileOpaquePrimitives = deps.primitives ?? {
    startLogin: startOpaqueLogin,
    finishLogin: finishOpaqueLogin,
  }
  const serverIdentifier = deps.serverIdentifier ?? MOBILE_OPAQUE_SERVER_IDENTIFIER
  const expectedServerStaticPublicKey =
    deps.expectedServerStaticPublicKey ?? MOBILE_OPAQUE_SERVER_STATIC_PUBLIC_KEY

  async function reportClientError(userName: string, clientError: IOpaqueClientError) {
    // 服务端 client-error 恒回 40103（仅写审计日志）：吞掉错误，避免掩盖本地错误分类
    try {
      await deps.client.post({
        url: AuthRoutes.OPAQUE_LOGIN_CLIENT_ERROR,
        data: { userName, clientError } satisfies MobileOpaqueClientErrorRequest,
      })
    } catch {
      // ignore
    }
  }

  return {
    async login(input: MobileOpaqueLoginInput): Promise<StoredAuthSession> {
      try {
        const identifier = input.identifier.trim()

        if (identifier === '') {
          throw new MobileOpaqueError('INVALID_IDENTIFIER', 'invalid login identifier')
        }

        if (normalizePassword(input.password).trim() === '') {
          throw new MobileOpaqueError('PASSWORD_REQUIRED', 'password required')
        }

        await deps.device.ensureRegistered()

        let startState: Awaited<ReturnType<typeof startOpaqueLogin>>

        try {
          startState = await primitives.startLogin(input.password)
        } catch (error) {
          throw new MobileOpaqueError(
            'OPAQUE_UNAVAILABLE',
            error instanceof Error ? error.message : 'OPAQUE client unavailable',
          )
        }

        const startResponse = await deps.client.post<MobileOpaqueLoginStartResponse>({
          url: AuthRoutes.OPAQUE_LOGIN_START,
          data: {
            identifier,
            identifierType: detectOpaqueIdentifierType(identifier),
            start: startState.start,
          } satisfies MobileOpaqueLoginStartRequest,
        })

        if (
          startResponse === null ||
          typeof startResponse !== 'object' ||
          typeof startResponse.start !== 'string' ||
          typeof startResponse.identifier !== 'string' ||
          startResponse.identifier === ''
        ) {
          throw new MobileOpaqueError('UNKNOWN', 'malformed OPAQUE start response')
        }

        const loginResult = await primitives.finishLogin({
          state: startState.state,
          response: startResponse.start,
          password: input.password,
          identifier: startResponse.identifier,
          serverIdentifier,
          expectedServerStaticPublicKey,
        })

        if (!loginResult.ok) {
          await reportClientError(startResponse.identifier, loginResult.error)

          throw new MobileOpaqueError(
            loginResult.error === OpaqueClientError.PASSWORD_ERROR
              ? 'INVALID_CREDENTIALS'
              : 'SERVER_KEY_MISMATCH',
            loginResult.error === OpaqueClientError.PASSWORD_ERROR
              ? 'invalid credentials'
              : 'server static public key mismatch',
          )
        }

        const response = await deps.client.post<MobileOpaqueAuthSuccess>({
          url: AuthRoutes.OPAQUE_LOGIN_FINISH,
          data: {
            userName: startResponse.identifier,
            finish: loginResult.finish,
          } satisfies MobileOpaqueLoginFinishRequest,
        })

        try {
          // SDK commitAuthResponse：校验 / 合并 / 写安全存储 / flush / 回读 / version++。
          // OPAQUE 复用客户端 `loginResult.exportKey`（client-only，不经服务端），经 options 写入统一
          // exportKey 安全存储槽（与其他登录方式本地生成的 exportKey 同字段 / 同消费路径）。
          const session = await applyAuthResponse(deps.store, response, deps.identity, {
            requireRefreshToken: true,
            requireSessionKey: true,
            // 登录是换会话：旧 RT / sessionKey / signKey 一律不继承。
            mode: 'login',
            exportKey: loginResult.exportKey,
          })
          return session
        } catch (error) {
          // 端不一致 / 响应残缺：不留下半截会话；经 SDK clearSession 统一清理（version / 事件 / step-up）。
          await clearMobileSessionAfterCommitFailure(deps.store, deps.identity, error)
          throw error
        }
      } catch (error) {
        throw toMobileOpaqueError(error)
      }
    },
  }
}
