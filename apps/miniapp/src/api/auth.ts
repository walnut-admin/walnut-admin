import { AuthRoutes } from '@walnut/contract'
import { httpClient } from '@/http/axios-client'
import { clearAuthSession } from './auth-token'

/**
 * 登出（app realm）。
 *
 * 本端通过 `x-refresh-token` 回传已存的 jti 撤服务端 RT 行；服务端失败（网络 / 端策略）
 * 不阻断本地清态，避免「点了退出还带着过期 AT 继续请求」。登录方式（OTP / 基础 openid）
 * 分别在 `api/otp.ts` / `api/wechat.ts`；OPAQUE 登录已移除（小程序无标准 WebAssembly）。
 */

export function signoutAPI() {
  return httpClient.post<boolean>({ url: AuthRoutes.SIGNOUT })
}

export async function signout(): Promise<void> {
  try {
    await signoutAPI()
  } catch {
    // 见文件注释：服务端撤 RT 失败不阻断本地登出。
  } finally {
    clearAuthSession()
  }
}
