import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { KeyValueStorage } from './storage'
import { Realm } from '@walnut/contract'
import { decodeAccessTokenPayload } from './jwt'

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

export type MobileSessionErrorCode =
  | 'CLIENT_MISMATCH'
  | 'INVALID_TOKEN_PAYLOAD'
  | 'MISSING_REFRESH_TOKEN'

export class MobileSessionError extends Error {
  readonly code: MobileSessionErrorCode

  constructor(code: MobileSessionErrorCode, message: string) {
    super(message)
    this.name = 'MobileSessionError'
    this.code = code
  }
}

export const SESSION_STORAGE_KEYS = {
  SESSION: 'WALNUT_MOBILE_APP_SESSION',
  DEVICE_ID: 'WALNUT_MOBILE_APP_DEVICE_ID',
  SIGN_CREDENTIALS: 'WALNUT_MOBILE_APP_SIGN_KEY',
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
    storage.removeItem(SESSION_STORAGE_KEYS.SESSION)
    notifySessionChange()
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
 * 校验登录 / 刷新响应的端一致性并落盘。
 * `login`：旧 RT / sessionKey / userName / signKey 一律不继承，写前清旧会话；
 * `refresh`（缺省）：缺 sessionKey 沿用旧值，RT 出现时轮换。
 */
export function applyAuthResponse(
  store: SessionStore,
  payload: AuthTokenResponseLike,
  expected: ExpectedSessionIdentity,
  options: {
    requireRefreshToken?: boolean
    requireSessionKey?: boolean
    mode?: 'login' | 'refresh'
  } = {},
): StoredAuthSession {
  const accessToken = typeof payload.accessToken === 'string' ? payload.accessToken : ''
  if (!accessToken) {
    throw new MobileSessionError(
      'INVALID_TOKEN_PAYLOAD',
      'login/refresh response is missing accessToken',
    )
  }

  if (payload.clientType !== undefined && payload.clientType !== expected.clientType) {
    throw new MobileSessionError(
      'CLIENT_MISMATCH',
      `${expected.clientType} client received a ${payload.clientType} token payload`,
    )
  }

  const decoded = decodeAccessTokenPayload(accessToken)
  if (decoded !== null) {
    if (decoded.ct !== undefined && decoded.ct !== expected.clientType) {
      throw new MobileSessionError(
        'CLIENT_MISMATCH',
        `${expected.clientType} client received an AT for ${decoded.ct}`,
      )
    }
  }

  const mode = options.mode ?? 'refresh'
  // login 是「换会话」：旧值一律不参与合并，避免新账号继承旧 RT / sessionKey。
  const current = mode === 'login' ? null : store.getSession()
  const refreshToken =
    payload.refreshToken && payload.refreshToken.length > 0
      ? payload.refreshToken
      : (current?.refreshToken ?? '')

  if ((options.requireRefreshToken ?? false) && refreshToken === '') {
    throw new MobileSessionError(
      'MISSING_REFRESH_TOKEN',
      'login response is missing refreshToken (non-browser clients must persist it)',
    )
  }

  const sessionKey =
    payload.sessionKey && payload.sessionKey.length > 0
      ? payload.sessionKey
      : (current?.sessionKey ?? '')

  if ((options.requireSessionKey ?? false) && sessionKey === '') {
    throw new MobileSessionError('INVALID_TOKEN_PAYLOAD', 'login response is missing sessionKey')
  }

  const session: StoredAuthSession = {
    accessToken,
    refreshToken,
    sessionKey,
    userName: decoded?.userName ?? current?.userName ?? '',
  }

  if (mode === 'login') {
    // 写前清旧会话：旧 RT/sessionKey/signKey 不能与新账号并存。
    store.clearAuthSession()
  }

  store.setSession(session)
  return session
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
