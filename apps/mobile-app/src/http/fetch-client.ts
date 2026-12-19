import type { BaseAPIHttpClient } from '@walnut/client/api/base'
import type {
  BusinessFetchRequestConfig,
  FetchRequestConfigWithoutMethod,
} from '@walnut/request/fetch'
import type {
  AuthFlowEvent,
  CapPort,
  EffectPorts,
  NotifyInput,
  RequestEnvPort,
  SignerPort,
  StepUpPort,
} from '@walnut/request/types'
import type { CapTokenSolver } from './cap'
import type { SessionStore, SignCredentials } from '@/session/session'
import { Locale, RequestHeaders, WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { createBusinessFetchClient } from '@walnut/request/fetch'
import { splitPathAndQuery } from '@walnut/utils/sign-raw'
import { createSessionStore, getSessionRealm } from '@/session/session'
import { createBrowserStorage } from '@/session/storage'
import {
  isMobileCapBypassPath,
  isMobileRefreshTokenHeaderPath,
  isMobileUnsignedPath,
  MOBILE_CODE_OVERRIDES,
  MOBILE_ENDPOINT_RULES,
} from './business/policy'
import { createMobileSessionBridge } from './business/session'
import { assertRealmAllowsRequest, MOBILE_APP_CLIENT_TYPE, MOBILE_APP_SIGN_UA } from './clientType'
import { toMobileRequestError } from './errors'
import { buildNativeSignHeaders } from './sign'

/**
 * 移动壳的真实 HTTP 客户端（fetch，无 cookie jar）。
 * 业务请求层用 `@walnut/request` 的 fetch 适配器：本文件只留 fetch 传输、mobile typed ports
 * 与组合根；响应码策略 / 重试预算 / 单飞 endSession / 陈旧守卫 / 端点策略 / 错误归一在共享 core。
 * wire 不变：固定 x-client-type / device / fingerprint / Accept-Language，RT 只走 body（仅 MFA verify
 * 三端点走 x-refresh-token），native 签名 X-Sign v1 + X-Nonce + X-Timestamp，端点准入按会话 realm；
 * 40112/40113 重签与 40109/40121/40102/40123/40124 清态由 core 判定，`onSessionCleared` 与旧一致。
 * LINK: self-built-qr-device-login-plan.md §5.2/§5.3 ｜ auth-realm-from-account-plan.md §2
 */

export { FetchHttpError, SignChannelUnavailableError } from './errors'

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
  /**
   * 业务层 notify 决策的可选出口（mobile 旧端没有 toast；默认不展示）。
   * 中间重试 / stale / cancel / 端口已处理的错误不会触发；只在最终失败且策略允许时一次。
   */
  onNotify?: (input: NotifyInput) => void
  /**
   * 40118 账号锁定的 UI 出口（默认不接；app 组合根接入锁定页，测试可注入 spy）。
   * 错误本身仍以 `account-locked` 抛出，不清态、不重试。
   */
  onAccountLocked?: (input: AuthFlowEvent) => void | Promise<void>
  /**
   * 40119 敏感操作 step-up 端口（默认不接；app 组合根接可操作指引页）。不接时 40119 直接落回错误。
   */
  stepUp?: StepUpPort
}

export interface MobileHttpClient extends BaseAPIHttpClient {
  readonly sessionStore: SessionStore
  /** 刷新一次（并发单飞）。失败时按 clearOnFailure 决定是否清本地会话。 */
  refresh: (options?: { clearOnFailure?: boolean }) => Promise<void>
  /** 撤服务端 RT（body 回传）并清本地会话；网络失败也保证本地清态。 */
  signout: () => Promise<void>
}

function detectLanguage(): string {
  const language = globalThis.navigator?.language ?? ''
  return language.toLowerCase().startsWith('en') ? Locale.en_US : Locale.zh_CN
}

/** 已解析的路由 path（去掉 `?query`）：端点策略 / 签名 / CAP 判断共用。 */
function routePath(url: string): string {
  return splitPathAndQuery(url).path
}

export function createFetchHttpClient(options: FetchHttpClientOptions = {}): MobileHttpClient {
  const baseURL = options.baseURL ?? ''
  const store = options.sessionStore ?? createSessionStore(createBrowserStorage())
  const fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const now = options.now ?? (() => Date.now())
  const language = options.language ?? detectLanguage
  const capSolver = options.capSolver ?? null

  let client: ReturnType<typeof createBusinessFetchClient> | undefined
  let bridge: ReturnType<typeof createMobileSessionBridge> | undefined

  /**
   * 端侧唯一请求入口：先做 realm 准入与「签名材料预热」，再交给业务层 fetch 适配器。
   *
   * 预热（ensureSignKey）必须在业务请求 prepare 读取 AT 之前完成：signKey 端点自身若
   * 40101 会触发单飞 refresh，否则外层 prepare 会用旧 AT 发出并被陈旧守卫判 stale。
   */
  async function call<T = unknown>(config: BusinessFetchRequestConfig): Promise<T> {
    try {
      // 单载体 + 会话 realm：绝对 URL / 跨 realm 端点直接拒绝，绝不带出去（也不发 signKey 请求）。
      assertRealmAllowsRequest(getSessionRealm(store.getSession()), config.url)

      const path = routePath(config.url)
      const session = store.getSession()
      if (
        bridge !== undefined &&
        session !== null &&
        session.accessToken !== '' &&
        !isMobileUnsignedPath(path)
      ) {
        await bridge.ensureSignKey()
      }

      if (client === undefined) throw new Error('[mobile-app] http client is not ready')
      return await client.request<T>(config)
    } catch (error) {
      throw toMobileRequestError(error)
    }
  }

  const env: RequestEnvPort = {
    profile: 'mobile-app',
    clientType: MOBILE_APP_CLIENT_TYPE,
    authTransport: 'bearer',
    language: () => language(),
    requestHeaders: (draft) => {
      const headers: Record<string, string> = {
        [WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]: MOBILE_APP_CLIENT_TYPE,
        [RequestHeaders.FINGERPRINT]: store.getFingerprint(),
        'Accept-Language': language(),
      }

      const deviceId = store.getDeviceId()
      if (deviceId) {
        headers[WalnutAdminConstAuthHeaderKeys.DEVICE_ID] = deviceId
      }

      // CAP token：除 challenge / redeem 自身外的所有请求都带（旧 wire 行为）。
      if (!isMobileCapBypassPath(draft.path)) {
        const capToken = capSolver?.getToken() ?? null
        if (capToken !== null && capToken !== '') {
          headers[WalnutAdminConstAuthHeaderKeys.CAP_TOKEN] = capToken
        }
      }

      // RT jti 只发给第二因子验证三端点（AuthRefreshEntryGuard 入口闸；body 里没有 RT）。
      const session = store.getSession()
      if (
        session !== null &&
        session.refreshToken !== '' &&
        isMobileRefreshTokenHeaderPath(draft.path)
      ) {
        headers[WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN] = session.refreshToken
      }

      if (draft.data !== undefined) {
        headers['Content-Type'] = 'application/json'
      }
      return headers
    },
    assertRequestAllowed: ({ path }) => {
      assertRealmAllowsRequest(getSessionRealm(store.getSession()), path)
    },
  }

  const signer: SignerPort = {
    async sign(input) {
      const session = store.getSession()
      if (session === null || session.accessToken === '') return {}
      if (isMobileUnsignedPath(input.path)) return {}

      const credentials = input.material as SignCredentials | null | undefined
      if (credentials === null || credentials === undefined) {
        throw new Error('[mobile-app] sign credentials are unavailable')
      }

      const signHeaders = await buildNativeSignHeaders({
        method: input.method,
        path: input.path,
        ...(input.query === undefined ? {} : { query: input.query }),
        body: input.body,
        signKey: credentials.signKey,
        signKeyId: credentials.signKeyId,
        ua: MOBILE_APP_SIGN_UA,
        timestamp: now(),
        ...(options.nonce === undefined ? {} : { nonce: options.nonce() }),
      })
      return signHeaders
    },
  }

  const cap: CapPort = {
    getToken: () => capSolver?.getToken() ?? null,
    async solve({ usedToken }) {
      if (capSolver === null) return false
      // 若并发请求已换到新 token，直接重放；否则作废旧 token 并单飞求解。
      const current = capSolver.getToken()
      if (current !== null && current !== '' && current !== usedToken) {
        return true
      }
      capSolver.invalidate(usedToken)
      await capSolver.solve()
      return true
    },
  }

  const effects: EffectPorts = {
    notify: (input) => {
      options.onNotify?.(input)
    },
    onAccountLocked: (input) => options.onAccountLocked?.(input),
    // 会话被清后的 UI 回调（`onSessionCleared`）现在由 `@walnut/auth-sdk` 的 `session:cleared`
    // 事件驱动（bridge 的 `onCleared`）：endSession / 刷新失败收口 / 直接 refresh 共用同一出口，
    // 这里不再重复接 `onSessionExpired`（否则同一次清理会回调两次）。
  }

  bridge = createMobileSessionBridge({
    store,
    now,
    request: call,
    ...(options.onSessionCleared === undefined ? {} : { onCleared: options.onSessionCleared }),
  })

  client = createBusinessFetchClient({
    profile: 'mobile-app',
    session: bridge.port,
    env,
    signer,
    ...(capSolver === null ? {} : { cap }),
    ...(options.stepUp === undefined ? {} : { stepUp: options.stepUp }),
    effects,
    revokeServerSession: () => bridge!.revokeQuietly(),
    codeOverrides: MOBILE_CODE_OVERRIDES,
    endpoints: MOBILE_ENDPOINT_RULES,
    // mobile legacy：40112/40113 重放耗尽只抛错（不主动清态）。
    signRetryExhausted: 'business',
    baseURL,
    fetch: fetchImpl,
    // 原生端没有 cookie jar：不读、不写、不发送任何 cookie；响应不落 HTTP 缓存。
    credentials: 'omit',
    cache: 'no-store',
  })

  return {
    sessionStore: store,
    get: <T = unknown>(config: FetchRequestConfigWithoutMethod) =>
      call<T>({ ...config, method: 'GET' }),
    post: <T = unknown>(config: FetchRequestConfigWithoutMethod) =>
      call<T>({ ...config, method: 'POST' }),
    put: <T = unknown>(config: FetchRequestConfigWithoutMethod) =>
      call<T>({ ...config, method: 'PUT' }),
    delete: <T = unknown>(config: FetchRequestConfigWithoutMethod) =>
      call<T>({ ...config, method: 'DELETE' }),
    refresh: (input = {}) => bridge!.refresh(input),
    signout: () => bridge!.signout(),
  }
}
