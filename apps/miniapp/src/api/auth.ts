import type {
  AuthOpaqueClientErrorRequest,
  AuthOpaqueFinishSignInRequest,
  AuthOpaqueStartSignInRequest,
  AuthTokenPayload,
} from '@walnut/api-types'
import type { AuthSession } from './auth-token'
import { AuthRoutes, ClientType, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { OpaqueClientError } from '@walnut/contract/identity'
import { httpClient } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'
import {
  clearAuthSession,
  setAuthSession,
  setRefreshToken,
  setRememberedUserName,
  setSignCredentials,
} from './auth-token'
import { ensureDeviceRegistered } from './device'

/**
 * 认证 API 与 OPAQUE 登录流程（对齐 admin 的 `AuthWithOpaque`）。
 * 协议真源：admin 的 `user-auth.ts`、服务端 `opaque.user.controller`、`@walnut/api-types`。
 *
 * 多端通道：固定声明 `x-client-type: miniapp`；登录前先登记设备拿 deviceId；
 * 非浏览器端响应体的 `refreshToken`（jti）落独立凭证存储。
 *
 * 登录入口当前未对小程序开放（运行期 / 端白名单），4 步协议与凭证落盘保持可测，
 * 不伪造登录成功。
 */

/** 与 server 的 `APP_NAME`（OPAQUE identifiers.server）逐字一致，见 env-local 注释。 */
export const OPAQUE_SERVER_IDENTIFIER = 'walnut-admin'

export type AuthErrorCode =
  | 'OPAQUE_RUNTIME_UNSUPPORTED'
  | 'INVALID_CREDENTIALS'
  | 'SERVER_KEY_MISMATCH'
  | 'SERVER_SECURITY_BLOCKED'
  | 'CLIENT_MISMATCH'
  | 'CLIENT_NOT_ALLOWED'
  | 'SESSION_ABSOLUTE_EXPIRED'
  | 'RT_REUSE_DETECTED'
  | 'DUPLICATE_SIGN_IN'
  | 'MISSING_CONFIG'
  | 'UNKNOWN'

export class MiniAppAuthError extends Error {
  readonly code: AuthErrorCode
  readonly httpCode?: number

  constructor(code: AuthErrorCode, message: string, httpCode?: number) {
    super(message)
    this.name = 'MiniAppAuthError'
    this.code = code
    this.httpCode = httpCode
  }
}

// ============ API 端点（contract 常量，不写字面量） ============

export function opaqueLoginStartAPI(data: AuthOpaqueStartSignInRequest) {
  return httpClient.post<string>({ url: AuthRoutes.OPAQUE_USER_LOGIN_START, data })
}

export function opaqueLoginFinishAPI(data: AuthOpaqueFinishSignInRequest) {
  return httpClient.post<AuthTokenPayload>({ url: AuthRoutes.OPAQUE_USER_LOGIN_FINISH, data })
}

export function opaqueLoginClientErrorAPI(data: AuthOpaqueClientErrorRequest) {
  // 服务端该端点**恒抛 40103**（只写 auth 日志，不返回 boolean）。调用方必须吞掉错误。
  return httpClient.post<boolean>({ url: AuthRoutes.OPAQUE_USER_LOGIN_CLIENT_ERROR, data })
}

/** 登出（服务端按 RT cookie 撤 refresh 行）。同样依赖 cookie 通道。 */
export function signoutAPI() {
  return httpClient.post<boolean>({ url: AuthRoutes.SIGNOUT })
}

// ============ OPAQUE 运行期能力探测 ============

type OpaqueModule = typeof import('@serenity-kit/opaque')

let opaqueModulePromise: Promise<OpaqueModule> | null = null

/**
 * 小程序运行时能否跑 `@serenity-kit/opaque`：
 *   · 标准 `WebAssembly`（DevTools / 真机均为 undefined，只有 `WXWebAssembly`）；
 *   · `atob`（内联 WASM 的 base64 解码；Web Runtime 会注入）；
 *   · **原生 WebCrypto**（`crypto.subtle` + `crypto.getRandomValues`）。`@wevu/web-apis` 的
 */
export function isOpaqueRuntimeSupported(): boolean {
  const runtime = globalThis as {
    WebAssembly?: unknown
    atob?: unknown
    crypto?: { getRandomValues?: unknown; subtle?: unknown }
  }

  return (
    typeof runtime.WebAssembly !== 'undefined' &&
    typeof runtime.atob === 'function' &&
    typeof runtime.crypto?.getRandomValues === 'function' &&
    typeof runtime.crypto?.subtle !== 'undefined'
  )
}

function loadOpaque(): Promise<OpaqueModule> {
  opaqueModulePromise ??= import('@serenity-kit/opaque')
    .then(async (module) => {
      // 模块求值时就异步实例化内联 WASM；`client.*` 是同步函数，必须显式等 `ready`
      // （admin 的 `loadOpaque` 同一理由）。
      await module.ready
      return module
    })
    .catch((error: unknown) => {
      opaqueModulePromise = null
      throw error
    })

  return opaqueModulePromise
}

// ============ 错误映射 ============

const SECURITY_BLOCKED_CODES: ReadonlySet<number> = new Set([
  WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED,
  WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_LOCKED,
  WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_BANNED,
  WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_BOT_DETECTED,
  WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_SUSPICIOUS_REQUEST,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_BOT_VERIFY_FAILED,
])

/** 把传输层错误翻成页面可分支的 `MiniAppAuthError`。 */
export function toMiniAppAuthError(error: unknown): MiniAppAuthError {
  if (error instanceof MiniAppAuthError) return error

  if (error instanceof MiniAppHttpError) {
    if (error.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS) {
      return new MiniAppAuthError('INVALID_CREDENTIALS', error.message, error.code)
    }
    if (error.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH) {
      return new MiniAppAuthError('CLIENT_MISMATCH', error.message, error.code)
    }
    if (error.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED) {
      return new MiniAppAuthError('CLIENT_NOT_ALLOWED', error.message, error.code)
    }
    if (error.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED) {
      return new MiniAppAuthError('SESSION_ABSOLUTE_EXPIRED', error.message, error.code)
    }
    if (error.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED) {
      return new MiniAppAuthError('RT_REUSE_DETECTED', error.message, error.code)
    }
    // 40109：传输层已 best-effort 撤掉旧 RT；页面提示「已结束本设备旧会话，请重新登录」。
    if (error.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH) {
      return new MiniAppAuthError('DUPLICATE_SIGN_IN', error.message, error.code)
    }
    if (SECURITY_BLOCKED_CODES.has(error.code)) {
      return new MiniAppAuthError('SERVER_SECURITY_BLOCKED', error.message, error.code)
    }
    return new MiniAppAuthError('UNKNOWN', error.message, error.code)
  }

  return new MiniAppAuthError('UNKNOWN', error instanceof Error ? error.message : String(error))
}

async function reportClientError(
  userName: string,
  clientError: AuthOpaqueClientErrorRequest['clientError'],
): Promise<void> {
  try {
    await opaqueLoginClientErrorAPI({ userName, clientError })
  } catch {
    // 该端点恒抛 40103（服务端只写日志）；回报失败不影响主流程的错误提示。
  }
}

// ============ 登录 ============

export interface OpaqueLoginInput {
  userName: string
  password: string
  rememberMe: boolean
}

export interface OpaqueLoginResult extends AuthSession {
  accessToken: string
  sessionKey: string
}

/**
 * 登录 / 刷新 / 微信登录响应里本端会消费的字段子集。
 *
 * 用结构类型而不是直接收 `AuthTokenPayload`：微信登录（`AuthWechatLoginResponseDTO`）
 * 的字段在 wire 上都是可选的（`status=phone_required` 时没有 token），而普通登录
 * （`AuthSuccessDTO`）的 `accessToken` / `sessionKey` 是必填。两边都落进同一管道。
 */
export interface AuthTokenPayloadLike {
  accessToken?: string
  sessionKey?: string
  refreshToken?: string
  clientType?: string
  signKey?: string
  signKeyId?: string
  signKeyExpiresAt?: number
}

/**
 * 把登录 / 刷新的 token 响应写进端侧凭证存储（纯函数，单测直接消费）。
 * 没有 refreshToken 时保留已有 RT；sessionKey 为空时用 OPAQUE finish 的会话密钥兜底。
 * 微信登录的 signKey 三件套齐全才写入；`clientType` 存在时必须是 miniapp（防通道串端）。
 */
export function applyAuthTokenPayload(
  payload: AuthTokenPayloadLike,
  userName: string,
  fallbackSessionKey = '',
): OpaqueLoginResult {
  if (!payload.accessToken) {
    throw new MiniAppAuthError('UNKNOWN', 'login response is missing accessToken')
  }

  if (payload.clientType !== undefined && payload.clientType !== ClientType.MINIAPP) {
    throw new MiniAppAuthError(
      'CLIENT_MISMATCH',
      `miniapp received a ${payload.clientType} token payload`,
    )
  }

  const session: OpaqueLoginResult = {
    accessToken: payload.accessToken,
    // 服务端 refresh 响应可能省略 sessionKey；空串按缺失处理，回落到登录握手值。
    sessionKey: payload.sessionKey || fallbackSessionKey,
    userName,
  }

  setAuthSession(session)
  if (payload.refreshToken) setRefreshToken(payload.refreshToken)

  if (
    payload.signKey &&
    payload.signKeyId &&
    typeof payload.signKeyExpiresAt === 'number' &&
    Number.isFinite(payload.signKeyExpiresAt)
  ) {
    setSignCredentials({
      signKey: payload.signKey,
      signKeyId: payload.signKeyId,
      expiresAt: payload.signKeyExpiresAt,
    })
  }

  return session
}

/**
 * OPAQUE 登录 4 步（start → finish），成功后把 AT / sessionKey / refreshToken 落本地。
 * 登录前确保设备已登记（x-device-id）：非浏览器端的 RT 行 / 会话策略按设备维度绑定，
 * 没有 deviceId 的登录在服务端过不了 DeviceGuard。
 */
export async function loginWithOpaque(input: OpaqueLoginInput): Promise<OpaqueLoginResult> {
  const userName = input.userName.trim()
  if (!userName || !input.password) {
    throw new MiniAppAuthError('INVALID_CREDENTIALS', 'UserName and password are required')
  }

  if (!isOpaqueRuntimeSupported()) {
    throw new MiniAppAuthError(
      'OPAQUE_RUNTIME_UNSUPPORTED',
      'OPAQUE requires standard WebAssembly + crypto.getRandomValues, which are not available in the WeChat mini program runtime',
    )
  }

  try {
    await ensureDeviceRegistered()
    const opaque = await loadOpaque()

    // 步骤 1：客户端开始登录（口令只在本机参与协议，永不离开设备）。
    const { clientLoginState, startLoginRequest } = opaque.client.startLogin({
      password: input.password,
    })

    // 步骤 2：把 startLoginRequest 发给服务端，取回 loginResponse。
    const loginResponse = await opaqueLoginStartAPI({ userName, start: startLoginRequest })

    // 步骤 3：客户端完成登录；null / undefined 通常是口令错误。
    const loginResult = opaque.client.finishLogin({
      clientLoginState,
      loginResponse,
      password: input.password,
      identifiers: {
        client: userName,
        server: OPAQUE_SERVER_IDENTIFIER,
      },
    })

    if (!loginResult) {
      await reportClientError(userName, OpaqueClientError.PASSWORD_ERROR)
      throw new MiniAppAuthError('INVALID_CREDENTIALS', 'Invalid username or password')
    }

    // serverStaticPublicKey 校验：防中间人（admin 同款；值来自构建期 env）。
    const expectedServerKey = import.meta.env.VITE_SERVER_STATIC_PUBLIC_KEY
    if (!expectedServerKey) {
      throw new MiniAppAuthError(
        'MISSING_CONFIG',
        'VITE_SERVER_STATIC_PUBLIC_KEY is not configured for this build',
      )
    }
    if (loginResult.serverStaticPublicKey !== expectedServerKey) {
      await reportClientError(userName, OpaqueClientError.SERVER_STATIC_KEY_MISMATCH)
      throw new MiniAppAuthError(
        'SERVER_KEY_MISMATCH',
        'Server static public key mismatch (possible MITM or AUTH_OPAQUE_SECRET changed)',
      )
    }

    // 步骤 4：提交 finishLoginRequest，服务端签发 AT；非浏览器端响应体另带 RT jti。
    const res = await opaqueLoginFinishAPI({
      userName,
      finish: loginResult.finishLoginRequest,
    })

    const session = applyAuthTokenPayload(res, userName, loginResult.sessionKey)

    // 记住我：只存用户名（不存密码）。admin 存加密口令；小程序 storage 没有等价加密，
    // 存明文口令不可接受，所以本端刻意收窄到用户名。
    if (input.rememberMe) setRememberedUserName(userName)
    else setRememberedUserName('')

    return session
  } catch (error) {
    throw toMiniAppAuthError(error)
  }
}

/**
 * 登出：先尽力调服务端撤 RT（本端通过 `x-refresh-token` 回传已存的 jti），无论成功与否
 * 都清本地会话。服务端失败（网络 / 端策略）不阻断本地清态，避免「点了退出还带着过期
 * AT 继续请求」。
 */
export async function signout(): Promise<void> {
  try {
    await signoutAPI()
  } catch {
    // 见函数注释：服务端撤 RT 失败不阻断本地登出。
  } finally {
    clearAuthSession()
  }
}
