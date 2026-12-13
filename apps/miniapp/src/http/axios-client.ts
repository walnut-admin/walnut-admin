import type { AuthTokenPayload } from '@walnut/api-types'
import type { AxiosConfig, AxiosTransformers } from '@walnut/http/types'
import type { HttpClient } from './http-client'
import type { MiniAppSignKeyResponse } from '@/api/wechat-sign'
import {
  AuthRoutes,
  ClientType,
  Locale,
  RequestHeaders,
  SecurityRoutes,
  SystemEndpointRoutes,
  WalnutAdminConstAppResponseCode,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import { Axios } from '@walnut/http/instance'
import {
  clearAuthSession,
  clearSignCredentials,
  getAccessToken,
  getDeviceId,
  getRefreshToken,
  setRefreshToken,
  updateAccessToken,
} from '@/api/auth-token'
import { buildMiniAppSignHeaders, ensureSignKey } from '@/api/wechat-sign'
import { LOCALE_STORAGE_KEY } from '@/i18n/locale-key'
import { getCurrentRoute, isLoginRoute, reLaunchToLogin } from '@/pages/login/guard'
import { MiniAppHttpError, unwrapEnvelope } from './http-client'

/**
 * axios 传输层（小程序），**实例与拦截器挂载由 `@walnut/http` 提供**（上收
 * platform-any 后 `platform-mini` 可合法依赖，ADR 0041）。
 *
 * 本文件只剩四件事：
 *   · 用构建期 env 的 `VITE_MINIAPP_API_BASE_URL` 作 baseURL；
 *   · `validateStatus: () => true` —— 非 2xx 也走 `responseInterceptors`，由 `unwrapEnvelope`
 *     统一判错误码（否则 axios 会把 4xx/5xx 变成 AxiosError、绕过 `MiniAppHttpError`）；
 *   · 把信封解包挂成 `responseInterceptors`，并导出与 `HttpClient` 同形的单例；
 */

const apiBaseURL = import.meta.env.VITE_MINIAPP_API_BASE_URL

/** 刷新请求自身打标，避免 40101 → refresh → 40101 的递归。 */
interface RetryableConfig {
  url?: string
  method?: string
  data?: unknown
  headers?: Record<string, unknown>
  /** 每个请求最多重放一次（与 admin 的 `_refreshTokenRetried` 同口径）。 */
  __authRetried?: boolean
  /** 40112 / 40113 的签名重放只允许一次（防「签名失败 → 重放 → 再失败」死循环）。 */
  __signRetried?: boolean
}

/** 失败请求携带的 Bearer token（没有 / 非字符串时为空串）。 */
function getSentBearerToken(config: RetryableConfig | undefined): string {
  const authorization = config?.headers?.[RequestHeaders.AUTHORIZATION]
  return typeof authorization === 'string' ? authorization.replace(/^Bearer /, '') : ''
}

/** 可自愈的认证错误：40101 AT 过期 / 40120 授权版本落后 —— 刷新一次再重放。 */
const REFRESHABLE_AUTH_ERROR_CODES: ReadonlySet<number> = new Set([
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
])

/**
 * 终态认证错误：不能靠 refresh 自愈，必须清态回登录。
 * 40121/40122 是端不匹配（换端重登），40123/40124 是会话绝对过期 / RT 重用
 * （服务端已撤销会话）。
 */
const TERMINAL_AUTH_ERROR_CODES: ReadonlySet<number> = new Set([
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED,
])

/** 40121/40122 的 RT 仍现役：只清本地会让同设备重登撞 40109，尽量先撤服务端。 */
function shouldRevokeServerSessionOnTerminalAuthError(code: number): boolean {
  return (
    code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH ||
    code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED
  )
}

/**
 * 不参与 miniapp 签名的端点：
 *   · 登录 / 绑定票据端点（服务端 SignFree，登录前没有 signKey），OTP send/verify 也在内；
 *   · 公开只读的能力探测（登录页 onLoad 拉取，无 AT / signKey）；
 *   · 刷新 / 登出（凭据是 AT + RT，不携带业务体）；
 *   · 设备登记（匿名端点）；
 *   · signKey 重发端点本身（否则「签它需要 signKey」死结）。
 * 其余业务端点只要已登录就必须带签名；未登录（无 AT）时也不签（没有密钥可签）。
 */
const SIGN_FREE_URLS: ReadonlySet<string> = new Set([
  AuthRoutes.WECHAT_LOGIN,
  AuthRoutes.WECHAT_PHONE,
  AuthRoutes.OTP_SEND,
  AuthRoutes.OTP_VERIFY,
  AuthRoutes.APP_CAPABILITIES,
  AuthRoutes.REFRESH,
  AuthRoutes.SIGNOUT,
  SecurityRoutes.SIGN_MINIAPP_KEY,
  SystemEndpointRoutes.DEVICE_INITIAL,
])

/**
 * 40122「当前端不允许」的**能力探测端点**：MFA / QR 确认是 admin 能力，服务端尚未
 * 放开 miniapp 时必然返回 40122。这些端点不能按「换端重登」终态处理 —— 否则页面
 * 还没渲染失败文案就被踢回登录页，且会误撤仍然有效的 app realm 会话。
 */
const CLIENT_NOT_ALLOWED_PASSTHROUGH_URLS: ReadonlySet<string> = new Set([
  AuthRoutes.MFA_STATUS,
  AuthRoutes.MFA_VERIFY,
  SystemEndpointRoutes.USER_MFA_TOTP_VERIFY,
  AuthRoutes.QR_SCAN,
  AuthRoutes.QR_CONFIRM,
])

/** 当前语言偏好（storage 唯一真源；单测 / 非小程序环境回落 zh_CN）。 */
function getStoredLocale(): unknown {
  try {
    return wx.getStorageSync(LOCALE_STORAGE_KEY)
  } catch {
    return ''
  }
}

/** `POST /security/sign/miniapp/key`（JWT + Device + SignFree）。 */
function requestMiniAppSignKey(): Promise<MiniAppSignKeyResponse> {
  return getAxiosInstance().post<MiniAppSignKeyResponse>({
    url: SecurityRoutes.SIGN_MINIAPP_KEY,
  })
}

/** 签名类错误：40112 签名无效 / 40113 时间戳过期；都可「重建签名头 + 重放一次」。 */
const SIGNATURE_ERROR_CODES: ReadonlySet<number> = new Set([
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE,
])

/** 会话终态的公共收口：清 AT/RT（+ keep-alive）并回登录页。 */
function endAuthSession(): void {
  clearAuthSession()
  if (!isLoginRoute(getCurrentRoute())) reLaunchToLogin()
}

/**
 * 这个失败响应是否属于**当前**会话。
 *
 * 退出登录是「先清本地态、再 best-effort 调 signout」，用户可能很快重新登录；迟到的
 * 401 / 刷新失败若无条件清态，会把刚建立的新会话清掉（e2e 实测：上一轮的 signout
 */
function isAuthFailureForCurrentSession(config: RetryableConfig | undefined): boolean {
  const currentAccessToken = getAccessToken()
  if (!currentAccessToken) return true

  return getSentBearerToken(config) === currentAccessToken
}

let refreshPromise: Promise<AuthTokenPayload> | null = null

/**
 * 拦截器里对实例的引用：`miniappAxiosConfig` 先于 `axiosInstance` 构造，函数在模块求值期
 * 只被「引用」不被调用；用 getter 拿到实例，避免 `ts/no-use-before-define` 与 TDZ。
 */
let axiosInstanceRef: Axios | null = null

function getAxiosInstance(): Axios {
  if (!axiosInstanceRef) {
    throw new Error('[miniapp] axios instance accessed before initialization')
  }

  return axiosInstanceRef
}

/**
 * `/auth/refresh` 换新 AT（并发 401 单飞）。失败即认定会话失效：清 AT + RT 回登录。
 * 只有 AT 未变才覆盖 / 清态，避免把刷新期间新登录的会话冲掉。
 * 非浏览器端响应带轮换后的 refreshToken —— 必须替换存储，否则旧 jti 下次会撞 40124。
 */
function refreshAccessToken(): Promise<AuthTokenPayload> {
  refreshPromise ??= (async () => {
    const accessTokenAtStart = getAccessToken()

    try {
      const res = await getAxiosInstance().post<AuthTokenPayload>({ url: AuthRoutes.REFRESH })
      if (getAccessToken() === accessTokenAtStart) {
        updateAccessToken(res.accessToken)
        if (res.refreshToken) setRefreshToken(res.refreshToken)
      }
      return res
    } catch (error) {
      if (getAccessToken() === accessTokenAtStart) endAuthSession()
      throw error
    } finally {
      refreshPromise = null
    }
  })()

  return refreshPromise
}

const requestInterceptors: NonNullable<AxiosTransformers['requestInterceptors']> = async (
  config,
) => {
  const accessToken = getAccessToken()
  if (accessToken) {
    config.headers[RequestHeaders.AUTHORIZATION] = `Bearer ${accessToken}`
  }

  // 端声明是每笔业务请求的常量（服务端据此推导 realm / 端策略 / 审计）。
  config.headers[WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE] = ClientType.MINIAPP

  // 服务端 LanguageMiddleware 读 `accept-language` 决定欢迎消息 / OTP 邮件的语言。
  // 不读 i18n 模块（会形成 axios-client → i18n → api/locale → axios-client 循环），
  // 只从同一 storage 键取用户偏好；非法值回落 zh_CN。
  config.headers['Accept-Language'] =
    getStoredLocale() === Locale.en_US ? Locale.en_US : Locale.zh_CN

  // 设备登记后所有请求带 server 签发的 deviceId；未登记（首次 initial 前）不发空头。
  const deviceId = getDeviceId()
  if (deviceId) {
    config.headers[WalnutAdminConstAuthHeaderKeys.DEVICE_ID] = deviceId
  }

  // RT 只发给「用它换新 AT / 撤会话」的端点，避免刷新凭据出现在无关请求的日志里。
  if (config.url === AuthRoutes.REFRESH || config.url === AuthRoutes.SIGNOUT) {
    const refreshToken = getRefreshToken()
    if (refreshToken) {
      config.headers[WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN] = refreshToken
    }
  }

  // miniapp 签名通道：登录后的业务请求必须带 per-session signKey 的 HMAC 头。
  // signKey 缺失 / 临近过期时先单飞签发；签发失败 = 会话不可用（清态回登录）。
  const signableConfig = config as typeof config & RetryableConfig
  if (accessToken && typeof config.url === 'string' && !SIGN_FREE_URLS.has(config.url)) {
    try {
      const credentials = await ensureSignKey(requestMiniAppSignKey)
      Object.assign(
        config.headers,
        buildMiniAppSignHeaders({
          method: signableConfig.method,
          url: config.url,
          data: signableConfig.data,
          signKey: credentials.signKey,
          signKeyId: credentials.signKeyId,
        }),
      )
    } catch (error) {
      endAuthSession()
      throw error
    }
  }

  return config
}

/**
 * 信封拦截器：唯一解包点；`Axios.request<T>` 返回业务 data（与 admin 同接缝）。
 * 401 处理放在这里而不是 `responseInterceptorsCatch`（错误是本拦截器抛的）。
 * 分流：40101/40120 刷新一次重放；刷新自身失败 / 终态 40121-40124 / 40102、40100
 * 清 AT + RT 回登录；40121/40122 先 best-effort 撤服务端 RT（避免重登撞 40109）。
 */
const responseInterceptors: NonNullable<AxiosTransformers['responseInterceptors']> = async (
  response,
) => {
  try {
    return await unwrapEnvelope<unknown>(response.status, response.data)
  } catch (error) {
    if (!(error instanceof MiniAppHttpError)) throw error

    const config = response.config as (typeof response.config & RetryableConfig) | undefined
    const { code } = error
    const isRefreshRequest = config?.url === AuthRoutes.REFRESH
    const isSignoutRequest = config?.url === AuthRoutes.SIGNOUT
    // 签发 signKey 本身失败时不能走「重签 → 再签」：ensureSignKey 的 pending 单飞
    // 会等自己，形成死锁。该端点 SignFree，任何 40112 都按会话不可用处理。
    const isSignKeyRequest = config?.url === SecurityRoutes.SIGN_MINIAPP_KEY
    // 迟到的 40101 不能拿旧 AT 去刷新 / 清掉新会话（见 isAuthFailureForCurrentSession）。
    const isCurrentSession = isAuthFailureForCurrentSession(config)

    // 刷新请求自身失败：会话已不可恢复，AT/RT 一起清，绝不递归再刷新。
    if (
      isRefreshRequest &&
      (REFRESHABLE_AUTH_ERROR_CODES.has(code) ||
        code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED)
    ) {
      if (isCurrentSession) endAuthSession()
      throw error
    }

    /**
     * 40109（同设备已有现役会话）：和 admin 同一套自愈 —— 本地可能只剩「迟到/残留」的
     * RT（启动恢复失败 / signout 网络失败时没撤掉），不处理就会一直登录不上。
     * 先 best-effort 调 signout 撤当前设备 RT，再清 AT/RT 回登录；页面按
     * `DUPLICATE_SIGN_IN` 给可操作提示。signout 自身返回 40109 时只清本地，不再递归。
     */
    if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH) {
      if (isCurrentSession) {
        if (!isSignoutRequest) await revokeServerSessionQuietly()
        endAuthSession()
      }
      throw error
    }

    if (
      !isRefreshRequest &&
      REFRESHABLE_AUTH_ERROR_CODES.has(code) &&
      config !== undefined &&
      !config.__authRetried &&
      isCurrentSession
    ) {
      config.__authRetried = true
      await refreshAccessToken()
      return await getAxiosInstance().request(config)
    }

    // 签名错误：40112 先丢掉旧 signKey（可能是 Redis 丢 key / 会话重建）并重签一次，
    // 40113 只是时间戳越窗 —— 直接重放会让拦截器用新时间戳重建签名。重放仍失败 =
    // 会话/密钥不可恢复，清态回登录（不允许无签名继续）。
    if (
      !isRefreshRequest &&
      !isSignKeyRequest &&
      SIGNATURE_ERROR_CODES.has(code) &&
      config !== undefined &&
      !config.__signRetried &&
      isCurrentSession
    ) {
      config.__signRetried = true
      if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE) {
        clearSignCredentials()
      }
      return await getAxiosInstance().request(config)
    }

    if (SIGNATURE_ERROR_CODES.has(code)) {
      if (isCurrentSession) endAuthSession()
      throw error
    }

    // 能力探测端点（MFA / QR 确认）的 40122 是「端未开放」而不是会话终态：
    // 原样抛给页面显示明确文案，不清 AT/RT、不 reLaunch。
    if (
      code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED &&
      typeof config?.url === 'string' &&
      CLIENT_NOT_ALLOWED_PASSTHROUGH_URLS.has(config.url)
    ) {
      throw error
    }

    // 终态错误不能落到通用错误（否则只提示、永不登出）：清 token 并回登录。
    if (TERMINAL_AUTH_ERROR_CODES.has(code)) {
      if (isCurrentSession) {
        if (shouldRevokeServerSessionOnTerminalAuthError(code) && !isSignoutRequest) {
          await revokeServerSessionQuietly()
        }
        endAuthSession()
      }
      throw error
    }

    if (
      code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED ||
      code === WalnutAdminConstAppResponseCode.UNAUTHORIZED
    ) {
      if (isCurrentSession) endAuthSession()
    }

    throw error
  }
}

/**
 * 终态错误的 best-effort 撤会话：40121/40122 时服务端 RT 仍现役，不撤会让同设备
 * 重新登录撞 40109（重复认证）。失败不阻断本地清态。
 */
async function revokeServerSessionQuietly(): Promise<void> {
  if (!getRefreshToken()) return

  try {
    await getAxiosInstance().post({ url: AuthRoutes.SIGNOUT })
  } catch {
    // 见函数注释：撤会话失败不阻断「清本地 + 回登录」。
  }
}

export const miniappAxiosConfig: AxiosConfig = {
  originalConfig: {
    baseURL: apiBaseURL,
    validateStatus: () => true,
  },
  transformers: {
    requestInterceptors,
    responseInterceptors,
  },
}

export const axiosInstance = new Axios(miniappAxiosConfig)
axiosInstanceRef = axiosInstance

/** 页面 / API 模块消费的单例（与 `@walnut/client` 的 `BaseAPIHttpClient` 同形）。 */
export const httpClient: HttpClient = {
  get: <T = unknown>(config: { url: string }) => axiosInstance.get<T>({ url: config.url }),
  post: <T = unknown>(config: { url: string; data?: unknown }) =>
    axiosInstance.post<T>({ url: config.url, data: config.data }),
  put: <T = unknown>(config: { url: string; data?: unknown }) =>
    axiosInstance.put<T>({ url: config.url, data: config.data }),
  delete: <T = unknown>(config: { url: string }) => axiosInstance.delete<T>({ url: config.url }),
}
