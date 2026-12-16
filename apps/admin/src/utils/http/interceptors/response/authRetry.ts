import type { AxiosRequestConfig } from 'axios'
import { AuthRoutes, SecurityRoutes, WalnutAdminConstAppResponseCode } from '@walnut/contract'

/**
 * 响应拦截器的认证/签名重放策略（纯决策 + 依赖注入，单测不启动 store/router）。
 *
 * 40101/40120 刷新重放一次；40112/40113 重取 signKey 后重放一次
 * （40112 = 签名不匹配；40113 = 服务端 AES key 缓存缺失，客户端旧 key 重放必然继续失败）。
 * 每请求每类错误各一个标记，再次失败返回 `handled: false` 落终态 reject，杜绝死循环。
 * 标记与 miniapp `__authRetried` / `__signRetried` 同口径（admin 用单下划线）。
 */
export interface IAuthRetryDeps<T = unknown> {
  /** 刷新 AT（并更新 config 的 Authorization 头） */
  refreshToken: (config: AxiosRequestConfig) => Promise<unknown>
  /** 40112：清掉旧 signKey 后重新签发 */
  refreshSignKey: () => Promise<unknown>
  /** 绕开去重重放原请求 */
  replay: (config: AxiosRequestConfig) => Promise<T>
}

export type AuthRetryOutcome<T> =
  | { handled: true; value: T }
  | { handled: false; reason: 'not-retryable' | 'already-retried' }

const REFRESHABLE_AUTH_CODES: ReadonlySet<number> = new Set([
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
])

const SIGNATURE_AUTH_CODES: ReadonlySet<number> = new Set([
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE,
])

export function isRefreshableAuthErrorCode(code: number): boolean {
  return REFRESHABLE_AUTH_CODES.has(code)
}

export function isSignatureAuthErrorCode(code: number): boolean {
  return SIGNATURE_AUTH_CODES.has(code)
}

export function createAuthRetryHandler<T = unknown>(deps: IAuthRetryDeps<T>) {
  return async function handleAuthRetry(
    code: number,
    config: AxiosRequestConfig,
  ): Promise<AuthRetryOutcome<T>> {
    if (isRefreshableAuthErrorCode(code)) {
      // 刷新请求自身失败不能再触发刷新（同队列单飞会自等待 / 死循环）
      if (config.url === AuthRoutes.REFRESH) {
        return { handled: false, reason: 'not-retryable' }
      }

      if (config._refreshTokenRetried === true) {
        return { handled: false, reason: 'already-retried' }
      }

      config._refreshTokenRetried = true
      await deps.refreshToken(config)
      return { handled: true, value: await deps.replay(config) }
    }

    if (isSignatureAuthErrorCode(code)) {
      // signKey 签发请求本身失败不能走「重签 → 再签」（单飞队列会等自己）
      if (config.url === SecurityRoutes.SIGN_AES_KEY) {
        return { handled: false, reason: 'not-retryable' }
      }

      if (config._signRetried === true) {
        return { handled: false, reason: 'already-retried' }
      }

      config._signRetried = true
      await deps.refreshSignKey()
      return { handled: true, value: await deps.replay(config) }
    }

    return { handled: false, reason: 'not-retryable' }
  }
}
