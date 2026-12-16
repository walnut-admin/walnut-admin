import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import { isWalnutAdminRootActor, WalnutAdminConstAppTokenKey } from '@walnut/contract'
import { clearKeepAlive } from '@/composables/keep-alive'
import { emitAuthSessionChange } from './session-events'

/**
 * 登录会话的本地存储（access token + sessionKey + 用户名）。
 *
 * 键用 contract 的 `ACCESS`（与 admin 的 `WALNUT_ACCESS_TOKEN` 同一 wire 语义）；值是本端
 * 自己的 JSON 包（多存 sessionKey / userName）。**不存密码**：记住我只存用户名。
 *
 * RT 与设备 id 走 `createAuthCredentialStore`（独立键）：非浏览器端的 jti 在登录 / 刷新
 * 响应体，必须自己存并在 `x-refresh-token` / `x-device-id` 里回传。
 */

export const REMEMBER_USERNAME_KEY = 'WALNUT_MINI_REMEMBER_USERNAME'

/** 服务端 `/system/device/initial` 签发的设备 id（`d1_...`）的本地存储键。 */
export const DEVICE_ID_STORAGE_KEY = 'WALNUT_MINI_DEVICE_ID'

/**
 * 小程序 per-session 签名密钥（signKey + keyId + 过期时间）的本地存储键。
 *
 * 与 AT / RT **分键**：signKey 绑定「用户 + 设备 + 会话」，登出 / 踢人 / 换绑后必须
 * 一起失效；单独一个键才能在不碰 AT/RT 的情况下按 40112 精确重签。
 */
export const SIGN_KEY_STORAGE_KEY = 'WALNUT_MINI_SIGN_KEY'

export interface AuthSession {
  accessToken: string
  sessionKey: string
  userName: string
}

/** 可注入的键值存储（单测用内存实现；运行期是 wx storage 包装）。 */
export interface AuthStorage {
  getItem: (key: string) => string | null
  /** 返回是否真正写入持久层：`false` 时会话退化为内存态（见 createAuthTokenStore）。 */
  setItem: (key: string, value: string) => boolean
  removeItem: (key: string) => void
}

function createWxStorage(): AuthStorage {
  return {
    getItem(key) {
      try {
        const value: unknown = wx.getStorageSync(key)
        return typeof value === 'string' && value.length > 0 ? value : null
      } catch {
        return null
      }
    },
    setItem(key, value) {
      try {
        wx.setStorageSync(key, value)
        return true
      } catch {
        // 配额满 / 隐私模式：本次会话靠 store 的内存兜底（不阻断当前请求）。
        return false
      }
    },
    removeItem(key) {
      try {
        wx.removeStorageSync(key)
      } catch {
        // 同上。
      }
    },
  }
}

function isAuthSession(value: unknown): value is AuthSession {
  if (value === null || typeof value !== 'object') return false
  const candidate = value as Partial<AuthSession>
  return (
    typeof candidate.accessToken === 'string' &&
    candidate.accessToken.length > 0 &&
    typeof candidate.sessionKey === 'string' &&
    typeof candidate.userName === 'string'
  )
}

/**
 * 造一个 token store。**storage 是唯一真源**：`get()` 每次都读 storage，不做模块级
 * 会话缓存 —— 详见下方「为什么不能缓存」。
 *
 * 为什么不能缓存已读到的会话：退出登录 / 40102 清态 / 开发者工具「清除缓存」都可能
 */
export function createAuthTokenStore(storage: AuthStorage) {
  let unsavedSession: AuthSession | null = null

  function read(): AuthSession | null {
    const raw = storage.getItem(WalnutAdminConstAppTokenKey.ACCESS)
    if (!raw) return null

    try {
      const parsed: unknown = JSON.parse(raw)
      return isAuthSession(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  return {
    get(): AuthSession | null {
      return read() ?? unsavedSession
    },

    getAccessToken(): string {
      return this.get()?.accessToken ?? ''
    },

    set(session: AuthSession): void {
      if (storage.setItem(WalnutAdminConstAppTokenKey.ACCESS, JSON.stringify(session))) {
        unsavedSession = null
      } else {
        unsavedSession = session
      }
    },

    /** refresh 只换 AT：sessionKey / userName 保持原值。 */
    updateAccessToken(accessToken: string): void {
      const current = this.get()
      if (!current) return
      this.set({ ...current, accessToken })
    },

    clear(): void {
      unsavedSession = null
      storage.removeItem(WalnutAdminConstAppTokenKey.ACCESS)
    },
  }
}

export const authTokenStore = createAuthTokenStore(createWxStorage())

/**
 * 单个字符串凭证槽：storage 为唯一真源，写失败时退化为内存态（与 AT 的 store 同口径）。
 */
function createStringCredentialSlot(storage: AuthStorage, key: string) {
  let unsavedValue: string | null = null

  function get(): string {
    return storage.getItem(key) ?? unsavedValue ?? ''
  }

  function clear(): void {
    unsavedValue = null
    storage.removeItem(key)
  }

  function set(value: string): void {
    if (!value) {
      clear()
      return
    }

    if (storage.setItem(key, value)) unsavedValue = null
    else unsavedValue = value
  }

  return { get, set, clear }
}

/** 小程序 per-session 签名凭据（服务端登录/重发端点签发，客户端只做存储与过期判断）。 */
export interface SignCredentials {
  /** hex(authSessionKeyHash)，HMAC-SHA256 的 key */
  signKey: string
  /** `X-Sign-Key-Id` */
  signKeyId: string
  /** epoch 毫秒 */
  expiresAt: number
}

function isSignCredentials(value: unknown): value is SignCredentials {
  if (value === null || typeof value !== 'object') return false
  const candidate = value as Partial<SignCredentials>
  return (
    typeof candidate.signKey === 'string' &&
    candidate.signKey.length > 0 &&
    typeof candidate.signKeyId === 'string' &&
    candidate.signKeyId.length > 0 &&
    typeof candidate.expiresAt === 'number' &&
    Number.isFinite(candidate.expiresAt)
  )
}

/**
 * 结构化凭证槽（JSON 包）：storage 为唯一真源，写失败退化为内存态。
 * 坏 JSON / 缺字段一律视为「没有签名凭据」（下一次业务请求会重新签发）。
 */
function createSignCredentialSlot(storage: AuthStorage, key: string) {
  let unsavedValue: SignCredentials | null = null

  function get(): SignCredentials | null {
    const raw = storage.getItem(key)
    if (!raw) return unsavedValue

    try {
      const parsed: unknown = JSON.parse(raw)
      return isSignCredentials(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  function clear(): void {
    unsavedValue = null
    storage.removeItem(key)
  }

  function set(credentials: SignCredentials): void {
    if (storage.setItem(key, JSON.stringify(credentials))) unsavedValue = null
    else unsavedValue = credentials
  }

  return { get, set, clear }
}

/**
 * RT jti 与设备 id 的本地存储，**与 AT 分键**（非浏览器端没有 cookie jar）。
 * 微信没有 OS 级 keychain，安全下限是：不落口令、与 AT 分键、会话终态一并清 RT；
 * deviceId 是设备级身份，跨会话复用，只在显式重置设备时清。
 */
export function createAuthCredentialStore(storage: AuthStorage) {
  const refreshToken = createStringCredentialSlot(storage, WalnutAdminConstAppTokenKey.REFRESH)
  const deviceId = createStringCredentialSlot(storage, DEVICE_ID_STORAGE_KEY)
  const signKey = createSignCredentialSlot(storage, SIGN_KEY_STORAGE_KEY)

  return {
    getRefreshToken: refreshToken.get,
    setRefreshToken: refreshToken.set,
    clearRefreshToken: refreshToken.clear,
    getDeviceId: deviceId.get,
    setDeviceId: deviceId.set,
    clearDeviceId: deviceId.clear,
    getSignCredentials: signKey.get,
    setSignCredentials: signKey.set,
    clearSignCredentials: signKey.clear,
  }
}

export type AuthCredentialStore = ReturnType<typeof createAuthCredentialStore>

export const authCredentialStore = createAuthCredentialStore(createWxStorage())

export function getRefreshToken(): string {
  return authCredentialStore.getRefreshToken()
}

export function setRefreshToken(refreshToken: string): void {
  authCredentialStore.setRefreshToken(refreshToken)
}

export function clearRefreshToken(): void {
  authCredentialStore.clearRefreshToken()
}

export function getDeviceId(): string {
  return authCredentialStore.getDeviceId()
}

export function setDeviceId(deviceId: string): void {
  authCredentialStore.setDeviceId(deviceId)
}

export function clearDeviceId(): void {
  authCredentialStore.clearDeviceId()
}

/** 登录 / 重发端点签发的签名凭据（未登录或尚未签发时返回 null）。 */
export function getSignCredentials(): SignCredentials | null {
  return authCredentialStore.getSignCredentials()
}

export function setSignCredentials(credentials: SignCredentials): void {
  authCredentialStore.setSignCredentials(credentials)
}

export function clearSignCredentials(): void {
  authCredentialStore.clearSignCredentials()
}

export function getAuthSession(): AuthSession | null {
  return authTokenStore.get()
}

export function getAccessToken(): string {
  return authTokenStore.getAccessToken()
}

export function setAuthSession(session: AuthSession): void {
  authTokenStore.set(session)
  emitAuthSessionChange('login')
}

export function updateAccessToken(accessToken: string): void {
  const current = authTokenStore.get()
  if (!current) return

  const previousRole = roleSignatureFromToken(current.accessToken)
  authTokenStore.updateAccessToken(accessToken)
  const nextRole = roleSignatureFromToken(accessToken)
  // 刷新可能顺带更新角色 / 授权版本（roleNames / currentRole / av）；导航投影据此重拉权限。
  emitAuthSessionChange(previousRole !== nextRole ? 'role-change' : 'refresh')
}

function roleSignatureFromToken(accessToken: string): string {
  const payload = decodeAccessTokenPayload(accessToken)
  if (!payload) return ''
  return [
    payload.realm ?? '',
    payload.roleMode ?? '',
    payload.currentRole ?? '',
    payload.currentRoleName ?? '',
    (payload.roleNames ?? []).join(','),
    String(payload.av ?? ''),
  ].join('|')
}

/**
 * 从服务端签发的 AT payload 推导 root 身份（不从 granted 权限串的 `*` 推断）。
 * 语义同 `@walnut/contract` 的 `isWalnutAdminRootActor`：COMBINE 看 `roleNames` 是否含
 * root，SWITCH 只看 `currentRoleName`；刷新 / 登出后重新读当前 AT 即最新身份。
 */
export function isRootAccessToken(accessToken: string): boolean {
  const payload = decodeAccessTokenPayload(accessToken)
  if (!payload) return false

  const roleNames = Array.isArray(payload.roleNames)
    ? payload.roleNames.filter((name): name is string => typeof name === 'string')
    : []
  const currentRoleName = typeof payload.currentRoleName === 'string' ? payload.currentRoleName : ''

  return isWalnutAdminRootActor(payload.roleMode, roleNames, currentRoleName)
}

/** 当前会话是否为 root（storage 唯一真源，每次读当前 AT；登出 / 刷新后自动反映）。 */
export function isCurrentSessionRoot(): boolean {
  return isRootAccessToken(getAccessToken())
}

/**
 * 会话边界：清 AT + RT + signKey 与 keep-alive 缓存（页面缓存里有身份数据）。
 * RT / signKey 都属于会话，必须一起清，否则 40102 后还会拿已撤销的 jti 反复刷新，
 * 或拿已撤销的 signKey 继续签名；deviceId 是设备身份，跨会话复用，不在这里清。
 */
export function clearAuthSession(): void {
  clearKeepAlive()
  authTokenStore.clear()
  authCredentialStore.clearRefreshToken()
  authCredentialStore.clearSignCredentials()
  emitAuthSessionChange('logout')
}

/** 「记住我」只存用户名（不存密码）；登出时保留，方便下次登录。 */
export function getRememberedUserName(): string {
  try {
    const value: unknown = wx.getStorageSync(REMEMBER_USERNAME_KEY)
    return typeof value === 'string' ? value : ''
  } catch {
    return ''
  }
}

export function setRememberedUserName(userName: string): void {
  try {
    if (userName) wx.setStorageSync(REMEMBER_USERNAME_KEY, userName)
    else wx.removeStorageSync(REMEMBER_USERNAME_KEY)
  } catch {
    // 忽略：记住我失败不影响本次登录。
  }
}

/**
 * 解出 JWT 的 payload（只做 base64url 解码，不验签 —— 验签在服务端；这里只用于展示
 * 用户名 / 判断过期提示）。解析失败返回 `null`，绝不抛。
 *
 * 不使用 `atob` 直接拼字符串：payload 里的 userName 可能是中文，必须先转字节再按 UTF-8
 */
export function decodeAccessTokenPayload(token: string): IWalnutAdminAccessTokenPayload | null {
  const segments = token.split('.')
  if (segments.length < 2) return null

  const payloadSegment = segments[1]
  if (!payloadSegment) return null

  const base64 = payloadSegment.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')

  try {
    // `atob` / `TextDecoder` 由 `@wevu/web-apis` 的 Web Runtime 在构建期注入，
    // 但 miniprogram-api-typings 没有这两个全局的声明，按可选全局读取。
    const runtime = globalThis as {
      atob?: (data: string) => string
      TextDecoder?: new () => { decode: (input: Uint8Array) => string }
    }
    if (!runtime.atob || !runtime.TextDecoder) return null

    const binary = runtime.atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }

    const json = new runtime.TextDecoder().decode(bytes)
    const parsed: unknown = JSON.parse(json)
    if (parsed === null || typeof parsed !== 'object') return null

    return parsed as IWalnutAdminAccessTokenPayload
  } catch {
    return null
  }
}
