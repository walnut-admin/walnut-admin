import { getRuntimeStateSlot } from '@/runtime-state'

/**
 * 会话变化事件（auth-token → navigation 的解耦接缝）。
 *
 * 登录 / 刷新 / 角色变更 / 登出会改变 `/auth/permissions`，导航投影需要重拉或重置；
 * 但 navigation → permissions → axios-client → auth-token 反向 import navigation 会成环，
 * 所以这里只做无依赖事件表（挂 AppService 全局对象，跨 chunk 共享，收口在 runtime-state）。
 * 事件粒度：`role-change` 覆盖角色快照 / 授权版本 `av`（立即重拉）；`refresh` 仅表示
 * AT 续期且角色签名未变（导航层按最小间隔 / 前台时机节流）。
 */
export type AuthSessionChangeReason = 'login' | 'refresh' | 'role-change' | 'logout'

export type AuthSessionChangeListener = (reason: AuthSessionChangeReason) => void

interface SessionEventHost {
  listeners: Set<AuthSessionChangeListener>
}

function isSessionEventHost(value: unknown): value is SessionEventHost {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as SessionEventHost).listeners instanceof Set
  )
}

function getHost(): SessionEventHost {
  return getRuntimeStateSlot('sessionEvents', isSessionEventHost, () => ({
    listeners: new Set<AuthSessionChangeListener>(),
  }))
}

export function subscribeAuthSessionChange(listener: AuthSessionChangeListener): () => void {
  const host = getHost()
  host.listeners.add(listener)
  return () => {
    host.listeners.delete(listener)
  }
}

export function emitAuthSessionChange(reason: AuthSessionChangeReason): void {
  for (const listener of [...getHost().listeners]) {
    try {
      listener(reason)
    } catch (error) {
      console.warn('[miniapp-session] session change listener failed', error)
    }
  }
}
