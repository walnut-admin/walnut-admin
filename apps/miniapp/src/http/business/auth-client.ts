import type {
  AuthClient,
  AuthClientPolicy,
  AuthEvent,
  AuthResponsePayload,
  AuthSessionRecord,
  RefreshFailureClassifier,
  SessionPersistencePort,
  SignMaterial,
  SignMaterialProvider,
} from '@walnut/auth-sdk'
import type { Axios } from '@walnut/http/instance'
import type { BusinessRuntime } from '@walnut/request/runtime'
import type { SessionEndReason } from '@walnut/request/types'
import type { SignCredentials } from '@/api/auth-token'
import type { MiniAppSignKeyResponse, SignKeyRequester } from '@/api/wechat-sign'
import { createAuthClient } from '@walnut/auth-sdk'
import {
  AuthRoutes,
  ClientType,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
} from '@walnut/contract'
import { isRotateRaceError } from '@walnut/request/code-policy'
import {
  authCredentialStore,
  authTokenStore,
  clearPersistedAuthCredentials,
  clearSignCredentials,
  getDeviceId,
  getSignCredentials,
  roleSignatureFromToken,
  setSignCredentials,
} from '@/api/auth-token'
import { emitAuthSessionChange } from '@/api/session-events'
import { requestSignKeyCredentials, SIGN_KEY_EXPIRY_SKEW_MS } from '@/api/wechat-sign'
import { clearKeepAlive } from '@/composables/keep-alive'
import { getCurrentRoute, isLoginRoute, reLaunchToLogin } from '@/pages/login/guard'
import { prepareStorageVault } from '@/utils/storage-crypto'
import { isClientNotAllowedError, readErrorCode } from './errors'

/**
 * miniapp 的 `@walnut/auth-sdk` 组合根（端口实现 + 懒创建单例）：SDK 拥有会话记录 / version /
 * refresh 单飞 / 陈旧守卫 / signKey 单飞与 force / 清理顺序 / 事件；本文件只做 wx 加密存储读写、
 * 内存 sessionKey、bare refresh 传输、signKey 签发落盘、keep-alive / 会话事件 / 路由 reLaunch。
 *
 * 不变量：AT / RT / signKey 分键加密存储，sessionKey 只内存（读不出 AT 即无记录）；写会话前先预热
 * vault（不可用则清持久化旧值、只留内存兜底）；刷新失败收口沿用 40122 保留 / 其余清态（classifier
 * 注入 SDK），响应码 → 动作 / 重试 / endSession 单飞仍在 `@walnut/request`；`session:cleared` 事件
 * 承载旧 `clearAuthSession()` 的端侧收尾（keep-alive / logout 事件 / reLaunch）。
 */

/** miniapp 的 native 签名材料：per-session signKey（含 keyId + 过期时间）。 */
export interface MiniAppSignMaterial extends SignMaterial {
  readonly kind: 'miniapp-sign-key'
  readonly signKey: string
  readonly signKeyId: string
  readonly expiresAt: number
}

function toSignMaterial(credentials: SignCredentials): MiniAppSignMaterial {
  return {
    kind: 'miniapp-sign-key',
    signKey: credentials.signKey,
    signKeyId: credentials.signKeyId,
    expiresAt: credentials.expiresAt,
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
      // 只清凭据（AT + 内存 sessionKey + RT）；signKey 由 SDK 的 signMaterial provider.clear() 清，
      // keep-alive / logout 事件 / 路由由 `session:cleared` 事件收尾（登录时 SDK 不走这里清旧会话）。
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

/** miniapp signKey provider：单飞 / force / 代际作废由 SDK 签名材料协调器拥有；这里只签发 + 落盘。 */
export function createMiniAppSignMaterialProvider(
  getRequester: () => SignKeyRequester,
): SignMaterialProvider<MiniAppSignMaterial> {
  return {
    read() {
      const credentials = getSignCredentials()
      return credentials === null ? null : toSignMaterial(credentials)
    },
    async issue() {
      return toSignMaterial(await requestSignKeyCredentials(getRequester()))
    },
    async persist(material) {
      await prepareStorageVault()
      setSignCredentials({
        signKey: material.signKey,
        signKeyId: material.signKeyId,
        expiresAt: material.expiresAt,
      })
    },
    clear() {
      clearSignCredentials()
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
  const requester: SignKeyRequester = () =>
    getClient().post<MiniAppSignKeyResponse>({ url: SecurityRoutes.SIGN_MINIAPP_KEY })

  const policy: AuthClientPolicy = {
    expectedClientType: ClientType.MINIAPP,
    signMaterialSkewMs: SIGN_KEY_EXPIRY_SKEW_MS,
    refreshTokenMode: 'record',
    // 非浏览器端每次刷新必须回新 RT（缺失即拒绝，避免继续用已轮换的旧 jti）。
    requireRefreshTokenOnRefresh: true,
    // miniapp 是单端单实例：40102-rotate 在端覆盖里是终态（清态回登录），没有多标签宽限重试。
    retryRotateRace: false,
    // 刷新失败收口走 `classifyMiniAppRefreshFailure`（40122 保留 / 其余清态）——旧端语义。
    clearOnRefreshFailure: false,
    classifyRefreshFailure: classifyMiniAppRefreshFailure,
    // signKey 是会话级材料：登录换会话 / 本地清理都要清（旧 clearSignCredentials 语义）。
    clearSignMaterialOnLogin: true,
    clearSignMaterialOnSessionEnd: true,
  }

  return createAuthClient<MiniAppSignMaterial>({
    clientType: ClientType.MINIAPP,
    persistence: createMiniAppSessionPersistence(),
    refreshTransport: {
      // bare refresh 仍走新 request 管线（refresh 端点 refresh:'none' 不递归、silent）；RT 在
      // `x-refresh-token` 头由 env 端口从 store 注入。失败原样抛（带 code / meta）。
      async issueRefresh(): Promise<AuthResponsePayload> {
        return getClient().post<AuthResponsePayload>({ url: AuthRoutes.REFRESH })
      },
    },
    signMaterial: createMiniAppSignMaterialProvider(() => requester),
    // 40102-rotate 判定由业务层提供（SDK 不内置码表）；miniapp 不重试 rotate
    // （`retryRotateRace:false` + `MINIAPP_CODE_OVERRIDES` 把 rotate 当终态）。
    isRotateRaceError,
    clock: { now: () => Date.now() },
    policy,
    onEvent: handleAuthEvent,
  })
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
