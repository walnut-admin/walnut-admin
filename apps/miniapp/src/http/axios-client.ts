import type { AuthTokenPayload } from '@walnut/api-types'
import type { AxiosConfig, AxiosTransformers } from '@walnut/http/types'
import type { HttpClient } from './http-client'
import { AuthRoutes, RequestHeaders, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { Axios } from '@walnut/http/instance'
import { clearAuthSession, getAccessToken, updateAccessToken } from '@/api/auth-token'
import { getCurrentRoute, isLoginRoute, reLaunchToLogin } from '@/pages/login/guard'
import { MiniAppHttpError, unwrapEnvelope } from './http-client'

/**
 * axios 传输层（小程序），**实例与拦截器挂载由 `@walnut/http` 提供**（2026-12-10 上收
 * platform-any 后 `platform-mini` 可合法依赖，ADR 0041）。
 *
 * 本文件只剩四件事：
 *   · 用构建期 env 的 `VITE_MINIAPP_API_BASE_URL` 作 baseURL；
 *   · `validateStatus: () => true` —— 非 2xx 也走 `responseInterceptors`，由 `unwrapEnvelope`
 *     统一判错误码（否则 axios 会把 4xx/5xx 变成 AxiosError、绕过 `MiniAppHttpError`）；
 *   · 把信封解包挂成 `responseInterceptors`，并导出与 `HttpClient` 同形的单例；
 *   · 登录态接缝：请求带 `Authorization: Bearer <AT>`；40101 用 `/auth/refresh` 单飞刷新
 *     后重放一次；40102 / 40100 清本地会话并 reLaunch 登录页。
 *
 * axios 的 fetch / XMLHttpRequest / AbortController 由 `weapp.appPrelude`（`mode: 'usage'`、
 * `webRuntime: true`）在构建期按使用点注入，不写全局。若真机上 Web Runtime 注入不可用，
 * 回退 `wx.request` 时只换本文件，`http-client.ts` 的信封语义与 API 模块不动（D6）。
 *
 * 刷新令牌是 **HttpOnly cookie**（server `Set-Cookie: RT_JTI`），不是响应体字段。
 * 微信小程序没有浏览器 cookie jar，本端尚未做 cookie 捕获 / 回放 —— `/auth/refresh` 与
 * `/auth/signout` 会因缺 cookie 失败（后者本地仍会清态）。这是登录整体阻塞的一部分，
 * 见 `src/api/auth.ts` 文件头。
 */

const apiBaseURL = import.meta.env.VITE_MINIAPP_API_BASE_URL

/** 刷新请求自身打标，避免 40101 → refresh → 40101 的递归。 */
interface RetryableConfig {
  url?: string
  headers?: Record<string, unknown>
  /** 每个请求最多重放一次（与 admin 的 `_refreshTokenRetried` 同口径）。 */
  __authRetried?: boolean
}

/** 失败请求携带的 Bearer token（没有 / 非字符串时为空串）。 */
function getSentBearerToken(config: RetryableConfig | undefined): string {
  const authorization = config?.headers?.[RequestHeaders.AUTHORIZATION]
  return typeof authorization === 'string' ? authorization.replace(/^Bearer /, '') : ''
}

/**
 * 这个失败响应是否属于**当前**会话。
 *
 * 退出登录是「先清本地态、再 best-effort 调 signout」，用户可能很快重新登录；迟到的
 * 401 / 刷新失败若无条件清态，会把刚建立的新会话清掉（e2e 实测：上一轮的 signout
 * 响应晚到，清掉了下一轮种入的 token）。判据：失败请求携带的 AT 与当前 AT 一致
 * 才允许判定会话失效；请求未带 AT（本地已清态）时只有当前也无会话才「失败」
 * （此时清理是 no-op）。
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
 * 用 `/auth/refresh` 换新 AT。单飞：并发 401 共享同一次刷新。
 * 失败即认定会话失效：清本地 token + 跳登录；不再重试（重试必然再 40102）。
 * 刷新期间用户可能已经重新登录：只有 AT 没变时才清态 / 覆盖，避免把新会话冲掉。
 */
function refreshAccessToken(): Promise<AuthTokenPayload> {
  refreshPromise ??= (async () => {
    const accessTokenAtStart = getAccessToken()

    try {
      const res = await getAxiosInstance().post<AuthTokenPayload>({ url: AuthRoutes.REFRESH })
      if (getAccessToken() === accessTokenAtStart) updateAccessToken(res.accessToken)
      return res
    } catch (error) {
      if (getAccessToken() === accessTokenAtStart) {
        clearAuthSession()
        reLaunchToLogin()
      }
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

  return config
}

/**
 * 信封拦截器：响应拦截器是唯一解包点，`Axios.request<T>` 的返回值即业务 `data`
 * （与 admin 的 `responseInterceptors` 同一接缝形态）。
 *
 * 401 处理放在这里而不是 `responseInterceptorsCatch`：`MiniAppHttpError` 是拦截器自己抛的，
 * catch 位拿不到原始 config 做重放；在解包点当场判可以拿到 `response.config`。
 */
const responseInterceptors: NonNullable<AxiosTransformers['responseInterceptors']> = async (
  response,
) => {
  try {
    return await unwrapEnvelope<unknown>(response.status, response.data)
  } catch (error) {
    if (!(error instanceof MiniAppHttpError)) throw error

    const config = response.config as (typeof response.config & RetryableConfig) | undefined
    const isRefreshRequest = config?.url === AuthRoutes.REFRESH

    if (
      error.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED &&
      config !== undefined &&
      !isRefreshRequest &&
      !config.__authRetried &&
      // 迟到的 40101 不能拿旧 AT 去刷新 / 清掉新会话（见 isAuthFailureForCurrentSession）。
      isAuthFailureForCurrentSession(config)
    ) {
      config.__authRetried = true
      await refreshAccessToken()
      return await getAxiosInstance().request(config)
    }

    if (
      error.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED ||
      error.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED
    ) {
      if (isAuthFailureForCurrentSession(config)) {
        clearAuthSession()
        if (!isLoginRoute(getCurrentRoute())) reLaunchToLogin()
      }
    }

    throw error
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
