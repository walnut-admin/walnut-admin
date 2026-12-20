import type {
  AuthClient,
  AuthClientPolicy,
  AuthEvent,
  AuthResponsePayload,
  AuthSessionRecord,
  AuthSnapshot,
  RefreshOptions,
  SessionPersistencePort,
  SignMaterial,
  SignMaterialProvider,
} from '@walnut/auth-sdk'
import type { Axios } from '@walnut/http/instance'
import type { RefreshFailureClassifier } from '@walnut/request/refresh-policy'
import type { BusinessRuntime } from '@walnut/request/runtime'
import type { SessionEndReason } from '@walnut/request/types'
import { AuthSessionError, createAuthClient } from '@walnut/auth-sdk'
import { AuthRoutes, ClientType, WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { DEFAULT_REFRESH_TIMEOUT_MS, refreshWithPolicy } from '@walnut/request/refresh-policy'
import {
  authCredentialStore,
  authTokenStore,
  clearPersistedAuthCredentials,
  getAuthSession,
  getCurrentSessionSid,
  getDeviceId,
  roleSignatureFromToken,
} from '@/api/auth-token'
import { emitAuthSessionChange, emitAuthSessionClearing } from '@/api/session-events'
import {
  clearSignHandshakeMemory,
  ensureSigningCredentials,
  getCachedSigningCredentials,
  SignHandshakeError,
} from '@/api/sign-handshake'
import { clearKeepAlive } from '@/composables/keep-alive'
import { getCurrentRoute, isLoginRoute, reLaunchToLogin } from '@/pages/login/guard'
import { prepareStorageVault } from '@/utils/storage-crypto'
import { isClientNotAllowedError, readErrorCode } from './errors'

/**
 * miniapp 的 `@walnut/auth-sdk` 组合根：SDK 拥有会话记录 / version / refresh 单飞 / 陈旧守卫 /
 * 签名材料协调（单飞与 force）/ 清理顺序 / 事件；本文件只做 wx 加密存储读写（sessionKey 随
 * ACCESS 加密落盘）、bare refresh 传输、设备 RSA/PoP/aesKey 握手材料、keep-alive / 事件 / reLaunch。
 * 不变量：AT（含 sessionKey）/ RT 加密存储（读不出 AT 即无记录）；写会话前预热 vault（不可用则清
 * 持久化旧值、只留内存兜底）；刷新失败收口沿用 40122 保留 / 其余清态（classifier 注入 SDK）；
 * 响应码 → 动作 / 重试 / endSession 单飞仍在 `@walnut/request`；`session:cleared` 承载旧
 * `clearAuthSession()` 端侧收尾（keep-alive / logout 事件 / reLaunch）。
 */

/**
 * miniapp 的签名材料（Round6 浏览器式）：设备 aesKey + hkdfInfo + 当前 session 的 sessionKey。
 * 前两者由 `/sign/aes-key` 握手得到（只内存）；sessionKey 来自登录响应（已加密落盘）。
 * 40112/40113 的失效由 SDK 的签名材料协调器 force 重取（→ `/sign/aes-key` 重新握手）。
 */
export interface MiniAppSignMaterial extends SignMaterial {
  readonly kind: 'miniapp-browser-sign'
  readonly aesKey: string
  readonly hkdfInfo: string
  readonly sessionKey: string
}

function toSignMaterial(
  credentials: { aesKey: string; hkdfInfo: string },
  sessionKey: string,
): MiniAppSignMaterial {
  return {
    kind: 'miniapp-browser-sign',
    aesKey: credentials.aesKey,
    hkdfInfo: credentials.hkdfInfo,
    sessionKey,
  }
}

/** 当前写入会话时的新 AT 与旧 AT 的角色签名是否变化（决定 `session:refreshed` 映射成哪个端事件）。 */
let pendingRefreshEmission: 'refresh' | 'role-change' = 'refresh'

/** 只写会话记录（AT / RT / sessionKey / userName）的持久化端口；事件由 SDK 事件桥接。 */
export function createMiniAppSessionPersistence(): SessionPersistencePort {
  return {
    readSession(): AuthSessionRecord | null {
      const session = authTokenStore.get()
      if (session === null || session.accessToken === '') return null
      return {
        accessToken: session.accessToken,
        refreshToken: authCredentialStore.getRefreshToken(),
        sessionKey: session.sessionKey,
        userName: session.userName,
      }
    },

    async writeSession(record: AuthSessionRecord): Promise<void> {
      // 旧实现：refresh / MFA 轮换 / 登录落盘前都先预热 vault；不可用则删持久化旧值，只留内存兜底
      // （`authTokenStore.set` / `setRefreshToken` 写失败自动退回内存态），避免重启复活旧会话。
      const vaultReady = await prepareStorageVault()
      if (!vaultReady) clearPersistedAuthCredentials()

      const previousAccessToken = authTokenStore.getAccessToken()
      pendingRefreshEmission =
        roleSignatureFromToken(previousAccessToken) !== roleSignatureFromToken(record.accessToken)
          ? 'role-change'
          : 'refresh'

      // 直接写底层 store（不经过 `setAuthSession` / `updateAccessToken`）：事件统一由 SDK 事件桥接，
      // 免得 login 清旧会话（persistence.clearSession）时误发 `logout`。
      authTokenStore.set({
        accessToken: record.accessToken,
        sessionKey: record.sessionKey,
        userName: record.userName,
      })
      authCredentialStore.setRefreshToken(record.refreshToken)
    },

    clearSession(): void {
      // 只清凭据（AT 含 sessionKey + RT）；aesKey 由 SDK 的 signMaterial provider.clear() 清，
      // keep-alive / logout 事件 / 路由由 `session:cleared` 事件收尾（登录时 SDK 不走这里清旧会话）。
      // 会话 P-256 封存槽同样按旧 sid 清（在清 AT 之前广播；换会话的 login 路径也会走到这里）。
      emitAuthSessionClearing(getCurrentSessionSid())
      authTokenStore.clear()
      authCredentialStore.clearRefreshToken()
    },

    getDeviceId(): string | null {
      return getDeviceId() || null
    },

    isDegraded(): boolean {
      return false
    },
  }
}

/**
 * miniapp 签名材料 provider（浏览器式）：单飞 / force / 代际作废由 SDK 签名材料协调器拥有；
 * `issue` = 设备 RSA → PoP challenge/initial → `/aes-key` 解 v1 信封（`sign-handshake.ts`）。
 * aesKey 只内存（不落盘）；sessionKey 从当前会话读取（登录已加密持久化），换会话 / 清态后
 * `isUsable` 判定旧材料失效 → 下次 ensure 重新取。
 */
export function createMiniAppSignMaterialProvider(): SignMaterialProvider<MiniAppSignMaterial> {
  return {
    read() {
      const credentials = getCachedSigningCredentials()
      const sessionKey = getAuthSession()?.sessionKey ?? ''
      if (credentials === null || sessionKey === '') return null
      return toSignMaterial(credentials, sessionKey)
    },
    isUsable(material) {
      return (
        material.aesKey !== '' &&
        material.hkdfInfo !== '' &&
        material.sessionKey !== '' &&
        material.sessionKey === (getAuthSession()?.sessionKey ?? '')
      )
    },
    async issue({ force }) {
      const sessionKey = getAuthSession()?.sessionKey ?? ''
      if (sessionKey === '') {
        throw new SignHandshakeError(
          'session-unavailable',
          '[miniapp] session has no signing root (sessionKey); login is required',
        )
      }
      const credentials = await ensureSigningCredentials({ force })
      return toSignMaterial(credentials, sessionKey)
    },
    persist() {
      // aesKey 已由 `ensureSigningCredentials` 写入内存单例；不落盘（onHide / 冷启动重取）。
    },
    clear() {
      clearSignHandshakeMemory()
    },
  }
}

/** miniapp 刷新失败收口（旧 `endAuthSession` 语义）：除 40122 能力拒绝外都清态。 */
export const classifyMiniAppRefreshFailure: RefreshFailureClassifier = (
  error: unknown,
): SessionEndReason | null => {
  if (isClientNotAllowedError(error)) return null
  const code = readErrorCode(error)
  if (code === Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED) return null
  if (code === Code.UNAUTHORIZED_DUPLICATE_AUTH) return 'duplicate-auth'
  if (code === Code.UNAUTHORIZED_CLIENT_MISMATCH) return 'client-mismatch'
  return 'refresh-expired'
}

export interface MiniAppRefreshOptions extends RefreshOptions {
  /** 单次 refresh 失败是否按 classifier 清态（旧 SDK 的 clearOnFailure；默认 false，classifier 仍会被调用）。 */
  clearOnFailure?: boolean
}

/**
 * miniapp 的 refresh 业务外壳（从 SDK 迁出）：40102-rotate **不重试**（单端单实例），失败按
 * `classifyMiniAppRefreshFailure` 清态（40122 保留 / 其余清态）。SDK 只做一次 issue + merge + 单飞。
 */
export async function refreshMiniAppAuth(
  client: AuthClient<MiniAppSignMaterial>,
  options: MiniAppRefreshOptions = {},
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
    classifyFailure: classifyMiniAppRefreshFailure,
    clearOnFailure: clearOnFailure ?? false,
  })
}

export interface MiniAppAuthClientRuntimeDeps {
  getClient: () => Axios
  getRuntime: () => BusinessRuntime
}

let runtimeDeps: Partial<MiniAppAuthClientRuntimeDeps> = {}

export function configureMiniAppAuthClient(deps: MiniAppAuthClientRuntimeDeps): void {
  runtimeDeps = { ...runtimeDeps, ...deps }
}

function resolveGetClient(deps: Partial<MiniAppAuthClientRuntimeDeps>): () => Axios {
  // 每次调用都重新解析：懒创建单例可能先于业务层 `configureMiniAppAuthClient` 创建
  // （如单测只 import 登录落盘），配置晚到也能拿到 client。
  return () => {
    const getter = deps.getClient ?? runtimeDeps.getClient
    if (getter === undefined) {
      throw new Error('[miniapp] auth-sdk adapter: HTTP client is not configured')
    }
    return getter()
  }
}

function handleAuthEvent(event: AuthEvent): void {
  if (event.type === 'session:login') {
    emitAuthSessionChange('login')
    return
  }
  if (event.type === 'session:refreshed') {
    emitAuthSessionChange(pendingRefreshEmission)
    return
  }
  if (event.type === 'session:cleared') {
    // 旧 `clearAuthSession()` 的端侧收尾（凭据 / signKey 已由 SDK 清理）：
    // keep-alive 缓存、导航投影的 logout 事件、非登录页 reLaunch。
    clearKeepAlive()
    emitAuthSessionChange('logout')
    if (!isLoginRoute(getCurrentRoute())) reLaunchToLogin()
  }
}

export function createMiniAppAuthClient(
  deps: Partial<MiniAppAuthClientRuntimeDeps> = {},
): AuthClient<MiniAppSignMaterial> {
  const getClient = resolveGetClient(deps)

  const policy: AuthClientPolicy = {
    expectedClientType: ClientType.MINIAPP,
    // aesKey 是设备级材料，但本会话的签名材料（sessionKey 绑定）登录换会话 / 本地清理都要清。
    clearSignMaterialOnLogin: true,
    clearSignMaterialOnSessionEnd: true,
  }

  const sdk = createAuthClient<MiniAppSignMaterial>({
    clientType: ClientType.MINIAPP,
    persistence: createMiniAppSessionPersistence(),
    refreshTransport: {
      // bare refresh 仍走新 request 管线（refresh 端点 refresh:'none' 不递归、silent）；RT 在
      // `x-refresh-token` 头由 env 端口从 store 注入。失败原样抛（带 code / meta）。
      async issueRefresh({ refreshToken, signal }): Promise<AuthResponsePayload> {
        // record 模式：没有 RT 时由传输层拒绝（旧 SDK 的 MISSING_REFRESH_TOKEN 前置检查迁到这里）。
        if (refreshToken === '') {
          throw new AuthSessionError(
            'MISSING_REFRESH_TOKEN',
            'no refresh token available for this session',
          )
        }
        return getClient().post<AuthResponsePayload>({
          url: AuthRoutes.REFRESH,
          ...(signal === undefined ? {} : { signal }),
        })
      },
    },
    signMaterial: createMiniAppSignMaterialProvider(),
    clock: { now: () => Date.now() },
    policy,
    onEvent: handleAuthEvent,
  })
  // 重试（miniapp 无）/ 失败分类清态（classifier）在 request 外壳；SDK 只做一次 issue + 单飞 + 版本守卫。
  return {
    ...sdk,
    refresh: (options = {}) => refreshMiniAppAuth(sdk, options),
  }
}

let miniAppAuthClient: AuthClient<MiniAppSignMaterial> | null = null

/** 懒创建单例：业务层 / 登录落盘 / 刷新共用同一份会话状态机。 */
export function getMiniAppAuthClient(): AuthClient<MiniAppSignMaterial> {
  miniAppAuthClient ??= createMiniAppAuthClient()
  return miniAppAuthClient
}

/** 测试用：丢弃单例（下次调用重建）。生产代码不要调用。 */
export function resetMiniAppAuthClientForTests(): void {
  miniAppAuthClient = null
  pendingRefreshEmission = 'refresh'
}
