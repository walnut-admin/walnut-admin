import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import type { KeyValueStorage } from '@/utils/storage'
import { isWalnutAdminRootActor, WalnutAdminConstAppTokenKey } from '@walnut/contract'
import { SIGN_V3_SID_PATTERN } from '@walnut/sign-sdk/protocol'
import { clearKeepAlive } from '@/composables/keep-alive'
import { clearExportKey } from '@/utils/export-key'
import { wxStorage } from '@/utils/storage'
import { wxEncryptedStorage } from '@/utils/storage-crypto'
import { emitAuthSessionChange, emitAuthSessionClearing } from './session-events'

/**
 * 登录会话本地存储（AT + sessionKey + 用户名）；ACCESS 键用 contract 常量。
 * 安全口径（AU-12 / W-23）：AT/RT/sessionKey 走 `@/utils/storage-crypto` 的 AES-256-GCM
 * 加密适配层（密钥在独立文件、密文在 wx storage；失败 fail-closed，不写明文）。
 * Round6 起 `sessionKey` **随 ACCESS 记录整体加密持久化**（浏览器式双因子签名需要跨冷启动 /
 * 刷新可用；没有服务端 signKey 可替代）。`exportKey`（客户端加密根）仍是独立内存态。
 * 边界：keyring 与密文同在小程序沙箱（best-effort，不能防同沙箱 / root）。
 * 会话边界清 AT + RT + sessionKey；deviceId / 设备 RSA 登出不清。
 */

export const REMEMBER_USERNAME_KEY = 'WALNUT_MINI_REMEMBER_USERNAME'

/** 服务端 `/system/device/initial` 签发的设备 id（`d1_...`）的本地存储键。 */
export const DEVICE_ID_STORAGE_KEY = 'WALNUT_MINI_DEVICE_ID'

export interface AuthSession {
  accessToken: string
  /**
   * 会话签名根密钥（登录时一次性下发，base64 32B）。随 ACCESS 记录 AES-GCM 加密落盘，
   * 冷启动自动恢复 → 与设备 aesKey 经 HKDF 派生双因子 HMAC key；登出 / 清态即删。
   */
  sessionKey: string
  userName: string
}

/** 可注入的键值存储（单测用内存实现；运行期是 `@/utils/storage` 的 wx 适配层）。 */
export type AuthStorage = KeyValueStorage

const MAX_ACCESS_TOKEN_LENGTH = 64 * 1024
const MAX_SESSION_KEY_LENGTH = 4 * 1024
const MAX_USER_NAME_LENGTH = 512
const MAX_REFRESH_TOKEN_LENGTH = 4 * 1024
const MAX_DEVICE_ID_LENGTH = 512
/** 头部回传 / header 注入的防线：凭据字符串里不允许 CR / LF / NUL。 */
const UNSAFE_CREDENTIAL_CHARS = /[\r\n\0]/

function isSafeCredentialString(value: string, maxLength: number): boolean {
  return value.length <= maxLength && !UNSAFE_CREDENTIAL_CHARS.test(value)
}

function parseAuthSession(value: unknown): AuthSession | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null

  const candidate = value as {
    accessToken?: unknown
    sessionKey?: unknown
    userName?: unknown
  }
  if (
    typeof candidate.accessToken !== 'string' ||
    candidate.accessToken.length === 0 ||
    !isSafeCredentialString(candidate.accessToken, MAX_ACCESS_TOKEN_LENGTH) ||
    typeof candidate.userName !== 'string' ||
    !isSafeCredentialString(candidate.userName, MAX_USER_NAME_LENGTH)
  ) {
    return null
  }

  // sessionKey 随 ACCESS 记录加密落盘（浏览器式双因子签名需要跨冷启动）；缺省 / 空串兼容
  // 旧记录（升级前的旧会话没有持久化 sessionKey → 首笔签名请求前会提示重新登录）。
  const sessionKey = candidate.sessionKey === undefined ? '' : candidate.sessionKey
  if (
    typeof sessionKey !== 'string' ||
    !isSafeCredentialString(sessionKey, MAX_SESSION_KEY_LENGTH)
  ) {
    return null
  }

  return { accessToken: candidate.accessToken, sessionKey, userName: candidate.userName }
}

/**
 * token store：storage 为唯一真源（不做会话 memo；外部清 cache 立即未登录）；只保留
 * 写失败时的内存兜底。sessionKey 与 AT 同记录（加密存储），冷启动可恢复。
 */
export function createAuthTokenStore(storage: AuthStorage) {
  let unsavedSession: AuthSession | null = null

  /** 落盘（由 storage 适配层整体 AES-GCM 加密）的 JSON 形状；sessionKey 同记录保护。 */
  function serialize(session: AuthSession): string {
    return JSON.stringify({
      accessToken: session.accessToken,
      sessionKey: session.sessionKey,
      userName: session.userName,
    })
  }

  function read(): AuthSession | null {
    const key = WalnutAdminConstAppTokenKey.ACCESS
    const raw = storage.getItem(key)
    if (!raw) return null

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      storage.removeItem(key)
      return null
    }

    const session = parseAuthSession(parsed)
    if (!session) {
      // 坏形状 / 脏数据：fail-closed 并清掉，避免后续反复解析或半截态复活。
      storage.removeItem(key)
      return null
    }

    return session
  }

  return {
    get(): AuthSession | null {
      // 写失败时的内存态比 storage 里可能残留的旧会话更新：内存兜底优先。
      if (unsavedSession !== null) return unsavedSession
      return read()
    },

    getAccessToken(): string {
      return this.get()?.accessToken ?? ''
    },

    set(session: AuthSession, options: { replacePersisted?: boolean } = {}): void {
      if (options.replacePersisted === true) {
        // 登录换会话：先清掉旧持久化 AT，写失败退化为内存态时旧会话也不会在重启后复活。
        storage.removeItem(WalnutAdminConstAppTokenKey.ACCESS)
      }

      if (storage.setItem(WalnutAdminConstAppTokenKey.ACCESS, serialize(session))) {
        unsavedSession = null
      } else {
        // 加密写入失败（vault 未就绪 / 配额满 / 宿主只读）：显式清除旧持久化值，
        // 当前会话仅保留在内存兜底；重启后读不到旧账号 / 旧 token。
        storage.removeItem(WalnutAdminConstAppTokenKey.ACCESS)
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
      // 会话加密 key（含 OPAQUE 稳定根 / 存储 KEK）只在内存态：会话边界一起清空并零化。
      clearExportKey()
      storage.removeItem(WalnutAdminConstAppTokenKey.ACCESS)
    },
  }
}

export const authTokenStore = createAuthTokenStore(wxEncryptedStorage)

/**
 * 单个字符串凭证槽：storage 为唯一真源，写失败时退化为内存态（与 AT 的 store 同口径）。
 */
function createStringCredentialSlot(storage: AuthStorage, key: string, maxLength: number) {
  let unsavedValue: string | null = null

  function readStored(): string {
    const raw = storage.getItem(key)
    if (!raw) return ''
    if (!isSafeCredentialString(raw, maxLength)) {
      storage.removeItem(key)
      return ''
    }
    return raw
  }

  function get(): string {
    return unsavedValue ?? readStored()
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

    if (!isSafeCredentialString(value, maxLength)) {
      clear()
      return
    }

    if (storage.setItem(key, value)) {
      unsavedValue = null
    } else {
      // 写失败：清掉旧持久化值，避免重启后旧 RT 复活；本次值仅内存兜底。
      storage.removeItem(key)
      unsavedValue = value
    }
  }

  return { get, set, clear }
}

/**
 * RT jti 与设备 id 的本地存储，**与 AT 分键**（非浏览器端没有 cookie jar）。
 * RT 走加密 storage；deviceId 是设备级身份（非密钥，跨会话复用），可传明文独立存储
 * （登录登记阶段不依赖 vault 预热），只在显式重置设备时清。设备 RSA（`WALNUT_MINI_DEVICE_RSA_KEY`）
 * 单独由 `utils/device-rsa.ts` 管理，不在这里（登出不清）。
 */
export function createAuthCredentialStore(
  storage: AuthStorage,
  deviceIdStorage: AuthStorage = storage,
) {
  const refreshToken = createStringCredentialSlot(
    storage,
    WalnutAdminConstAppTokenKey.REFRESH,
    MAX_REFRESH_TOKEN_LENGTH,
  )
  const deviceId = createStringCredentialSlot(
    deviceIdStorage,
    DEVICE_ID_STORAGE_KEY,
    MAX_DEVICE_ID_LENGTH,
  )
  return {
    getRefreshToken: refreshToken.get,
    setRefreshToken: refreshToken.set,
    clearRefreshToken: refreshToken.clear,
    getDeviceId: deviceId.get,
    setDeviceId: deviceId.set,
    clearDeviceId: deviceId.clear,
  }
}

export type AuthCredentialStore = ReturnType<typeof createAuthCredentialStore>

export const authCredentialStore = createAuthCredentialStore(wxEncryptedStorage, wxStorage)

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

export function getAuthSession(): AuthSession | null {
  return authTokenStore.get()
}

export function getAccessToken(): string {
  return authTokenStore.getAccessToken()
}

/**
 * 当前会话 id（来自 AT payload 的 `sid`；只接受 Sign v3 的 32 位小写 hex）。
 * 未登录 / 旧 token / 解析失败 → null。只做 base64url 解码，不验签（服务端权威）。
 */
export function getCurrentSessionSid(): string | null {
  const accessToken = getAccessToken()
  if (accessToken === '') return null
  const sid = decodeAccessTokenPayload(accessToken)?.sid
  return typeof sid === 'string' && SIGN_V3_SID_PATTERN.test(sid) ? sid : null
}

export function setAuthSession(
  session: AuthSession,
  options: { replacePersisted?: boolean } = {},
): void {
  authTokenStore.set(session, options)
  emitAuthSessionChange('login')
}

/**
 * 只清持久化层里的会话凭据（AT / RT），不动内存兜底、不广播登出。
 * vault 不可用 / 轮换写前失败时用于保证「重启后旧会话不可读」。
 */
export function clearPersistedAuthCredentials(): void {
  wxEncryptedStorage.removeItem(WalnutAdminConstAppTokenKey.ACCESS)
  wxEncryptedStorage.removeItem(WalnutAdminConstAppTokenKey.REFRESH)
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

/** AT 里的角色 / 授权版本快照（只用于判断刷新事件是 `refresh` 还是 `role-change`）。 */
export function roleSignatureFromToken(accessToken: string): string {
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
 * 会话边界：清 AT（含 sessionKey）+ RT 与 keep-alive 缓存（页面缓存里有
 * 身份数据）；40102 后不能拿已撤销 jti 反复刷新。deviceId 与设备 RSA 是设备身份，跨会话
 * 复用，**不在这里清**（`utils/device-rsa.ts` 独立生命周期）。
 */
export function clearAuthSession(): void {
  // 会话 P-256 封存槽：清 AT 之前先广播旧 sid（会话密钥监听方清本地记录；与 AT/RT 分键）。
  emitAuthSessionClearing(getCurrentSessionSid())
  clearKeepAlive()
  authTokenStore.clear()
  authCredentialStore.clearRefreshToken()
  emitAuthSessionChange('logout')
}

/** 「记住我」只存用户名（不存密码）；登出时保留，方便下次登录。 */
export function getRememberedUserName(): string {
  return wxStorage.getItem(REMEMBER_USERNAME_KEY) ?? ''
}

export function setRememberedUserName(userName: string): void {
  if (userName && isSafeCredentialString(userName, MAX_USER_NAME_LENGTH)) {
    wxStorage.setItem(REMEMBER_USERNAME_KEY, userName)
  } else {
    wxStorage.removeItem(REMEMBER_USERNAME_KEY)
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
