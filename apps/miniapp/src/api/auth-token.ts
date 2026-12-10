import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import { WalnutAdminConstAppTokenKey } from '@walnut/contract'
import { clearKeepAlive } from '@/composables/keep-alive'

/**
 * 登录会话的本地存储（access token + sessionKey + 用户名）。
 *
 * 键用 contract 的 `WalnutAdminConstAppTokenKey.ACCESS`（与 admin 的
 * `WALNUT_ACCESS_TOKEN` 同一 wire 语义）；值是本端自己的 JSON 包（多存了 sessionKey
 * 与 userName，方便 profile 展示与后续签名链）。**不存密码**：记住我只存用户名。
 *
 * 刷新令牌不在这里：server 把 `RT_JTI` 放在 **HttpOnly cookie**（`Set-Cookie`），
 * 不是响应体字段。小程序没有浏览器 cookie jar，需要单独做 cookie 捕获 / 回放
 * （本次未实现，见登录报告的阻塞项）。
 */

export const REMEMBER_USERNAME_KEY = 'WALNUT_MINI_REMEMBER_USERNAME'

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
 * 在**不经过本模块**的情况下清掉 storage；若内存里还留着一份旧会话，`getAccessToken()`
 * 会让路由守卫误判为已登录，用户就能在主包页面继续看到主体内容（历史 bug：退出登录后
 * 仍能回到首页）。空值同样不能缓存：e2e 在运行期 `setStorageSync` 种 token 会被旧空值骗过。
 *
 * 唯一保留的内存态是**写入失败兜底**（`wx.setStorageSync` 配额满 / 隐私模式）：此时
 * 持久层本来就没有 token，外部清态也无从谈起，当前会话仍要能用它发请求；下一次
 * `set` / `clear` 即失效。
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

export function getAuthSession(): AuthSession | null {
  return authTokenStore.get()
}

export function getAccessToken(): string {
  return authTokenStore.getAccessToken()
}

export function setAuthSession(session: AuthSession): void {
  authTokenStore.set(session)
}

export function updateAccessToken(accessToken: string): void {
  authTokenStore.updateAccessToken(accessToken)
}

/**
 * 会话边界：清 token 的同时清 keep-alive 缓存。
 *
 * 页面缓存里有身份相关的数据（`profile:auth-session`），只在「退出登录」那一条路径清会漏掉
 * 40102 / 刷新失败 / 外部清 storage 后的重新登录 —— 下一个账号会读到上一个账号的缓存。
 * keep-alive 是进程内缓存，清空成本可以忽略；所有清会话的入口都走这里。
 */
export function clearAuthSession(): void {
  clearKeepAlive()
  authTokenStore.clear()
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
 * 解码。`atob` 在微信 DevTools 的 Web Runtime 里由 `@wevu/web-apis` 注入（实测可用）。
 */
export function decodeAccessTokenPayload(token: string): IWalnutAdminAccessTokenPayload | null {
  const segments = token.split('.')
  if (segments.length < 2) return null

  const payloadSegment = segments[1]
  if (!payloadSegment) return null

  const base64 = payloadSegment.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')

  try {
    // `atob` / `TextDecoder` 由 `@wevu/web-apis` 的 Web Runtime 在构建期注入（D6），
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
