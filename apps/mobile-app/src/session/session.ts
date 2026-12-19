import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { KeyValueStorage } from './storage'
import { AuthSessionError } from '@walnut/auth-sdk'
import { Realm } from '@walnut/contract'
import { generateExportKey } from '@walnut/sign-sdk'
import { getMobileAuthClientForStore } from './auth-client'
import { MobileSessionError } from './errors'
import { decodeAccessTokenPayload } from './jwt'

export { MobileSessionError } from './errors'
export type { MobileSessionErrorCode } from './errors'

/** 会话整体（AT/RT/sessionKey/userName 一起落盘，避免半截态）。 */
export interface StoredAuthSession {
  accessToken: string
  /** body RT（jti）；非浏览器端没有 cookie jar */
  refreshToken: string
  /** 会话签名根密钥：登录时一次性下发，刷新不会重发 */
  sessionKey: string
  userName: string
}

/** per-session native 签名凭据（服务端 signKey 端点签发）。 */
export interface SignCredentials {
  /** hex(authSessionKeyHash)，HMAC-SHA256 的 key（utf8 串） */
  signKey: string
  signKeyId: string
  /** epoch 毫秒 */
  expiresAt: number
}

export interface AuthTokenResponseLike {
  accessToken?: string
  refreshToken?: string
  sessionKey?: string
  clientType?: string
}

/**
 * 登录 / 刷新响应的载体一致性：只校验 clientType=mobile-app。
 * realm 由服务端按账号签发，客户端不写死（同一安装包可承载 admin / app）。
 */
export interface ExpectedSessionIdentity {
  clientType: IWalnutAdminClientType
}

export const SESSION_STORAGE_KEYS = {
  SESSION: 'WALNUT_MOBILE_APP_SESSION',
  DEVICE_ID: 'WALNUT_MOBILE_APP_DEVICE_ID',
  SIGN_CREDENTIALS: 'WALNUT_MOBILE_APP_SIGN_KEY',
  /**
   * 客户端加密根 `exportKey`（64B base64url；与 AT/RT/sessionKey 分键；进安全存储）。
   * 登录时确定（OPAQUE 用 finishOpaqueLogin().exportKey；其他登录本地 CSPRNG 生成）；
   * refresh / MFA 保留原值；登出 / 清会话即删。
   */
  EXPORT_KEY: 'WALNUT_MOBILE_APP_EXPORT_KEY',
  FINGERPRINT: 'WALNUT_MOBILE_APP_FINGERPRINT',
} as const

/** 距过期不足 1 分钟就提前重签：避免请求在途跨过 expiresAt 被 40112。 */
export const SIGN_KEY_EXPIRY_SKEW_MS = 60_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isStoredAuthSession(value: unknown): value is StoredAuthSession {
  if (!isRecord(value)) return false

  return (
    typeof value.accessToken === 'string' &&
    value.accessToken.length > 0 &&
    typeof value.refreshToken === 'string' &&
    typeof value.sessionKey === 'string' &&
    typeof value.userName === 'string'
  )
}

function isSignCredentials(value: unknown): value is SignCredentials {
  if (!isRecord(value)) return false

  return (
    typeof value.signKey === 'string' &&
    value.signKey.length > 0 &&
    typeof value.signKeyId === 'string' &&
    value.signKeyId.length > 0 &&
    typeof value.expiresAt === 'number' &&
    Number.isFinite(value.expiresAt)
  )
}

function randomHex(byteLength: number): string {
  const cryptoApi = globalThis.crypto
  const bytes = new Uint8Array(byteLength)

  if (cryptoApi !== undefined && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes)
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256)
    }
  }

  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function isSignCredentialsUsable(
  credentials: SignCredentials | null,
  now = Date.now(),
): boolean {
  return credentials !== null && credentials.expiresAt > now + SIGN_KEY_EXPIRY_SKEW_MS
}

/**
 * 会话 / 设备 / 签名凭据的统一存储。正常情况下 storage 是唯一真源（每次读取都走存储，
 * 不做模块级缓存）；写失败时当前进程优先用内存态，避免「刚登录就不能用」。
 */
export function createSessionStore(storage: KeyValueStorage) {
  let unsavedSession: StoredAuthSession | null = null
  let unsavedExportKey: string | null = null
  let unsavedSignCredentials: SignCredentials | null = null
  let unsavedDeviceId: string | null = null
  let unsavedFingerprint: string | null = null
  const sessionListeners = new Set<() => void>()

  /** 只通知「会话出现 / 消失」的订阅者（app-lock 门禁用）；不暴露 session 内容。 */
  function notifySessionChange(): void {
    for (const listener of Array.from(sessionListeners)) {
      listener()
    }
  }

  function readJson(key: string): unknown {
    const raw = storage.getItem(key)
    if (!raw) return null

    try {
      return JSON.parse(raw) as unknown
    } catch {
      return null
    }
  }

  function getSession(): StoredAuthSession | null {
    if (unsavedSession !== null) {
      return unsavedSession
    }

    const parsed = readJson(SESSION_STORAGE_KEYS.SESSION)
    return isStoredAuthSession(parsed) ? parsed : null
  }

  function setSession(session: StoredAuthSession): void {
    const persisted = storage.setItem(SESSION_STORAGE_KEYS.SESSION, JSON.stringify(session))
    unsavedSession = persisted ? null : session
    notifySessionChange()
  }

  function clearSession(): void {
    unsavedSession = null
    unsavedExportKey = null
    storage.removeItem(SESSION_STORAGE_KEYS.SESSION)
    storage.removeItem(SESSION_STORAGE_KEYS.EXPORT_KEY)
    notifySessionChange()
  }

  /** 会话加密 key（base64url）；未登录 / 旧响应 / 已清理时为空串。只从安全存储 / 内存读。 */
  function getExportKey(): string {
    if (unsavedExportKey !== null) {
      return unsavedExportKey
    }
    const raw = storage.getItem(SESSION_STORAGE_KEYS.EXPORT_KEY)
    return raw && raw.length > 0 ? raw : ''
  }

  /** 登录时写入会话加密 key（空值 = 清除）；不参与会话存在性判断（仍以 SESSION 为准）。 */
  function setExportKey(value: string): void {
    if (!value) {
      unsavedExportKey = null
      storage.removeItem(SESSION_STORAGE_KEYS.EXPORT_KEY)
      return
    }
    const persisted = storage.setItem(SESSION_STORAGE_KEYS.EXPORT_KEY, value)
    unsavedExportKey = persisted ? null : value
  }

  function getDeviceId(): string {
    if (unsavedDeviceId !== null) {
      return unsavedDeviceId
    }

    const raw = storage.getItem(SESSION_STORAGE_KEYS.DEVICE_ID)
    return raw && raw.length > 0 ? raw : ''
  }

  function setDeviceId(deviceId: string): void {
    if (!deviceId) {
      unsavedDeviceId = null
      storage.removeItem(SESSION_STORAGE_KEYS.DEVICE_ID)
      return
    }

    const persisted = storage.setItem(SESSION_STORAGE_KEYS.DEVICE_ID, deviceId)
    unsavedDeviceId = persisted ? null : deviceId
  }

  function getSignCredentials(): SignCredentials | null {
    if (unsavedSignCredentials !== null) {
      return unsavedSignCredentials
    }

    const parsed = readJson(SESSION_STORAGE_KEYS.SIGN_CREDENTIALS)
    return isSignCredentials(parsed) ? parsed : null
  }

  function setSignCredentials(credentials: SignCredentials): void {
    const persisted = storage.setItem(
      SESSION_STORAGE_KEYS.SIGN_CREDENTIALS,
      JSON.stringify(credentials),
    )
    unsavedSignCredentials = persisted ? null : credentials
  }

  function clearSignCredentials(): void {
    unsavedSignCredentials = null
    storage.removeItem(SESSION_STORAGE_KEYS.SIGN_CREDENTIALS)
  }

  function getFingerprint(): string {
    if (unsavedFingerprint !== null) {
      return unsavedFingerprint
    }

    const existing = storage.getItem(SESSION_STORAGE_KEYS.FINGERPRINT)
    if (existing && existing.length > 0) {
      return existing
    }

    const generated = randomHex(16)
    const persisted = storage.setItem(SESSION_STORAGE_KEYS.FINGERPRINT, generated)
    unsavedFingerprint = persisted ? null : generated
    return generated
  }

  return {
    getSession,
    setSession,
    clearSession,
    getExportKey,
    setExportKey,
    getDeviceId,
    setDeviceId,
    getSignCredentials,
    setSignCredentials,
    clearSignCredentials,
    getFingerprint,
    /** 会话边界：清 AT/RT/sessionKey + signKey；deviceId / fingerprint 是设备级身份，保留。 */
    clearAuthSession(): void {
      clearSession()
      clearSignCredentials()
    },
    hasSession(): boolean {
      return getSession() !== null
    },
    /** 等待底层异步存储（安全存储）把排队中的写落盘；同步实现为 no-op。 */
    async flush(): Promise<void> {
      await storage.flush?.()
    },
    /**
     * 订阅会话出现 / 消失（不暴露内容）。app-lock 用它感知「登出 / 401 清态 / 新登录」；
     * 回调可能在一次 `applyAuthResponse(login)` 中先收到 false（清旧会话）再收到 true（写新会话）。
     */
    subscribe(listener: () => void): () => void {
      sessionListeners.add(listener)
      return () => {
        sessionListeners.delete(listener)
      }
    },
  }
}

export type SessionStore = ReturnType<typeof createSessionStore>

/**
 * 校验登录 / 刷新响应并落盘：由 `@walnut/auth-sdk` 的 `commitAuthResponse` 提交（校验 / 合并 /
 * login 清旧会话 / `requireRefreshToken` / `requireSessionKey` / 写安全存储 + `await flush` + 回读 +
 * `version++`）。SDK 的 `AuthSessionError` 归一为本端 `MobileSessionError`，既有异常分支不变。
 */
export async function applyAuthResponse(
  store: SessionStore,
  payload: AuthTokenResponseLike,
  expected: ExpectedSessionIdentity,
  options: {
    requireRefreshToken?: boolean
    requireSessionKey?: boolean
    mode?: 'login' | 'refresh'
    /**
     * OPAQUE 登录：客户端 `finishOpaqueLogin().exportKey`（client-only，不经服务端）。
     * 其他登录方式不传 → 登录成功后本地 CSPRNG 生成；两种来源写入同一 exportKey 槽。
     */
    exportKey?: string
  } = {},
): Promise<StoredAuthSession> {
  const client = getMobileAuthClientForStore(store, expected.clientType)
  try {
    await client.commitAuthResponse(payload, {
      mode: options.mode ?? 'refresh',
      clientType: expected.clientType,
      ...(options.requireRefreshToken === undefined
        ? {}
        : { requireRefreshToken: options.requireRefreshToken }),
      ...(options.requireSessionKey === undefined
        ? {}
        : { requireSessionKey: options.requireSessionKey }),
    })
  } catch (error) {
    if (error instanceof AuthSessionError) {
      throw new MobileSessionError(error.code, error.message)
    }
    throw error
  }

  const session = store.getSession()
  if (session === null) {
    throw new MobileSessionError(
      'INVALID_TOKEN_PAYLOAD',
      'login/refresh response could not be persisted to secure storage',
    )
  }

  // 客户端加密根 exportKey（与签名 sessionKey 分离）：只存安全存储 / 内存，不进日志。
  // 登录：OPAQUE 传 options.exportKey；其他登录未传 → 本地 CSPRNG 生成 64B（同一路径、不发送服务端）。
  // refresh / rotate：不重新生成 → 保留当前值（不重发）。
  if ((options.mode ?? 'refresh') === 'login') {
    store.setExportKey(options.exportKey ?? generateExportKey())
  }

  return session
}

/**
 * 登录 / MFA 轮换的 commit 失败收口：走 SDK `clearSession`（而非直接 `store.clearAuthSession()`），
 * 保证 version 递增、step-up 清空、signKey 经协调器清理、`session:cleared` 事件与 onCleared 回调一致。
 * 旧行为是 fail-closed 清掉半截会话；这里保留 fail-closed，但不再绕过 SDK。
 */
export async function clearMobileSessionAfterCommitFailure(
  store: SessionStore,
  expected: ExpectedSessionIdentity,
  error: unknown,
): Promise<void> {
  const reason =
    error instanceof MobileSessionError && error.code === 'CLIENT_MISMATCH'
      ? 'client-mismatch'
      : 'refresh-expired'
  await getMobileAuthClientForStore(store, expected.clientType).clearSession(reason)
}

/** 本地已存 AT 的载体一致性（启动恢复时先判，避免拿着串端 AT 继续请求）。 */
export function isStoredSessionForIdentity(
  session: StoredAuthSession,
  expected: ExpectedSessionIdentity,
): boolean {
  const decoded = decodeAccessTokenPayload(session.accessToken)
  if (decoded === null) {
    // 解不出 payload 时交给服务端：40101/40121 会触发刷新或清态。
    return true
  }

  return decoded.ct === undefined || decoded.ct === expected.clientType
}

/**
 * 从 AT 解出会话 realm（账号域）。缺 realm / 解析失败返回 null —— 调用方按
 * 「没有管理员能力」处理，不根据 clientType 或构建形态猜 realm。
 */
export function getSessionRealm(session: StoredAuthSession | null): IWalnutAdminRealm | null {
  if (session === null) {
    return null
  }

  const decoded = decodeAccessTokenPayload(session.accessToken)
  if (decoded?.realm === Realm.ADMIN || decoded?.realm === Realm.APP) {
    return decoded.realm
  }

  return null
}

export function getCurrentSessionRealm(store: SessionStore): IWalnutAdminRealm | null {
  return getSessionRealm(store.getSession())
}

/** MFA / 管理员口令等管理员能力只对 admin realm 会话开放。 */
export function canUseAdminCapabilities(realm: IWalnutAdminRealm | null): boolean {
  return realm === Realm.ADMIN
}

/** 扫码确认是登录后双域能力（admin / app 会话均可；服务端按票目标域校验同域）。 */
export function canUseQrConfirm(realm: IWalnutAdminRealm | null): boolean {
  return realm === Realm.ADMIN || realm === Realm.APP
}

export function isAdminRealmSession(store: SessionStore): boolean {
  return canUseAdminCapabilities(getCurrentSessionRealm(store))
}
