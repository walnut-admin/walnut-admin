import type { components } from '@walnut/api-types'
import type { IOpaqueClientError } from '@walnut/contract'
import type { AppLoginResult } from './app-session'
import type { PasswordStrengthResult } from '@/utils/password-strength'
import {
  AuthRoutes,
  OpaqueClientError,
  WalnutAdminConstAppResponseCode as ResponseCode,
} from '@walnut/contract'
import {
  MINIAPP_OPAQUE_SERVER_IDENTIFIER,
  MINIAPP_OPAQUE_SERVER_STATIC_PUBLIC_KEY,
} from '@/const/auth'
import { httpClient } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'
import { validateLoginPassword, validatePasswordPolicy } from '@/utils/password-policy'
import { checkPasswordStrength } from '@/utils/password-strength'
import { RandomPoolError } from '@/utils/random-pool'
import { prepareStorageVault } from '@/utils/storage-crypto'
import {
  detectOpaqueIdentifierType,
  OpaqueServerStaticKeyMismatchError,
  OpaqueWasmUnavailableError,
} from '@/utils/wx-opaque'
import { applyAuthTokenPayload, resolveUserNameFromAccessToken } from './app-session'
import {
  clearAuthSession,
  clearPersistedAuthCredentials,
  decodeAccessTokenPayload,
  getAccessToken,
  getAuthSession,
} from './auth-token'
import { ensureDeviceRegistered } from './device'

/**
 * 小程序统一 OPAQUE 登录 / 口令自助（WXWebAssembly 适配，cap-wx CAP）。
 *
 * 协议真源：`@walnut/api-types` 的 DTO 与 `@walnut/contract` 路由；口令只在请求体 / 协议消息
 * 里出现，永不日志输出。OPAQUE 登录 / 状态 / 改密 / reauth 端点对 miniapp 开放（四端同权），
 * CAP / 设备 / 签名由 axios 拦截器与服务端守卫链统一处理。
 */

type OpaqueLoginStartRequest = components['schemas']['AuthOpaqueUnifiedStartLoginDTO']
type OpaqueLoginStartResponse = components['schemas']['AuthOpaqueUnifiedStartLoginResultDTO']
type OpaqueLoginFinishRequest = components['schemas']['AuthOpaqueFinishSignInDTO']
type OpaqueClientErrorRequest = components['schemas']['AuthOpaqueClientErrorDTO']
type AuthSuccessResponse = components['schemas']['AuthSuccessDTO']
type OpaquePasswordStatus = components['schemas']['AuthOpaquePasswordStatusDTO']
type OpaqueReauthStartRequest = components['schemas']['AuthOpaqueReauthStartDTO']
type OpaqueReauthFinishRequest = components['schemas']['AuthOpaqueReauthFinishDTO']
type OpaqueReauthTicket = components['schemas']['AuthOpaqueReauthTicketDTO']
type OpaqueReauthOtpSendRequest = components['schemas']['AuthOpaqueReauthOtpSendDTO']
type OpaqueReauthOtpVerifyRequest = components['schemas']['AuthOpaqueReauthOtpVerifyDTO']
type OpaqueRegisterStartRequest = components['schemas']['AuthOpaqueStartSignUpDTO']
type OpaqueRegisterFinishRequest = components['schemas']['AuthOpaqueFinishSignUpDTO']
type OpaqueChangePasswordStartRequest = components['schemas']['AuthOpaqueStartChangePasswordDTO']
type OpaqueChangePasswordFinishRequest = components['schemas']['AuthOpaqueFinishChangePasswordDTO']
type PasswordStrengthCheckRequest = components['schemas']['PasswordStrengthCheckRequestDTO']
type PasswordStrengthCheckResponse = components['schemas']['PasswordStrengthCheckResultDTO']

export type MiniAppOpaqueErrorCode =
  | 'INVALID_IDENTIFIER'
  | 'PASSWORD_REQUIRED'
  | 'PASSWORD_POLICY'
  | 'PASSWORD_LEAKED'
  | 'INVALID_VERIFY_CODE'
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
  | 'REAUTH_REQUIRED'
  | 'UNKNOWN'

export class MiniAppOpaqueError extends Error {
  readonly code: MiniAppOpaqueErrorCode
  readonly httpCode?: number

  constructor(code: MiniAppOpaqueErrorCode, message: string, httpCode?: number) {
    super(message)
    this.name = 'MiniAppOpaqueError'
    this.code = code
    this.httpCode = httpCode
  }
}

const OPAQUE_HTTP_ERROR_MAP: Readonly<Record<number, MiniAppOpaqueErrorCode>> = {
  [ResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS]: 'INVALID_CREDENTIALS',
  [ResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT]: 'REALM_CONFLICT',
  [ResponseCode.TOO_MANY_REQUESTS]: 'RATE_LIMITED',
  [ResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED]: 'RATE_LIMITED',
  [ResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN]: 'CHANNEL_DISABLED',
  [ResponseCode.SERVICE_UNAVAILABLE_DEPENDENCY_DOWN]: 'CHANNEL_UNAVAILABLE',
  [ResponseCode.SERVICE_UNAVAILABLE]: 'CHANNEL_UNAVAILABLE',
  [ResponseCode.BAD_REQUEST_DATA_ERROR]: 'INVALID_IDENTIFIER',
  [ResponseCode.UNAUTHORIZED_SIGNUP_BANNED]: 'SIGNUP_BANNED',
  [ResponseCode.UNAUTHORIZED_ACCOUNT_BANNED]: 'ACCOUNT_BANNED',
  [ResponseCode.UNAUTHORIZED_DUPLICATE_AUTH]: 'DUPLICATE_SIGN_IN',
  [ResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_CLIENT_MISMATCH]: 'CLIENT_MISMATCH',
  [ResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED]: 'CHANNEL_DISABLED',
  [ResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE]: 'SESSION_ENDED',
}

export function toMiniAppOpaqueError(
  error: unknown,
  badRequestCode: MiniAppOpaqueErrorCode = 'PASSWORD_POLICY',
): MiniAppOpaqueError {
  if (error instanceof MiniAppOpaqueError) return error

  if (error instanceof OpaqueServerStaticKeyMismatchError) {
    return new MiniAppOpaqueError('SERVER_KEY_MISMATCH', error.message)
  }
  if (error instanceof OpaqueWasmUnavailableError || error instanceof RandomPoolError) {
    return new MiniAppOpaqueError('OPAQUE_UNAVAILABLE', error.message)
  }

  if (error instanceof MiniAppHttpError) {
    if (error.code === ResponseCode.BAD_REQUEST) {
      return new MiniAppOpaqueError(badRequestCode, error.message, error.code)
    }
    const mapped = OPAQUE_HTTP_ERROR_MAP[error.code]
    if (mapped !== undefined) return new MiniAppOpaqueError(mapped, error.message, error.code)
    return new MiniAppOpaqueError('UNKNOWN', error.message, error.code)
  }

  return new MiniAppOpaqueError('UNKNOWN', error instanceof Error ? error.message : String(error))
}

export interface MiniAppOpaquePrimitives {
  startLogin: (password: string) => Promise<{ state: string; start: string }>
  finishLogin: (input: {
    state: string
    response: string
    password: string
    identifier: string
    serverIdentifier: string
    expectedServerStaticPublicKey?: string
  }) => Promise<
    | {
        ok: true
        finish: string
        sessionKey: string
        exportKey: string
        serverStaticPublicKey: string
      }
    | { ok: false; error: IOpaqueClientError }
  >
  startRegistration: (password: string) => Promise<{ state: string; registrationRequest: string }>
  finishRegistration: (input: {
    state: string
    response: string
    password: string
    identifier: string
    serverIdentifier: string
    expectedServerStaticPublicKey?: string
  }) => Promise<{ registrationRecord: string; exportKey: string; serverStaticPublicKey: string }>
}

export interface OpaqueCallOptions {
  primitives?: MiniAppOpaquePrimitives
  serverIdentifier?: string
  expectedServerStaticPublicKey?: string
}

let runtimePrimitives: Promise<MiniAppOpaquePrimitives> | null = null

async function resolvePrimitives(options: OpaqueCallOptions): Promise<MiniAppOpaquePrimitives> {
  if (options.primitives !== undefined) return options.primitives
  runtimePrimitives ??= import('./opaque-runtime')
    .then((module) => module.getRuntimeOpaqueAdapter())
    .catch((error: unknown) => {
      runtimePrimitives = null
      throw error
    })
  return runtimePrimitives
}

function resolveServerIdentifier(options: OpaqueCallOptions): string {
  return options.serverIdentifier ?? MINIAPP_OPAQUE_SERVER_IDENTIFIER
}

function resolveExpectedKey(options: OpaqueCallOptions): string {
  return options.expectedServerStaticPublicKey ?? MINIAPP_OPAQUE_SERVER_STATIC_PUBLIC_KEY
}

function currentOpaqueUserName(): string {
  const payload = decodeAccessTokenPayload(getAccessToken())
  if (payload !== null && typeof payload.userName === 'string' && payload.userName !== '') {
    return payload.userName
  }
  return getAuthSession()?.userName ?? ''
}

function requireCurrentOpaqueUserName(): string {
  const userName = currentOpaqueUserName()
  if (userName === '') {
    throw new MiniAppOpaqueError('SESSION_ENDED', 'current session has no userName')
  }
  return userName
}

async function reportClientError(userName: string, clientError: IOpaqueClientError): Promise<void> {
  try {
    await httpClient.post<unknown>({
      url: AuthRoutes.OPAQUE_LOGIN_CLIENT_ERROR,
      data: { userName, clientError } satisfies OpaqueClientErrorRequest,
    })
  } catch {
    // 服务端 client-error 恒回 40103（仅审计）；吞掉避免掩盖本地错误分类。
  }
}

export function opaqueLoginStartAPI(data: OpaqueLoginStartRequest) {
  return httpClient.post<OpaqueLoginStartResponse>({
    url: AuthRoutes.OPAQUE_LOGIN_START,
    data,
  })
}

export function opaqueLoginFinishAPI(data: OpaqueLoginFinishRequest) {
  return httpClient.post<AuthSuccessResponse>({ url: AuthRoutes.OPAQUE_LOGIN_FINISH, data })
}

export function getOpaquePasswordStatusAPI() {
  return httpClient.get<OpaquePasswordStatus>({ url: AuthRoutes.OPAQUE_USER_STATUS })
}

export function opaqueReauthStartAPI(data: OpaqueReauthStartRequest) {
  return httpClient.post<string>({ url: AuthRoutes.OPAQUE_USER_REAUTH_START, data })
}

export function opaqueReauthFinishAPI(data: OpaqueReauthFinishRequest) {
  return httpClient.post<OpaqueReauthTicket>({ url: AuthRoutes.OPAQUE_USER_REAUTH_FINISH, data })
}

export function opaqueReauthOtpSendAPI(data: OpaqueReauthOtpSendRequest) {
  return httpClient.post<boolean>({ url: AuthRoutes.OPAQUE_USER_REAUTH_OTP_SEND, data })
}

export function opaqueReauthOtpVerifyAPI(data: OpaqueReauthOtpVerifyRequest) {
  return httpClient.post<OpaqueReauthTicket>({
    url: AuthRoutes.OPAQUE_USER_REAUTH_OTP_VERIFY,
    data,
  })
}

export function opaqueRegisterStartAPI(data: OpaqueRegisterStartRequest) {
  return httpClient.post<string>({ url: AuthRoutes.OPAQUE_USER_REGISTER_START, data })
}

export function opaqueRegisterFinishAPI(data: OpaqueRegisterFinishRequest) {
  return httpClient.post<boolean>({ url: AuthRoutes.OPAQUE_USER_REGISTER_FINISH, data })
}

export function opaqueChangePasswordStartAPI(data: OpaqueChangePasswordStartRequest) {
  return httpClient.post<string>({
    url: AuthRoutes.OPAQUE_USER_CHANGE_PASSWORD_START,
    data,
  })
}

export function opaqueChangePasswordFinishAPI(data: OpaqueChangePasswordFinishRequest) {
  return httpClient.post<boolean>({
    url: AuthRoutes.OPAQUE_USER_CHANGE_PASSWORD_FINISH,
    data,
  })
}

export async function loginWithOpaque(
  input: { identifier: string; password: string },
  options: OpaqueCallOptions = {},
): Promise<AppLoginResult> {
  try {
    const identifier = input.identifier.trim()
    if (identifier === '') {
      throw new MiniAppOpaqueError('INVALID_IDENTIFIER', 'invalid login identifier')
    }
    if (!validateLoginPassword(input.password)) {
      throw new MiniAppOpaqueError('PASSWORD_REQUIRED', 'password required')
    }

    await ensureDeviceRegistered()
    const primitives = await resolvePrimitives(options)
    const serverIdentifier = resolveServerIdentifier(options)
    const expectedKey = resolveExpectedKey(options)

    let startState: { state: string; start: string }
    try {
      startState = await primitives.startLogin(input.password)
    } catch (error) {
      throw new MiniAppOpaqueError(
        'OPAQUE_UNAVAILABLE',
        error instanceof Error ? error.message : 'OPAQUE client unavailable',
      )
    }

    const startResponse = await opaqueLoginStartAPI({
      identifier,
      identifierType: detectOpaqueIdentifierType(identifier),
      start: startState.start,
    })
    if (
      startResponse === null ||
      typeof startResponse !== 'object' ||
      typeof startResponse.start !== 'string' ||
      typeof startResponse.identifier !== 'string' ||
      startResponse.identifier === ''
    ) {
      throw new MiniAppOpaqueError('UNKNOWN', 'malformed OPAQUE start response')
    }

    const loginResult = await primitives.finishLogin({
      state: startState.state,
      response: startResponse.start,
      password: input.password,
      identifier: startResponse.identifier,
      serverIdentifier,
      expectedServerStaticPublicKey: expectedKey,
    })
    if (!loginResult.ok) {
      await reportClientError(startResponse.identifier, loginResult.error)
      throw new MiniAppOpaqueError(
        loginResult.error === OpaqueClientError.PASSWORD_ERROR
          ? 'INVALID_CREDENTIALS'
          : 'SERVER_KEY_MISMATCH',
        loginResult.error === OpaqueClientError.PASSWORD_ERROR
          ? 'invalid credentials'
          : 'server static public key mismatch',
      )
    }

    const response = await opaqueLoginFinishAPI({
      userName: startResponse.identifier,
      finish: loginResult.finish,
    })

    const vaultReady = await prepareStorageVault()
    if (!vaultReady) clearPersistedAuthCredentials()

    // OPAQUE 复用客户端 `finishOpaqueLogin().exportKey`（client-only、账号 + 口令稳定；不经服务端）。
    // 经 options 交给 `applyAuthTokenPayload` 写入统一 `exportKey` 状态（与其他登录方式本地生成的
    // exportKey 同一字段 / 同一语义 / 同一消费路径）。
    return await applyAuthTokenPayload(
      response,
      resolveUserNameFromAccessToken(response.accessToken),
      '',
      { mode: 'login', exportKey: loginResult.exportKey },
    )
  } catch (error) {
    throw toMiniAppOpaqueError(error, 'INVALID_IDENTIFIER')
  }
}

/** 口令强度 / 泄露检查（fail-open）；命中泄露时调用方据此拒绝。 */
export async function checkNewPasswordStrength(password: string): Promise<PasswordStrengthResult> {
  return checkPasswordStrength(password, async (prefix) => {
    const response = await httpClient.post<PasswordStrengthCheckResponse>({
      url: AuthRoutes.PASSWORD_STRENGTH_CHECK,
      data: { prefix } satisfies PasswordStrengthCheckRequest,
    })
    return response
  })
}

async function assertNewPasswordAllowed(password: string, identifier: string): Promise<string> {
  const validation = validatePasswordPolicy(password, identifier)
  if (!validation.ok) {
    throw new MiniAppOpaqueError('PASSWORD_POLICY', validation.code ?? 'password policy')
  }

  const strength = await checkNewPasswordStrength(password)
  if (strength.leaked) {
    throw new MiniAppOpaqueError('PASSWORD_LEAKED', `password leaked (count=${strength.count})`)
  }

  return validation.normalized
}

export async function sendOpaqueReauthOtp(type: 'email' | 'sms'): Promise<boolean> {
  try {
    return await opaqueReauthOtpSendAPI({ type })
  } catch (error) {
    throw toMiniAppOpaqueError(error, 'INVALID_IDENTIFIER')
  }
}

export async function verifyOpaqueReauthOtp(
  type: 'email' | 'sms',
  verifyCode: string,
): Promise<OpaqueReauthTicket> {
  try {
    const code = verifyCode.trim()
    if (code === '') {
      throw new MiniAppOpaqueError('INVALID_VERIFY_CODE', 'verify code required')
    }
    return await opaqueReauthOtpVerifyAPI({ type, verifyCode: code })
  } catch (error) {
    throw toMiniAppOpaqueError(error, 'INVALID_VERIFY_CODE')
  }
}

/** 用 reauth ticket 设置 / 重置口令（register/start → finish）。成功后服务端已全端下线。 */
export async function setOpaquePasswordWithReauthTicket(
  input: { newPassword: string; reauthToken: string; type?: 'email' | 'sms'; verifyCode?: string },
  options: OpaqueCallOptions = {},
): Promise<boolean> {
  try {
    const userName = requireCurrentOpaqueUserName()
    const newPassword = await assertNewPasswordAllowed(input.newPassword, userName)
    if (input.reauthToken.trim() === '') {
      throw new MiniAppOpaqueError('REAUTH_REQUIRED', 'reauth ticket required')
    }

    const primitives = await resolvePrimitives(options)
    const serverIdentifier = resolveServerIdentifier(options)
    const expectedKey = resolveExpectedKey(options)
    const registrationStart = await primitives.startRegistration(newPassword)
    const registrationResponse = await opaqueRegisterStartAPI({
      start: registrationStart.registrationRequest,
      reauthToken: input.reauthToken,
    })
    if (typeof registrationResponse !== 'string' || registrationResponse === '') {
      throw new MiniAppOpaqueError('UNKNOWN', 'malformed registration start response')
    }

    const registrationFinish = await primitives.finishRegistration({
      state: registrationStart.state,
      response: registrationResponse,
      password: newPassword,
      identifier: userName,
      serverIdentifier,
      expectedServerStaticPublicKey: expectedKey,
    })
    const ok = await opaqueRegisterFinishAPI({
      finish: registrationFinish.registrationRecord,
      reauthToken: input.reauthToken,
    })
    if (ok) clearAuthSession()
    return ok
  } catch (error) {
    throw toMiniAppOpaqueError(error, 'PASSWORD_POLICY')
  }
}

/** 旧口令 OPAQUE reauth → change-password/start → finish；成功后服务端全端下线。 */
export async function changeOpaquePassword(
  input: { currentPassword: string; newPassword: string },
  options: OpaqueCallOptions = {},
): Promise<boolean> {
  try {
    const userName = requireCurrentOpaqueUserName()
    if (!validateLoginPassword(input.currentPassword)) {
      throw new MiniAppOpaqueError('PASSWORD_REQUIRED', 'current password required')
    }
    const newPassword = await assertNewPasswordAllowed(input.newPassword, userName)

    const primitives = await resolvePrimitives(options)
    const serverIdentifier = resolveServerIdentifier(options)
    const expectedKey = resolveExpectedKey(options)

    const reauthStartState = await primitives.startLogin(input.currentPassword)
    const reauthResponse = await opaqueReauthStartAPI({ start: reauthStartState.start })
    if (typeof reauthResponse !== 'string' || reauthResponse === '') {
      throw new MiniAppOpaqueError('UNKNOWN', 'malformed reauth start response')
    }

    const reauthResult = await primitives.finishLogin({
      state: reauthStartState.state,
      response: reauthResponse,
      password: input.currentPassword,
      identifier: userName,
      serverIdentifier,
      expectedServerStaticPublicKey: expectedKey,
    })
    if (!reauthResult.ok) {
      throw new MiniAppOpaqueError(
        reauthResult.error === OpaqueClientError.PASSWORD_ERROR
          ? 'INVALID_CREDENTIALS'
          : 'SERVER_KEY_MISMATCH',
        reauthResult.error,
      )
    }

    const ticket = await opaqueReauthFinishAPI({ finish: reauthResult.finish })
    if (typeof ticket.reauthToken !== 'string' || ticket.reauthToken === '') {
      throw new MiniAppOpaqueError('REAUTH_REQUIRED', 'malformed reauth ticket')
    }

    const changeStart = await primitives.startRegistration(newPassword)
    const changeResponse = await opaqueChangePasswordStartAPI({
      start: changeStart.registrationRequest,
      reauthToken: ticket.reauthToken,
    })
    if (typeof changeResponse !== 'string' || changeResponse === '') {
      throw new MiniAppOpaqueError('UNKNOWN', 'malformed change-password start response')
    }

    const changeFinish = await primitives.finishRegistration({
      state: changeStart.state,
      response: changeResponse,
      password: newPassword,
      identifier: userName,
      serverIdentifier,
      expectedServerStaticPublicKey: expectedKey,
    })
    const ok = await opaqueChangePasswordFinishAPI({
      finish: changeFinish.registrationRecord,
      reauthToken: ticket.reauthToken,
    })
    if (ok) clearAuthSession()
    return ok
  } catch (error) {
    throw toMiniAppOpaqueError(error, 'PASSWORD_POLICY')
  }
}
