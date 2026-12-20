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
  ResponseSignAcceptMode,
  ResponseSignPort,
  SignerPort,
  StepUpPort,
} from '@walnut/request/types'
import type { CapTokenSolver } from './cap'
import type { MobileSigningPort, MobileSignResetInput } from '@/crypto/mobile-crypto-session'
import type { MobileSignVersionPreference } from '@/crypto/session-key/session'
import type { SignRecoveryRequirement } from '@/crypto/sign-recovery'
import type { SessionStore } from '@/session/session'
import type { KeyValueStorage } from '@/session/storage'
import { Locale, RequestHeaders, WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { createBusinessFetchClient } from '@walnut/request/fetch'
import { createResponseSignVerifier } from '@walnut/request/response-sign'
import { createMobileCryptoSession } from '@/crypto/mobile-crypto-session'
import { createMobileSessionKeySession } from '@/crypto/session-key/session'
import { readSignRecoveryRequirement } from '@/crypto/sign-recovery'
import { createSessionStore, getSessionRealm } from '@/session/session'
import { createBrowserStorage } from '@/session/storage'
import { applyMobilePresentation } from './business/error-presentation-handler'
import { handleMobileForbidden, showMobileMfaRequired } from './business/flows'
import {
  isMobileCapBypassPath,
  isMobileRefreshTokenHeaderPath,
  MOBILE_CODE_OVERRIDES,
  MOBILE_ENDPOINT_RULES,
} from './business/policy'
import { createMobileSessionBridge } from './business/session'
import { rememberMobileSessionEndNoticeFromError } from './business/session-end-notice'
import { assertRealmAllowsRequest, MOBILE_APP_CLIENT_TYPE } from './clientType'
import { toMobileRequestError } from './errors'
import { createV3AwareResponseSignPort, MOBILE_RESPONSE_SIGN_V3_MODE } from './response-sign-v3'

/**
 * 移动壳的真实 HTTP 客户端（fetch，无 cookie jar）。
 * 业务请求层用 `@walnut/request` 的 fetch 适配器：本文件只留 fetch 传输、mobile typed ports
 * 与组合根；响应码策略 / 重试预算 / 单飞 endSession / 陈旧守卫 / 端点策略 / 错误归一在共享 core。
 * wire：固定 x-client-type / device / fingerprint / Accept-Language，RT 只走 body（仅 MFA verify
 * 三端点走 x-refresh-token）；登录后 RSA 握手 + 浏览器式签名（裸 hex X-Sign、双因子 HKDF、
 * raw UA 固定 MINIAPP_SIGN_UA）；旧 native signKey 通道不再调用。
 * 40112/40113 重签与 40109/40121/40102/40123/40124 清态由 core 判定。
 * LINK: self-built-qr-device-login-plan.md §5.2/§5.3 ｜ auth-realm-from-account-plan.md §2
 */

export { FetchHttpError } from './errors'

export interface FetchHttpClientOptions {
  /** 单测 / 灰度注入响应签 v3 协商模式；缺省 `MOBILE_RESPONSE_SIGN_V3_MODE`（off）。 */
  responseSignAccept?: ResponseSignAcceptMode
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
  /**
   * R2-B：签名密钥自动 reset 被拒（旧私钥丢失 + 40119 / 40000 / 42900 / 会话类）时的 UI 出口。
   * 只在 reset 端点自己的失败码或 `old-key-proof-required` 时触发；错误本身仍抛出（不静默成功）。
   */
  onSignRecoveryRequired?: (input: SignRecoveryRequirement) => void
  /**
   * 单测注入点：替换真实 RSA 握手 / 浏览器式签名管理器（缺省按 WebCrypto 探测结果创建，
   * 含设备 RSA 生成 / 恢复 / Keystore 包裹与 40112/40113/40012 自愈）。
   */
  signing?: MobileSigningPort
  /** 单测强制 crypto 模式（缺省探测）；仅在使用默认 signing 时生效。 */
  cryptoMode?: 'webcrypto' | 'pure-js'
  /**
   * 高价值响应签名校验端口；缺省 = 默认 `enforce`（凭据取 signing 缓存 + sessionStore.sessionKey）。
   * 传 `null` 仅用于单测 / 回滚；回滚时必须同步关闭服务端 `RESPONSE_SIGN_ENABLED`。
   */
  responseSign?: ResponseSignPort | null
  /**
   * Sign v3：会话 P-256 私钥记录的安全存储（pure-js 模式用 `WALNUT_MOBILE_APP_SESSION_KEYS` 槽）。
   * 缺省 = 内存态（单测 / 不落盘）；app 组合根传 `secureSessionStorage`。
   */
  sessionKeyStorage?: KeyValueStorage
  /** 单测注入 IndexedDB 工厂（webcrypto 句柄持久化）；缺省 `globalThis.indexedDB`。 */
  sessionKeyIndexedDb?: IDBFactory | null
  /** 单测强制 P-256 后端选择；缺省 `auto`（WebCrypto+IDB 优先，否则 pure-js）。 */
  sessionKeyCryptoMode?: 'auto' | 'webcrypto' | 'pure-js'
  /** Sign v3 版本偏好：`auto`（默认）| 2 | 3；`auto` 才允许 40129 回退 v2。 */
  signVersionPreference?: MobileSignVersionPreference
}

export interface MobileHttpClient extends BaseAPIHttpClient {
  /** 业务请求入口（与 `BaseAPIHttpClient` 同形但保留 fetch adapter 的完整 config：params / signal 等）。 */
  get: <T = unknown>(config: FetchRequestConfigWithoutMethod) => Promise<T>
  post: <T = unknown>(config: FetchRequestConfigWithoutMethod) => Promise<T>
  put: <T = unknown>(config: FetchRequestConfigWithoutMethod) => Promise<T>
  delete: <T = unknown>(config: FetchRequestConfigWithoutMethod) => Promise<T>
  readonly sessionStore: SessionStore
  /** 刷新一次（并发单飞）。失败时按 clearOnFailure 决定是否清本地会话。 */
  refresh: (options?: { clearOnFailure?: boolean }) => Promise<void>
  /** 撤服务端 RT（body 回传）并清本地会话；网络失败也保证本地清态。 */
  signout: () => Promise<void>
  /** 显式重置设备 RSA 身份（清安全槽 + 内存材料；下次带签请求重新生成并 force 登记）。 */
  resetDeviceRsa: () => Promise<void>
  /**
   * R2-B：显式安全重置本机签名密钥（旧钥丢失恢复）：`POST /security/sign/reset`（可带内联
   * MFA 凭据）→ 首次登记 → 重取 aesKey。服务端仍强制 AT + 设备绑定 + 高敏验证，失败原样抛出。
   */
  resetSignKey: (input?: MobileSignResetInput) => Promise<unknown>
  /**
   * Sign v3：登录 / MFA 完成后登记当前会话的 P-256 key（fresh-login，幂等 / 单飞）。
   * fresh 登记失败（非 auto 40129 之外）会清会话并抛出 → 登录页展示错误、要求重新登录。
   */
  ensureSessionKeyAfterLogin: () => Promise<void>
  /**
   * Sign v3：手动轮换当前会话 P-256 key（`manager.rotate`；暂未接 UI / 无自动轮换）。
   * 宽限内再次轮换会抛 `rotation-in-progress`（不清会话、旧 active key 仍有效）；其它 40127 由请求层收口。
   */
  rotateSessionKey: () => Promise<{
    sid: string
    kid: string
    previousKid: string
    previousRetireAt: number
  }>
  /** Sign v3 无秘密诊断（模式 / 存储 / 当前 sid / activeKid / 回退态）。 */
  sessionKeyDiagnose: () => Promise<{
    preference: MobileSignVersionPreference
    mode: 'webcrypto' | 'pure-js' | null
    storeKind: 'indexeddb' | 'secure-storage' | null
    sid: string | null
    activeKid: string | null
    v2Fallback: boolean
    error: string | null
  }>
}

function detectLanguage(): string {
  const language = globalThis.navigator?.language ?? ''
  return language.toLowerCase().startsWith('en') ? Locale.en_US : Locale.zh_CN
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
   * 端侧唯一请求入口：先做 realm 准入，再交给业务层 fetch 适配器。
   * 登录后 RSA 握手 / 签名材料预热在业务层 `prepare` 的 `session.ensureSignMaterial` 内完成
   * （先于读取 sent 凭据 / 写 Authorization，refresh 后的新 AT 会被统一复核）。
   */
  async function call<T = unknown>(config: BusinessFetchRequestConfig): Promise<T> {
    try {
      // 单载体 + 会话 realm：绝对 URL / 跨 realm 端点直接拒绝，绝不带出去。
      assertRealmAllowsRequest(getSessionRealm(store.getSession()), config.url)
      if (client === undefined) throw new Error('[mobile-app] http client is not ready')
      return await client.request<T>(config)
    } catch (error) {
      const normalized = toMobileRequestError(error)
      // resolver 表现收口：会话终态原因 → 登录页一次性 notice；40102+deviceBanned → 设备封禁页。
      // 设备页 / MFA 落点分别在 onForbidden / onMfa* effects 里按 resolver page/tag 处理。
      applyMobilePresentation(normalized, { deviceId: store.getDeviceId() })
      // R2-B：旧钥丢失且自动 reset 被拒 → 让 UI 打开可操作的恢复页（错误仍原样抛出）。
      const recovery = readSignRecoveryRequirement(normalized)
      if (recovery !== null) {
        try {
          options.onSignRecoveryRequired?.(recovery)
        } catch {
          // UI 回调失败不能吞掉原始错误 / 改变失败语义。
        }
      }
      throw normalized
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

  // 登录后 RSA 握手 + 浏览器式签名管理器（与业务共用同一 call / refresh；默认真实实现）。
  const signing: MobileSigningPort =
    options.signing ??
    createMobileCryptoSession({
      store,
      request: (config) => call(config),
      refreshSession: () => bridge!.refresh({ clearOnFailure: false }),
      now,
      ...(options.nonce === undefined ? {} : { nonce: options.nonce }),
      ...(options.cryptoMode === undefined ? {} : { mode: options.cryptoMode }),
    })

  // Sign v3：每会话 P-256 key 编排（登录 / MFA 后登记；40125–40129 端口；登出 revoke）。
  // 默认后端：WebCrypto P-256 + IndexedDB（non-extractable 句柄）；不可用则 pure-js + 安全存储。
  const sessionKey = createMobileSessionKeySession({
    store,
    request: (config) => call(config),
    now,
    ...(options.nonce === undefined ? {} : { nonce: options.nonce }),
    ...(options.signVersionPreference === undefined
      ? {}
      : { preference: options.signVersionPreference }),
    backendOptions: {
      ...(options.sessionKeyCryptoMode === undefined || options.sessionKeyCryptoMode === 'auto'
        ? {}
        : { mode: options.sessionKeyCryptoMode }),
      ...(options.sessionKeyStorage === undefined ? {} : { storage: options.sessionKeyStorage }),
      ...(options.sessionKeyIndexedDb === undefined
        ? {}
        : { idbFactory: options.sessionKeyIndexedDb }),
    },
    onTerminalFailure: async () => {
      if (bridge !== undefined) {
        // 走 auth-sdk 统一清理（version / step-up / 事件 → onCleared → 登录页）。
        await bridge.port.clearSession('session-key-revoked')
        return
      }
      store.clearSession()
      await store.flush?.()
    },
  })

  const signer: SignerPort = {
    sign: async (input) => {
      // 已登记会话 key 的已登录请求走 v3；未登录 / 未登记 / auto 回退 → 既有 v2 signer。
      const v3Headers = await sessionKey.sign(input)
      if (v3Headers !== null) return v3Headers
      return signing.sign(input)
    },
  }

  // 高价值响应签名校验（X-Response-Sign）：白名单 v2 dual-factor 成功响应缺头 / 验签失败 → fail-closed。
  // v3 请求上下文（带 X-Nonce、非 v2 信封）的响应仍是 v2 信封，同样验签；缺头也 fail-closed。
  const responseSignAccept = options.responseSignAccept ?? MOBILE_RESPONSE_SIGN_V3_MODE
  const responseSign: ResponseSignPort | null =
    options.responseSign === undefined
      ? createV3AwareResponseSignPort(
          createResponseSignVerifier({
            mode: 'enforce',
            accept: responseSignAccept,
            getCredentials: () => {
              const material = signing.peekSignMaterial?.() ?? null
              const sessionRootKey = store.getSession()?.sessionKey ?? ''
              if (material === null || material.aesKey === '' || sessionRootKey === '') return null
              return { aesKey: material.aesKey, sessionKey: sessionRootKey }
            },
            getDeviceKey: () => {
              const aesKey = signing.peekSignMaterial?.()?.aesKey ?? ''
              return aesKey === '' ? null : aesKey
            },
            now,
          }),
        )
      : options.responseSign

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
    // 40606/40607 全局处置：resolver page → device-locked / device-blocked（去抖导航见 flows）。
    onForbidden: (input) => handleMobileForbidden(input, store.getDeviceId()),
    // 40114/40115：native resolver 为 inline + MFA tag；非登录页统一回登录页 MFA 步骤（?step=mfa）。
    onMfaRequired: (input) => {
      showMobileMfaRequired({
        code: input.code,
        ...(input.meta === undefined ? {} : { meta: input.meta }),
      })
    },
    onMfaVerifyFailed: (input) => {
      showMobileMfaRequired({
        code: input.code,
        ...(input.meta === undefined ? {} : { meta: input.meta }),
      })
    },
    // 会话终态（40102 + revokeReason 等）：request 判定终态并清态后回调；记录登录页一次性原因。
    onSessionExpired: (input) => {
      // 40102 的专属原因只能来自 wire meta.revokeReason；无 meta（非 wire 调用）时留给 call()
      // 错误出口从抛出错误上的 meta 记录（避免先用 generic 覆盖真实原因）。
      if (input.code === 40102 && input.meta === undefined) return
      rememberMobileSessionEndNoticeFromError(input)
    },
    // 清态后的登录导航仍由 `@walnut/auth-sdk` 的 `session:cleared` 事件驱动（bridge 的 onCleared /
    // `options.onSessionCleared`）；`onSessionExpired` 这里只记录一次性原因，不导航、不再清态。
  }

  bridge = createMobileSessionBridge({
    store,
    now,
    request: call,
    signing,
    sessionKey,
    ...(options.onSessionCleared === undefined ? {} : { onCleared: options.onSessionCleared }),
  })

  client = createBusinessFetchClient({
    profile: 'mobile-app',
    session: bridge.port,
    env,
    signer,
    ...(responseSign === null ? {} : { responseSign }),
    // 响应签 v3 协商（默认 off；灰度改常量）：accept 3 → 服务端按 policy 签 resp-v3。
    responseSignAccept,
    // 40012（服务端无该设备 RSA 公钥）→ 重新握手（force）后重放一次；字段加密未接，40011 不假恢复。
    transforms: {
      recoverCrypto: (input) => signing.recoverCrypto(input),
    },
    ...(capSolver === null ? {} : { cap }),
    ...(options.stepUp === undefined ? {} : { stepUp: options.stepUp }),
    // Sign v3：40125 → ensure 后重放；40129 → 仅 auto 查 status 切 v2 重放。
    sessionKeyHeal: { ensure: () => sessionKey.heal() },
    signVersionFallback: { fallbackToV2: (context) => sessionKey.fallbackToV2(context) },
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
    resetDeviceRsa: async () => {
      await signing.resetDeviceIdentity?.()
    },
    resetSignKey: async (input = {}) => {
      if (typeof signing.resetSigningKey !== 'function') {
        throw new TypeError('[mobile-app] signing port does not support sign key reset')
      }
      return await signing.resetSigningKey(input)
    },
    ensureSessionKeyAfterLogin: () => sessionKey.ensureAfterLogin(),
    rotateSessionKey: () => sessionKey.rotate(),
    sessionKeyDiagnose: () => sessionKey.diagnose(),
  }
}
