import type {
  AuthClient,
  AuthSessionRecord,
  AuthSnapshot,
  RefreshLockPort,
  RefreshOptions,
  SessionPersistencePort,
  SignMaterial,
  SignMaterialProvider,
} from '@walnut/auth-sdk'
import { createAuthClient } from '@walnut/auth-sdk'
import { ClientType } from '@walnut/contract'
import { isRotateRaceError } from '@walnut/request/code-policy'
import { DEFAULT_REFRESH_TIMEOUT_MS, refreshWithPolicy } from '@walnut/request/refresh-policy'
import { refreshTokenAPI } from '@/api/auth'
import { useAppStoreGeoIP } from '@/store/modules/app/app-geo-ip'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'
import { publishSessionKey } from '@/store/modules/user/session-key-sync'
import { setSessionMarker } from '@/store/modules/user/session-marker'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import { SingletonPromiseSign } from '../interceptors/response/sign'
import { createAdminRefreshShare } from './refresh-share'
import { clearAdminSessionKeyAfterSessionEnd, readCurrentSessionKeySid } from './session-key'

/**
 * admin 的 `@walnut/auth-sdk` 组合根（端口实现 + 懒创建单例）：SDK 拥有会话记录 / 版本 / refresh 单飞 +
 * 跨标签锁 + rotate 重试 / 陈旧守卫 / 清理顺序；本文件只做 store 读写、bare refresh、设备级 AES 材料、效果。
 * 不变量：cookie RT（记录 refreshToken 恒空）、aesKey 设备级（登录 / 清理不清，仅 invalidate 清）、
 * `ensureSignMaterial(false)` 只读当前 key（避免请求准备阶段自等待死锁）。
 */

/** admin 的 opaque 签名材料：AES key 是设备级、由 app-security 持有；SDK 只透传不解析/不记录。 */
export interface AdminSignMaterial extends SignMaterial {
  readonly kind: 'admin-aes'
  readonly value?: string
}

function readAccessToken(): string {
  try {
    return useAppStoreUserAuth().getAccessToken ?? ''
  } catch {
    return ''
  }
}

function readSessionKey(): string {
  try {
    return useAppStoreSecurity().getSessionKey ?? ''
  } catch {
    return ''
  }
}

function readUserName(): string {
  try {
    return useAppStoreUserProfile().getUserName ?? ''
  } catch {
    return ''
  }
}

/**
 * admin 的会话记录适配：
 * - AT 仅内存（`user-auth`），sessionKey 仅 sessionStorage（`app-security`）；RT 在 cookie，记录里为空串。
 * - 只要 AT 或 sessionKey 任一存在即视为「可恢复记录」：刷新页后 AT 为空但 sessionKey 还在 →
 *   restore guard 才能驱动 `refresh()`（cookie RT）把 AT 换回来。
 */
export function createAdminSessionPersistence(): SessionPersistencePort {
  return {
    readSession(): AuthSessionRecord | null {
      const accessToken = readAccessToken()
      const sessionKey = readSessionKey()
      if (accessToken === '' && sessionKey === '') return null
      return { accessToken, refreshToken: '', sessionKey, userName: readUserName() }
    },

    writeSession(record: AuthSessionRecord): void {
      const auth = useAppStoreUserAuth()
      const security = useAppStoreSecurity()

      if (record.sessionKey !== '' && security.getSessionKey !== record.sessionKey) {
        security.setSessionKey(record.sessionKey)
      }
      auth.setAccessToken(record.accessToken)
      // 与旧 GetNewATWithRT / ExecuteCoreFnAfterAuth 对齐的 post-commit 副作用：
      // sessionKey 24h 滑动 TTL、可恢复标记、同源其它标签页广播。
      security.touchSessionKey()
      setSessionMarker(true)
      if (record.sessionKey !== '') publishSessionKey(record.sessionKey)
    },

    clearSession(): void {
      // Sign v3：清会话同时清本地会话 P-256（句柄 / 状态）；AT 清掉前先记 sid。
      const sessionKeySid = readCurrentSessionKeySid()
      // 只清凭据：AT、sessionKey、恢复标记（`clearTokens` 同时清桌面深链待处理票）。
      // 业务 store / 路由 / socket / 广播由 SessionPort.clearSession 的 `Signout(false)` 收尾。
      useAppStoreUserAuth().clearTokens()
      useAppStoreSecurity().clearSessionKey()
      useAppStoreSecurity().clearExportKey()
      void clearAdminSessionKeyAfterSessionEnd(sessionKeySid)
    },

    getDeviceId(): string | null {
      try {
        return useAppStoreGeoIP().getDeviceId || null
      } catch {
        return null
      }
    },

    isDegraded(): boolean {
      return false
    },
  }
}

/** admin 设备级 AES 签名材料（opaque）：签发/落盘语义仍由 app-security + 旧 helper 持有。 */
export function createAdminSignMaterialProvider(): SignMaterialProvider<AdminSignMaterial> {
  return {
    read() {
      const value = useAppStoreSecurity().getSignAesSecretKey
      return value ? { kind: 'admin-aes', value } : null
    },
    issue: async () => {
      const value = await SingletonPromiseSign()
      if (!value) throw new Error('[admin] sign aes key was not issued')
      return { kind: 'admin-aes', value }
    },
    // `getSignAesKey()` 已把材料写进 app-security；落盘失败语义由该 store / 旧 helper 决定。
    persist: () => undefined,
    clear: () => {
      useAppStoreSecurity().clearSignAesKey()
    },
  }
}

interface WebLocksLike {
  request: <T>(name: string, callback: () => Promise<T>) => Promise<T>
}

/**
 * 跨标签刷新锁：Web Locks 可用则串行，不可用（旧浏览器 / jsdom）退回进程内单飞
 * （`RefreshLockPort` 是 no-op；单飞仍由 auth-sdk 的 refresh flight 保证）。
 */
export function createAdminRefreshLock(): RefreshLockPort {
  return {
    runExclusive<T>(task: () => Promise<T>): Promise<T> {
      const locks = (globalThis as { navigator?: { locks?: WebLocksLike } }).navigator?.locks
      if (!locks || typeof locks.request !== 'function') return task()
      return locks.request('walnut-admin:refresh', task)
    },
  }
}

let adminAuthClient: AuthClient<AdminSignMaterial> | null = null
let adminRefreshShare: ReturnType<typeof createAdminRefreshShare> | null = null

function getAdminRefreshShare(): ReturnType<typeof createAdminRefreshShare> {
  adminRefreshShare ??= createAdminRefreshShare()
  return adminRefreshShare
}

/**
 * admin 的 refresh 业务外壳（从 SDK 迁出）：40102-rotate 等 60ms 重试一次；失败不清态
 * （终态 / 保留交给 request `handleRefreshFailure`）。`afterCommit` 的错误不重试 / 不分类。
 */
export async function refreshAdminAuth(
  client: AuthClient<AdminSignMaterial>,
  options: RefreshOptions = {},
): Promise<AuthSnapshot> {
  return refreshWithPolicy({
    refresh: (afterCommit) =>
      client.refresh({
        ...options,
        ...(afterCommit === undefined ? {} : { afterCommit }),
        // 半死连接不长期占用单飞 / Web Lock：默认 15s（调用方可用 timeoutMs/signal 覆盖）。
        timeoutMs: options.timeoutMs ?? DEFAULT_REFRESH_TIMEOUT_MS,
        // cookie RT：响应只回 AT，不要求回新 RT。
        requireRefreshToken: false,
      }),
    ...(options.afterCommit === undefined ? {} : { afterCommit: options.afterCommit }),
    readGuard: () => ({
      version: client.getSnapshot().version,
      accessToken: client.getAccessToken(),
    }),
    readSnapshot: () => client.getSnapshot(),
    clearSession: (reason) => client.clearSession(reason),
    shouldRetry: isRotateRaceError,
    retryDelayMs: 60,
    clearOnFailure: false,
  })
}

/** 懒创建单例：不在模块求值期读 store（bootstrap 的 store-hydration 之前不允许访问 auth store）。 */
export function getAdminAuthClient(): AuthClient<AdminSignMaterial> {
  if (adminAuthClient !== null) return adminAuthClient
  const sdk = createAuthClient<AdminSignMaterial>({
    clientType: ClientType.ADMIN_WEB,
    persistence: createAdminSessionPersistence(),
    refreshTransport: {
      // bare refresh：复用 `refreshTokenAPI()`（新 request 管线；`/auth/refresh` 端点策略 refresh:'none'
      // 不会递归、silent；cookie RT 由浏览器自动携带）。失败原样抛（含 40102 + meta.revokeReason）。
      async issueRefresh({ signal }) {
        const { accessToken } = await refreshTokenAPI(signal === undefined ? {} : { signal })
        return { accessToken }
      },
    },
    signMaterial: createAdminSignMaterialProvider(),
    lock: createAdminRefreshLock(),
    // A7：Web Locks 串行 + 同源 BroadcastChannel 共享刷新结果 → 等待锁的标签页不二次 refresh。
    refreshShare: getAdminRefreshShare(),
    clock: { now: () => Date.now() },
    policy: {
      expectedClientType: ClientType.ADMIN_WEB,
      // 桌面壳复用同一份 admin 产物：loopback 把 x-client-type 纠正为 admin-desktop，
      // 服务端签发的 AT `ct` 因此是 admin-desktop；防串端仍只放行 admin 这两个端。
      allowedClientTypes: [ClientType.ADMIN_DESKTOP],
      // admin 的 aesKey 是设备级材料：登录换会话 / 本地清理都不清（旧行为）；40112/40113 显式 invalidate。
      clearSignMaterialOnLogin: false,
      clearSignMaterialOnSessionEnd: false,
    },
  })
  // SDK 只做一次 issue + merge + 版本 / 陈旧守卫 + 单飞；重试 / 失败清态在 request 外壳。
  adminAuthClient = {
    ...sdk,
    refresh: (options = {}) => refreshAdminAuth(sdk, options),
  }
  return adminAuthClient
}

/** 测试用：丢弃单例（下次调用重建）。生产代码不要调用。 */
export function resetAdminAuthClientForTests(): void {
  adminAuthClient = null
  adminRefreshShare?.dispose()
  adminRefreshShare = null
}
