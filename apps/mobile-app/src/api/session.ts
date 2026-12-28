import type { MobileHttpClient } from '@/http/fetch-client'
import type { ExpectedSessionIdentity, SessionStore, StoredAuthSession } from '@/session/session'
import { isAccessTokenUsable } from '@/session/jwt'
import { mfaStepUpTracker } from '@/session/mfa-step-up'
import { isStoredSessionForIdentity } from '@/session/session'

/**
 * 会话生命周期：启动恢复 / 登出。
 *
 * - 杀进程恢复：AT 仍在可用窗口内直接复用；否则用 body RT 刷新一次；
 * - 刷新失败分两类：服务端终态（RT 过期 / 重用 / 端不一致）→ 清态回登录；
 *   网络错误（离线启动）→ **保留**本地会话，恢复后由业务请求的 40101 再刷新；
 * - 登出：body RT 撤服务端 RT（best-effort），本地 AT/RT/sessionKey 一起清，deviceId 保留。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.3 M1
 */

export type SessionRestoreResult = 'anonymous' | 'restored' | 'expired'

export interface SessionApi {
  restore: () => Promise<SessionRestoreResult>
  signout: () => Promise<void>
  getSession: () => StoredAuthSession | null
}

export function createSessionApi(deps: {
  client: Pick<MobileHttpClient, 'refresh' | 'signout'>
  store: SessionStore
  identity: ExpectedSessionIdentity
  now?: () => number
}): SessionApi {
  const now = deps.now ?? (() => Date.now())

  return {
    async restore(): Promise<SessionRestoreResult> {
      const session = deps.store.getSession()
      if (session === null) {
        return 'anonymous'
      }

      // 载体不一致的 AT（不是 mobile-app 签发）不继续用；只校验 clientType。
      if (!isStoredSessionForIdentity(session, deps.identity)) {
        deps.store.clearAuthSession()
        mfaStepUpTracker.clear()
        await deps.store.flush()
        return 'expired'
      }

      if (isAccessTokenUsable(session.accessToken, 60_000, now())) {
        return 'restored'
      }

      if (session.refreshToken === '') {
        deps.store.clearAuthSession()
        mfaStepUpTracker.clear()
        await deps.store.flush()
        return 'expired'
      }

      try {
        // 离线启动不清态：网络错误时保留会话，等网络恢复后的 40101 再刷新。
        await deps.client.refresh({ clearOnFailure: false })
        return deps.store.getSession() === null ? 'expired' : 'restored'
      } catch {
        return deps.store.getSession() === null ? 'expired' : 'restored'
      }
    },

    async signout(): Promise<void> {
      try {
        await deps.client.signout()
      } finally {
        // F3-R：登出/清会话同时清本地 MFA step-up 标记（无论服务端撤 RT 是否成功）
        mfaStepUpTracker.clear()
      }
    },

    getSession(): StoredAuthSession | null {
      return deps.store.getSession()
    },
  }
}
