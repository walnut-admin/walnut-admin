import type { components } from '@walnut/api-types'
import type {
  AuthClient,
  AuthClientPolicy,
  AuthEvent,
  SessionEndReason as AuthSessionEndReason,
  AuthSessionRecord,
  AuthSnapshot,
  RefreshOptions,
  StepUpTracker,
} from '@walnut/auth-sdk'
import type { BusinessFetchRequestConfig } from '@walnut/request/fetch'
import type { RefreshFailureClassifier } from '@walnut/request/refresh-policy'
import type { SessionEndReason } from '@walnut/request/types'
import type { AuthTokenResponseLike, SessionStore, SignCredentials } from './session'
import { AuthSessionError, createAuthClient } from '@walnut/auth-sdk'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
} from '@walnut/contract'
import { resolveCodePolicy } from '@walnut/request/code-policy'
import { DEFAULT_REFRESH_TIMEOUT_MS, refreshWithPolicy } from '@walnut/request/refresh-policy'
import { MOBILE_CODE_OVERRIDES } from '@/http/business/policy'
import { MOBILE_APP_CLIENT_TYPE } from '@/http/clientType'
import { FetchHttpError, SignChannelUnavailableError } from '@/http/errors'
import { mfaStepUpTracker } from './mfa-step-up'

/**
 * mobile-app 的 `@walnut/auth-sdk` 组合根（每 `SessionStore` 一个 AuthClient 实例）：SDK 拥有会话
 * 记录校验 / 合并、`version` 陈旧守卫、refresh 单飞、signKey 协调器、清理顺序与事件；本文件只注入：
 * `SessionStore`（wire 形状不变）、body RT `POST /auth/refresh`（auth/sign/endSession/notify 全 none）、
 * signKey 签发 + 落盘 + 40122 包装、`mfaStepUpTracker`、`session:cleared` → `onCleared`。
 *
 * 不变量：响应码 → 动作 / 重试 / endSession 单飞仍在 `@walnut/request`；刷新失败分类由
 * `classifyMobileRefreshFailure` 注入（能力拒绝 / CAP / refreshRace 保留；其余按 clearOnFailure；
 * 缺 RT / 串端 / 落盘失败必清）；直接 `client.refresh()` 的终态由 bridge 补收口。
 */

export type MobileSignKeyResponse = components['schemas']['AuthMiniAppSignKeyResponseDTO']
type MobileRequest = <T = unknown>(config: BusinessFetchRequestConfig) => Promise<T>

/** 端清理回调的三个理由（旧 `SessionClearedReason`：duplicate / client-mismatch / expired）。 */
export type MobileSessionClearedReason = 'duplicate' | 'client-mismatch' | 'expired'

export interface MobileAuthClientDeps {
  store: SessionStore
  now: () => number
  /** 已归一的请求函数（同一个 fetch 适配器客户端）；refresh / signKey 也走它。 */
  request: MobileRequest
  /** 会话被清空时的回调（旧 `notifyCleared` / `notifySessionExpired` 口径；`logout` 不回调）。 */
  onCleared?: (reason: MobileSessionClearedReason) => void
  /** 默认 `mfaStepUpTracker`（单测可注入隔离实例）。 */
  stepUp?: StepUpTracker
}

function toSignCredentials(response: MobileSignKeyResponse): SignCredentials {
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

/** 单次 signKey 签发（不读写存储、不做单飞——协调器在 SDK）；40122 → 端能力错误。 */
async function issueSignKey(request: MobileRequest): Promise<SignCredentials> {
  try {
    // SignFree + JWT + Device：还没有 signKey 时也要能签发（不能再走签名）。
    const response = await request<MobileSignKeyResponse>({
      url: SecurityRoutes.SIGN_MINIAPP_KEY,
      method: 'POST',
      _walnut: { policy: { auth: 'auto', sign: 'none', notify: 'none' } },
    })
    return toSignCredentials(response)
  } catch (error) {
    if (error instanceof FetchHttpError && error.code === Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED) {
      // 服务端拒绝该载体的 sign 通道（例如部署版本未开）：会话有效，不能清态。
      throw new SignChannelUnavailableError(
        error.code,
        'server has no native sign channel for this client',
      )
    }
    throw error
  }
}

function mapClearedReason(reason: AuthSessionEndReason): MobileSessionClearedReason {
  if (reason === 'duplicate-auth' || reason === 'duplicate') return 'duplicate'
  if (reason === 'client-mismatch') return 'client-mismatch'
  return 'expired'
}

function isKeptRefreshFailurePolicy(error: FetchHttpError): boolean {
  const policy = resolveCodePolicy(error.code, 'mobile-app', MOBILE_CODE_OVERRIDES, error.meta)
  return (
    policy.action === 'capability' || policy.action === 'cap' || policy.action === 'refreshRace'
  )
}

/**
 * 旧 `settleLegacyRefreshFailure` 的 SDK 版本：缺 RT / 串端 / 落盘失败必清；直接刷新
 * （clearOnFailure=true）时能力拒绝 / CAP / refreshRace 保留、其余清态；请求层 40101 触发的刷新
 * （clearOnFailure=false）交由 `handleRefreshFailure` 决定终态清态 / 保留。
 */
export const classifyMobileRefreshFailure: RefreshFailureClassifier = (
  error,
  { clearOnFailure },
): SessionEndReason | null => {
  if (error instanceof AuthSessionError) {
    return error.code === 'CLIENT_MISMATCH' ? 'client-mismatch' : 'refresh-expired'
  }
  if (!clearOnFailure) return null
  if (error instanceof FetchHttpError && isKeptRefreshFailurePolicy(error)) return null
  return 'refresh-expired'
}

/** 直接 refresh 的终态 / 重复认证失败（`clearOnFailure:false` 时也清态——恢复路径旧语义）。 */
export function isTerminalMobileRefreshError(error: unknown): boolean {
  if (!(error instanceof FetchHttpError)) return false
  const policy = resolveCodePolicy(error.code, 'mobile-app', MOBILE_CODE_OVERRIDES, error.meta)
  return policy.action === 'terminal' || policy.action === 'duplicateAuth'
}

export interface MobileRefreshOptions extends RefreshOptions {
  /** 单次 refresh 失败是否按 classifier 清态（旧 SDK 的 clearOnFailure；默认 false）。 */
  clearOnFailure?: boolean
}

/**
 * mobile 的 refresh 业务外壳（从 SDK 迁出）：40102-rotate **不重试**（单实例），失败按
 * `classifyMobileRefreshFailure` 清态（clearOnFailure=true 时能力拒绝 / CAP / refreshRace 保留，其余清态；
 * AuthSessionError 缺 RT / 串端必清）。SDK 只做一次 issue + merge + 单飞 + 版本 / 陈旧守卫。
 */
export async function refreshMobileAuth(
  client: AuthClient<SignCredentials>,
  options: MobileRefreshOptions = {},
): Promise<AuthSnapshot> {
  const { clearOnFailure, ...sdkOptions } = options
  return refreshWithPolicy({
    refresh: (afterCommit) =>
      client.refresh({
        ...sdkOptions,
        ...(afterCommit === undefined ? {} : { afterCommit }),
        // 半死连接不长期占用单飞：默认 15s（调用方可传 timeoutMs / signal 覆盖）。
        timeoutMs: sdkOptions.timeoutMs ?? DEFAULT_REFRESH_TIMEOUT_MS,
        requireRefreshToken: true,
      }),
    ...(sdkOptions.afterCommit === undefined ? {} : { afterCommit: sdkOptions.afterCommit }),
    readGuard: () => ({
      version: client.getSnapshot().version,
      accessToken: client.getAccessToken(),
    }),
    readSnapshot: () => client.getSnapshot(),
    clearSession: (reason) => client.clearSession(reason),
    classifyFailure: classifyMobileRefreshFailure,
    clearOnFailure: clearOnFailure ?? false,
  })
}

/** 组合根返回的 client：refresh 带上从 SDK 迁出的 `clearOnFailure` 策略选项。 */
export type MobileAuthClient = AuthClient<SignCredentials> & {
  refresh: (options?: MobileRefreshOptions) => Promise<AuthSnapshot>
}

export function createMobileAuthClient(deps: MobileAuthClientDeps): MobileAuthClient {
  const { store, now, request } = deps
  const stepUp = deps.stepUp ?? mfaStepUpTracker

  const policy: AuthClientPolicy = {
    expectedClientType: MOBILE_APP_CLIENT_TYPE,
    signMaterialSkewMs: 60_000,
    // signKey 是会话级材料：登录换会话 / 本地清理都要清（旧 clearAuthSession 语义）。
    clearSignMaterialOnLogin: true,
    clearSignMaterialOnSessionEnd: true,
  }

  function handleEvent(event: AuthEvent): void {
    if (event.type !== 'session:cleared') return
    // signout 传 `'logout'`：旧 `signout()` 不回调 onCleared（页面自行导航）；其余清态回调。
    if (event.reason === 'logout' || event.reason === 'manual') return
    deps.onCleared?.(mapClearedReason(event.reason))
  }

  const sdk = createAuthClient<SignCredentials>({
    clientType: MOBILE_APP_CLIENT_TYPE,
    persistence: {
      readSession(): AuthSessionRecord | null {
        return store.getSession()
      },
      writeSession(record: AuthSessionRecord): void {
        store.setSession({
          accessToken: record.accessToken,
          refreshToken: record.refreshToken,
          sessionKey: record.sessionKey,
          userName: record.userName,
        })
      },
      clearSession(): void {
        // 只清会话记录（AT / RT / sessionKey）；signKey 由 SDK 的 signMaterial.clear 清。
        store.clearSession()
      },
      flush: () => store.flush(),
      getDeviceId: () => store.getDeviceId() || null,
      isDegraded: () => false,
    },
    refreshTransport: {
      async issueRefresh({ refreshToken, signal }): Promise<AuthTokenResponseLike> {
        // record 模式：没有 RT 时由传输层拒绝（旧 SDK 的 MISSING_REFRESH_TOKEN 前置检查迁到这里）。
        if (refreshToken === '') {
          throw new AuthSessionError(
            'MISSING_REFRESH_TOKEN',
            'no refresh token available for this session',
          )
        }
        // RT 只放 body：不进 URL、不进日志；endSession:'none' 防 40102 重入等待自己。
        return request<AuthTokenResponseLike>({
          url: AuthRoutes.REFRESH,
          method: 'POST',
          data: { refreshToken },
          ...(signal === undefined ? {} : { signal }),
          _walnut: {
            policy: { auth: 'none', sign: 'none', endSession: 'none', notify: 'none' },
          },
        })
      },
    },
    signMaterial: {
      read: () => store.getSignCredentials(),
      issue: () => issueSignKey(request),
      async persist(credentials) {
        store.setSignCredentials(credentials)
        // signKey 也是机密：安全存储写完再继续请求（写失败会降级为内存态）。
        await store.flush()
      },
      async clear() {
        store.clearSignCredentials()
        await store.flush()
      },
    },
    stepUp,
    clock: { now },
    policy,
    onEvent: handleEvent,
  })
  // 重试（mobile 无）/ 失败分类清态（classifier）在 request 外壳；SDK 只做一次 issue + 单飞 + 版本守卫。
  return {
    ...sdk,
    refresh: (options = {}) => refreshMobileAuth(sdk, options),
  }
}

const mobileAuthClients = new WeakMap<SessionStore, Map<string, AuthClient<SignCredentials>>>()

function clientBucket(store: SessionStore): Map<string, AuthClient<SignCredentials>> {
  let bucket = mobileAuthClients.get(store)
  if (bucket === undefined) {
    bucket = new Map()
    mobileAuthClients.set(store, bucket)
  }
  return bucket
}

export function registerMobileAuthClient(
  store: SessionStore,
  client: AuthClient<SignCredentials>,
  clientType: string = MOBILE_APP_CLIENT_TYPE,
): void {
  clientBucket(store).set(clientType, client)
}

/**
 * 取（或懒建）某 store 的 AuthClient：bridge 已注册时复用同一实例（登录提交 / 刷新共用 version）；
 * 纯单测直接 `applyAuthResponse(store, …)` 时建一个只用于 commit 的实例（refresh transport 不可用）。
 */
export function getMobileAuthClientForStore(
  store: SessionStore,
  clientType: string = MOBILE_APP_CLIENT_TYPE,
): AuthClient<SignCredentials> {
  const bucket = clientBucket(store)
  let client = bucket.get(clientType)
  if (client === undefined) {
    client = createMobileAuthClient({
      store,
      now: () => Date.now(),
      request: async () => {
        throw new Error('[mobile-app] auth-sdk adapter: request is not wired for direct commit')
      },
    })
    bucket.set(clientType, client)
  }
  return client
}
