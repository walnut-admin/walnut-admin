import type { components } from '@walnut/api-types'
import type { BaseAPIHttpClient } from '@walnut/client/api/base'
import type { CapTokenSolver } from './cap'
import type { AuthTokenResponseLike, SessionStore, SignCredentials } from '@/session/session'
import {
  AuthRoutes,
  Locale,
  RequestHeaders,
  SecurityRoutes,
  SystemEndpointRoutes,
  WalnutAdminConstAppResponseCode,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import { parseResponseEnvelope } from '@walnut/utils/http-envelope'
import { splitPathAndQuery } from '@walnut/utils/sign-raw'
import { mfaStepUpTracker } from '@/session/mfa-step-up'
import {
  applyAuthResponse,
  createSessionStore,
  getSessionRealm,
  isSignCredentialsUsable,
  MobileSessionError,
} from '@/session/session'
import { createBrowserStorage } from '@/session/storage'
import { assertRealmAllowsRequest, MOBILE_APP_CLIENT_TYPE, MOBILE_APP_SIGN_UA } from './clientType'
import { buildNativeSignHeaders } from './sign'
import { joinApiUrl } from './url'

/**
 * 移动壳的真实 HTTP 客户端（fetch，无 cookie jar）。
 * 固定 x-client-type=mobile-app / device / fingerprint；登录后 Authorization + native 签名
 * （最小三头 X-Sign: v1.<kid>.<hmac> / X-Nonce / X-Timestamp）。RT 只走 body（refresh / signout）；
 * 仅 MFA verify 三端点走 `x-refresh-token` header。端点准入按会话 realm（AT claim），登录前不猜形态。
 * 401：40101/40120 刷新；40112/40113 重签；40109/40121/40123/40124/40102 清态；
 * 40122 是能力拒绝，不清会话；40114/40115 交给登录页 MFA。
 * LINK: self-built-qr-device-login-plan.md §5.2/§5.3 ｜ auth-realm-from-account-plan.md §2
 */

type SignKeyResponse = components['schemas']['AuthMiniAppSignKeyResponseDTO']

export interface FetchHttpClientOptions {
  /** 空串 = 同源相对路径（浏览器开发经 Vite proxy）；绝对地址用于原生壳 / 生产。 */
  baseURL?: string
  /** 会话存储；缺省创建一个 localStorage 后端（app 内应注入共享单例）。 */
  sessionStore?: SessionStore
  /** 单测注入点；默认 `globalThis.fetch`。 */
  fetch?: typeof fetch
  /** 单测注入时钟 / nonce。 */
  now?: () => number
  nonce?: () => string
  /** `Accept-Language` 来源；缺省按 navigator.language 归一。 */
  language?: () => string
  /** CAP 求解器（app 单例注入；未注入时不发送 / 不求解 CAP） */
  capSolver?: CapTokenSolver | null
  /** 会话被清空时的回调（UI 用来回登录页）；错误本身仍会抛出。 */
  onSessionCleared?: (reason: 'duplicate' | 'client-mismatch' | 'expired') => void
}

export class FetchHttpError extends Error {
  readonly code: number

  constructor(code: number, message: string) {
    super(message)
    this.name = 'FetchHttpError'
    this.code = code
  }
}

/**
 * 服务端还没有该端的 native sign 通道（`/security/sign/miniapp/key` → 40122）。
 * 会话本身有效，**不能**按 40122 清态；上层展示「签名通道未就绪」即可。
 */
export class SignChannelUnavailableError extends Error {
  readonly code: number

  constructor(code: number, message: string) {
    super(message)
    this.name = 'SignChannelUnavailableError'
    this.code = code
  }
}

/** 刷新 / 登出 / 设备登记 / 登录入口 / CAP 自助端点：不参与 native 签名。 */
const UNSIGNED_PATHS: ReadonlySet<string> = new Set([
  AuthRoutes.OTP_SEND,
  AuthRoutes.OTP_VERIFY,
  AuthRoutes.OPAQUE_LOGIN_START,
  AuthRoutes.OPAQUE_LOGIN_FINISH,
  AuthRoutes.OPAQUE_LOGIN_CLIENT_ERROR,
  AuthRoutes.REFRESH,
  AuthRoutes.SIGNOUT,
  AuthRoutes.CAPABILITIES,
  AuthRoutes.APP_CAPABILITIES,
  AuthRoutes.PASSWORD_STRENGTH_CHECK,
  SecurityRoutes.CAP_CHALLENGE,
  SecurityRoutes.CAP_REDEEM,
  SecurityRoutes.SIGN_MINIAPP_KEY,
  SecurityRoutes.SIGN_INITIAL,
  SecurityRoutes.SIGN_AES_KEY,
  SystemEndpointRoutes.DEVICE_INITIAL,
])

/**
 * 需要随请求带 `x-refresh-token`（RT jti）的端点：**仅第二因子验证三端点**。
 * 服务端 `AuthRefreshEntryGuard` 在轮换前校验并换锁 RT 行；原生端没有 cookie jar，
 * 且这三个端点的 body 是 `{ code, trusted }`（没有 refreshToken 字段），必须走 header。
 *
 * refresh / signout **只走 body.refreshToken**（服务端三通道 cookie → header → body，
 * body 是原生端协议真源）：不再同时发 header，避免同一 RT 在一条请求里出现两次。
 * `AuthRefreshEntryGuard` 与 `JwtRefreshGuard` 都从 body 回落到同一 jti。
 */
const REFRESH_TOKEN_HEADER_PATHS: ReadonlySet<string> = new Set([
  AuthRoutes.MFA_VERIFY,
  SystemEndpointRoutes.USER_MFA_TOTP_VERIFY,
  SystemEndpointRoutes.USER_MFA_WEBAUTHN_AUTHENTICATE_VERIFY,
])

function isRefreshTokenHeaderPath(path: string): boolean {
  return REFRESH_TOKEN_HEADER_PATHS.has(splitPathAndQuery(path).path)
}

/** CAP challenge / redeem 自身不参与 CAP 重试（避免求解递归） */
const CAP_BYPASS_PATHS: ReadonlySet<string> = new Set([
  SecurityRoutes.CAP_CHALLENGE,
  SecurityRoutes.CAP_REDEEM,
])

/** 需要 CAP 求解并重放一次的服务端错误码（40111 / 40116 / 40117） */
const CAP_RETRY_ERROR_CODES: ReadonlySet<number> = new Set([
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_BOT_VERIFY_FAILED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
])

const REFRESHABLE_AUTH_CODES: ReadonlySet<number> = new Set([
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
])

const SIGNATURE_ERROR_CODES: ReadonlySet<number> = new Set([
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE,
])

const TERMINAL_AUTH_CODES: ReadonlySet<number> = new Set([
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED,
])

function isUnsignedPath(path: string): boolean {
  return UNSIGNED_PATHS.has(splitPathAndQuery(path).path)
}

function isCapBypassPath(path: string): boolean {
  return CAP_BYPASS_PATHS.has(splitPathAndQuery(path).path)
}

/**
 * 401 CAP 错误后的单飞刷新：若别的并发请求已换到新 token 就直接重试；
 * 否则失效旧 token 并等待 solver.solve()（solver 内部单飞，多次并发只求解一次）。
 */
async function ensureFreshCapToken(
  solver: CapTokenSolver,
  usedToken: string | null,
): Promise<void> {
  const current = solver.getToken()
  if (current !== null && current !== '' && current !== usedToken) {
    return
  }
  solver.invalidate(usedToken)
  await solver.solve()
}

function detectLanguage(): string {
  const language = globalThis.navigator?.language ?? ''
  return language.toLowerCase().startsWith('en') ? Locale.en_US : Locale.zh_CN
}

interface SendFlags {
  /** 不发 Authorization（刷新 / 登出 / 匿名端点） */
  skipAuth?: boolean
  /** 不构造 native 签名头（刷新 / 登出 / signKey 签发 / 设备登记） */
  skipSign?: boolean
}

export interface MobileHttpClient extends BaseAPIHttpClient {
  readonly sessionStore: SessionStore
  /** 刷新一次（并发单飞）。失败时按 clearOnFailure 决定是否清本地会话。 */
  refresh: (options?: { clearOnFailure?: boolean }) => Promise<void>
  /** 撤服务端 RT（body 回传）并清本地会话；网络失败也保证本地清态。 */
  signout: () => Promise<void>
}

export function createFetchHttpClient(options: FetchHttpClientOptions = {}): MobileHttpClient {
  const baseURL = options.baseURL ?? ''
  const store = options.sessionStore ?? createSessionStore(createBrowserStorage())
  const fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const now = options.now ?? (() => Date.now())
  const language = options.language ?? detectLanguage
  const capSolver = options.capSolver ?? null
  const onSessionCleared = options.onSessionCleared

  let pendingSignKey: Promise<SignCredentials> | null = null
  let pendingRefresh: Promise<void> | null = null

  async function notifyCleared(reason: 'duplicate' | 'client-mismatch' | 'expired'): Promise<void> {
    store.clearAuthSession()
    // F3-R：清会话必须同时清本地 MFA step-up 标记，避免旧标记残留
    mfaStepUpTracker.clear()
    // 安全存储是异步写：先确认删除落盘，再通知 UI 回登录，避免旧会话被迟到写复活。
    await store.flush()
    onSessionCleared?.(reason)
  }

  function buildBaseHeaders(skipAuth: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      [WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]: MOBILE_APP_CLIENT_TYPE,
      [RequestHeaders.FINGERPRINT]: store.getFingerprint(),
      'Accept-Language': language(),
    }

    const deviceId = store.getDeviceId()
    if (deviceId) {
      headers[WalnutAdminConstAuthHeaderKeys.DEVICE_ID] = deviceId
    }

    const session = store.getSession()
    if (!skipAuth && session !== null) {
      headers[RequestHeaders.AUTHORIZATION] = `Bearer ${session.accessToken}`
    }

    return headers
  }

  async function send<T>(
    method: string,
    path: string,
    data: unknown,
    flags: SendFlags = {},
  ): Promise<T> {
    // 单载体 + 会话 realm：绝对 URL / 跨 realm 端点直接拒绝，绝不带出去。
    assertRealmAllowsRequest(getSessionRealm(store.getSession()), path)

    const capBypass = isCapBypassPath(path)
    let retriedCap = false

    for (;;) {
      const headers = buildBaseHeaders(flags.skipAuth === true)
      const capTokenUsed = capBypass ? null : (capSolver?.getToken() ?? null)
      if (capTokenUsed !== null && capTokenUsed !== '') {
        headers[WalnutAdminConstAuthHeaderKeys.CAP_TOKEN] = capTokenUsed
      }

      const session = store.getSession()

      // RT jti 只发给第二因子验证三端点（AuthRefreshEntryGuard 入口闸；body 里没有 RT）；
      // refresh / signout 只走 body.refreshToken，避免同一凭据在 header + body 重复出现。
      if (session !== null && session.refreshToken !== '' && isRefreshTokenHeaderPath(path)) {
        headers[WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN] = session.refreshToken
      }

      if (data !== undefined) {
        headers['Content-Type'] = 'application/json'
      }

      const shouldSign =
        flags.skipSign !== true &&
        session !== null &&
        session.accessToken !== '' &&
        !isUnsignedPath(path)

      if (shouldSign) {
        const credentials = await ensureSignKey()
        const { path: signPath, query } = splitPathAndQuery(path)
        const signHeaders = await buildNativeSignHeaders({
          method,
          path: signPath,
          ...(query === undefined ? {} : { query }),
          body: data,
          signKey: credentials.signKey,
          signKeyId: credentials.signKeyId,
          ua: MOBILE_APP_SIGN_UA,
          timestamp: now(),
          ...(options.nonce === undefined ? {} : { nonce: options.nonce() }),
        })
        Object.assign(headers, signHeaders)
      }

      const response = await fetchImpl(joinApiUrl(baseURL, path), {
        method,
        headers,
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
        // 原生端没有 cookie jar：不读、不写、不发送任何 cookie。
        credentials: 'omit',
        cache: 'no-store',
      })

      const json: unknown = await response.json().catch(() => undefined)
      const result = parseResponseEnvelope<T>(response.status, json)

      if (!result.ok) {
        const error = new FetchHttpError(result.code, result.message)

        // CAP 凭据缺失 / 过期 / 形态异常：求解一次并重放；无 solver 或已重试仍失败则抛出。
        if (
          !retriedCap &&
          !capBypass &&
          capSolver !== null &&
          CAP_RETRY_ERROR_CODES.has(result.code)
        ) {
          retriedCap = true
          try {
            await ensureFreshCapToken(capSolver, capTokenUsed)
          } catch {
            // 求解失败（WASM/CSP/网络）：保留原始 CAP 错误码与会话，由上层展示 / 重试
            throw error
          }
          continue
        }

        throw error
      }

      return result.data
    }
  }

  async function request<T>(method: string, path: string, data?: unknown): Promise<T> {
    const accessTokenAtStart = store.getSession()?.accessToken ?? ''
    const isCurrentSession = (): boolean =>
      (store.getSession()?.accessToken ?? '') === accessTokenAtStart

    let retriedAuth = false
    let retriedSign = false

    for (;;) {
      try {
        return await send<T>(method, path, data)
      } catch (error) {
        if (!(error instanceof FetchHttpError)) {
          throw error
        }

        // 迟到响应不能清掉 / 覆盖用户刚建立的新会话。
        if (!isCurrentSession()) {
          throw error
        }

        const { code } = error

        if (REFRESHABLE_AUTH_CODES.has(code) && !retriedAuth && !isUnsignedPath(path)) {
          retriedAuth = true
          await refreshInternal({ clearOnFailure: true })
          continue
        }

        if (SIGNATURE_ERROR_CODES.has(code) && !retriedSign && !isUnsignedPath(path)) {
          retriedSign = true
          if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE) {
            store.clearSignCredentials()
            await store.flush()
          }
          continue
        }

        // 同设备已有现役会话：先尽量撤掉服务端 RT（否则同设备重登会一直 40109），
        // 再清本地回登录。signout 自身 40109 时只清本地，不递归。
        if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH) {
          await revokeServerSessionQuietly()
          await notifyCleared('duplicate')
          throw error
        }

        if (TERMINAL_AUTH_CODES.has(code)) {
          if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH) {
            await revokeServerSessionQuietly()
            await notifyCleared('client-mismatch')
          } else {
            await notifyCleared('expired')
          }
          throw error
        }

        // 40122（client not allowed）是载体 / 能力拒绝，不是会话终态：
        // 例如服务端尚未开放 mobile-app 的 admin realm 时，扫码 / MFA 端会回它。
        // 保留本地会话，由 UI 展示「服务端未开放」；不清 signKey / RT。
        throw error
      }
    }
  }

  function toSignCredentials(response: SignKeyResponse): SignCredentials {
    if (
      typeof response?.signKey !== 'string' ||
      response.signKey === '' ||
      typeof response.signKeyId !== 'string' ||
      response.signKeyId === '' ||
      typeof response.expiresAt !== 'number' ||
      !Number.isFinite(response.expiresAt)
    ) {
      throw new Error('[mobile-app] sign key endpoint returned a malformed payload')
    }

    return {
      signKey: response.signKey,
      signKeyId: response.signKeyId,
      expiresAt: response.expiresAt,
    }
  }

  function ensureSignKey(force = false): Promise<SignCredentials> {
    const existing = store.getSignCredentials()
    if (!force && existing !== null && isSignCredentialsUsable(existing, now())) {
      return Promise.resolve(existing)
    }

    if (force) {
      store.clearSignCredentials()
    }

    pendingSignKey ??= (async () => {
      try {
        // SignFree + JWT + Device：还没有 signKey 时也要能签发（不能再走签名）。
        const response = await send<SignKeyResponse>(
          'POST',
          SecurityRoutes.SIGN_MINIAPP_KEY,
          undefined,
          { skipSign: true },
        )
        const credentials = toSignCredentials(response)
        store.setSignCredentials(credentials)
        // signKey 也是机密：安全存储写完再继续请求；写失败会降级为内存态。
        await store.flush()
        return credentials
      } catch (error) {
        if (
          error instanceof FetchHttpError &&
          error.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED
        ) {
          // 服务端拒绝该载体的 sign 通道（例如部署版本未开）：会话有效，不能清态。
          throw new SignChannelUnavailableError(
            error.code,
            'server has no native sign channel for this client',
          )
        }
        throw error
      }
    })().finally(() => {
      pendingSignKey = null
    })

    return pendingSignKey
  }

  async function revokeServerSessionQuietly(): Promise<void> {
    const refreshToken = store.getSession()?.refreshToken ?? ''
    if (!refreshToken) {
      return
    }

    try {
      // RT 只放 body：不进 URL、不进日志。
      await send<boolean>(
        'POST',
        AuthRoutes.SIGNOUT,
        { refreshToken },
        {
          skipAuth: true,
          skipSign: true,
        },
      )
    } catch {
      // 撤会话失败不阻断本地清态（见 40109 / 40121 的收口）。
    }
  }

  async function refreshInternal(input: { clearOnFailure: boolean }): Promise<void> {
    if (pendingRefresh !== null) {
      return pendingRefresh
    }

    const sessionAtStart = store.getSession()
    if (sessionAtStart === null || sessionAtStart.refreshToken === '') {
      await notifyCleared('expired')
      throw new MobileSessionError(
        'MISSING_REFRESH_TOKEN',
        'no refresh token available for this session',
      )
    }

    pendingRefresh = (async () => {
      try {
        const response = await send<AuthTokenResponseLike>(
          'POST',
          AuthRoutes.REFRESH,
          { refreshToken: sessionAtStart.refreshToken },
          { skipAuth: true, skipSign: true },
        )

        if ((store.getSession()?.accessToken ?? '') !== sessionAtStart.accessToken) {
          // 刷新期间用户重新登录：不要把旧响应写回去。
          return
        }

        try {
          applyAuthResponse(
            store,
            response,
            { clientType: MOBILE_APP_CLIENT_TYPE },
            {
              // 非浏览器端每次轮换都必须回新 jti；缺失说明端通道不对，不能继续用旧 RT。
              requireRefreshToken: true,
              mode: 'refresh',
            },
          )
          // 新 RT 必须先落盘：服务端已轮换旧 RT，丢掉新值等于丢会话。
          await store.flush()
          if (store.getSession() === null) {
            throw new MobileSessionError(
              'INVALID_TOKEN_PAYLOAD',
              'refresh response could not be persisted to secure storage',
            )
          }
        } catch (error) {
          if (error instanceof MobileSessionError) {
            await notifyCleared(error.code === 'CLIENT_MISMATCH' ? 'client-mismatch' : 'expired')
          }
          throw error
        }
      } catch (error) {
        if ((store.getSession()?.accessToken ?? '') === sessionAtStart.accessToken) {
          if (error instanceof FetchHttpError) {
            if (error.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED) {
              // 40122：服务端拒绝该载体的能力 / 通道，会话本身仍有效，不能清态。
            } else if (CAP_RETRY_ERROR_CODES.has(error.code)) {
              // CAP 求解后仍被拒：属于守卫侧人机凭据问题，不是会话终态，不能清态。
            } else if (
              TERMINAL_AUTH_CODES.has(error.code) ||
              error.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH
            ) {
              await notifyCleared('expired')
            } else if (input.clearOnFailure) {
              await notifyCleared('expired')
            }
          } else if (input.clearOnFailure) {
            await notifyCleared('expired')
          }
        }
        throw error
      } finally {
        pendingRefresh = null
      }
    })()

    return pendingRefresh
  }

  return {
    sessionStore: store,
    get: <T = unknown>(config: { url: string }) => request<T>('GET', config.url),
    post: <T = unknown>(config: { url: string; data?: unknown }) =>
      request<T>('POST', config.url, config.data),
    put: <T = unknown>(config: { url: string; data?: unknown }) =>
      request<T>('PUT', config.url, config.data),
    delete: <T = unknown>(config: { url: string }) => request<T>('DELETE', config.url),
    async refresh(input = {}) {
      await refreshInternal({ clearOnFailure: input.clearOnFailure ?? true })
    },
    async signout() {
      await revokeServerSessionQuietly()
      store.clearAuthSession()
      mfaStepUpTracker.clear()
      // 等删除密文落盘再返回，避免「登出后立即杀进程」把旧会话留下。
      await store.flush()
    },
  }
}
