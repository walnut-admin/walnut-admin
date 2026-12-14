import type { RouteLocationNormalized, RouteLocationRaw } from 'vue-router'

/**
 * 「一次性恢复」决策（纯函数 + 依赖注入，单测不启动 Vue / Pinia）。
 *
 * 顺序：内存有 AT → 放行；白名单 → 放行；无 HAS_SESSION 且无 sessionKey → 按未登录放行；
 * 无 sessionKey → 向同源标签页请求（~300ms），仍无 → 回登录页；有 key → 刷新 AT。
 *
 * **绝不**在无 sessionKey 时单独刷新：那会得到「有 AT、签名请求 40112」的半可用态。
 */

export interface IRestoreAuthDeps {
  /** 同步读内存 AT（`getAccessTokenValue()` / store getter） */
  getAccessToken: () => string
  /** localStorage 的 HAS_SESSION 布尔标记 */
  hasSessionMarker: () => boolean
  /** sessionStorage 里的 sessionKey（空串 = 没有） */
  getSessionKey: () => string
  /** 该路径无需恢复（登录页、错误页、锁屏/MFA 等） */
  isWhiteListed: (path: string) => boolean
  /** 向其它同源标签页请求 sessionKey；超时返回 null */
  requestSessionKey: (timeoutMs: number) => Promise<string | null>
  /** 应用 sessionKey（写 store + sessionStorage） */
  applySessionKey: (sessionKey: string) => void
  /** 用 cookie RT 换新 AT（`GetNewATWithRT`） */
  refreshAccessToken: () => Promise<string>
  /** 恢复失败时清掉 HAS_SESSION，避免下次刷新再徒劳尝试 */
  clearSessionMarker: () => void
  /** 恢复失败的目标（登录页） */
  loginLocation: RouteLocationRaw
}

/** 与计划口径一致：300ms 内其它标签页没响应就按「没有会话」处理。 */
export const RESTORE_SESSION_KEY_TIMEOUT_MS = 300

export type RestoreAuthFailureReason = 'no-session-key' | 'refresh-failed'

export class RestoreAuthError extends Error {
  constructor(readonly reason: RestoreAuthFailureReason) {
    super(`[restore-auth] ${reason}`)
    this.name = 'RestoreAuthError'
  }
}

export function createRestoreAuthHandler(deps: IRestoreAuthDeps) {
  /** 只恢复一次：成功后不再对每次导航重复请求；失败后由登录页接管。 */
  let settled = false
  /** 并发导航共享的 restore promise（null = 当前没有在跑） */
  let inflight: Promise<void> | null = null

  async function restore(): Promise<void> {
    let sessionKey = deps.getSessionKey()

    if (sessionKey === '') {
      sessionKey = (await deps.requestSessionKey(RESTORE_SESSION_KEY_TIMEOUT_MS)) ?? ''
    }

    if (sessionKey === '') throw new RestoreAuthError('no-session-key')

    try {
      deps.applySessionKey(sessionKey)
      await deps.refreshAccessToken()
    } catch {
      throw new RestoreAuthError('refresh-failed')
    }
  }

  return async (to: RouteLocationNormalized): Promise<true | RouteLocationRaw> => {
    if (settled || deps.getAccessToken() !== '') {
      settled = true
      return true
    }

    if (deps.isWhiteListed(to.path)) {
      settled = true
      return true
    }

    if (!deps.hasSessionMarker() && deps.getSessionKey() === '') {
      settled = true
      return true
    }

    try {
      inflight ??= restore().finally(() => {
        inflight = null
      })
      await inflight
      settled = true
      return true
    } catch {
      settled = true
      deps.clearSessionMarker()
      return deps.loginLocation
    }
  }
}
