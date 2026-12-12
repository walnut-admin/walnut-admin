import { createSessionStore } from '@/session/session'
import { createBrowserStorage } from '@/session/storage'
import { createFetchHttpClient } from './fetch-client'

/**
 * app 级 HTTP / 会话单例。
 *
 * 所有 API 模块与页面共享同一个 store：登录页写入的 AT/RT/signKey 必须被后续请求
 * 立即看到；登录页只导入 device / OTP API，不直接持有 token。
 */
export const sessionStore = createSessionStore(createBrowserStorage())

export const http = createFetchHttpClient({
  baseURL: import.meta.env.VITE_API_BASE_URL,
  sessionStore,
})
