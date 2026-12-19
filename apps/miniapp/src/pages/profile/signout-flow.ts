import { signout } from '@/api/auth'
import { clearAuthSession } from '@/api/auth-token'
import { reLaunchToLogin } from '@/pages/login/guard'

/**
 * 「我的」页退出登录的同步收口（页面 `performSignout` 只委托到这里，便于单测）。
 *
 * 顺序不可换：先 `signout()`（第一个 `await` 前同步快照 AT/RT，服务端才能凭 RT 行 + 设备
 * 核实原生会话并撤 RT）→ 同步 `clearAuthSession()` + `reLaunchToLogin()`（请求往返期间
 * token 已清空，登录页不会把人折返首页，也不会「已退出但首页可进」）→ 后台 best-effort
 * 请求（失败不阻断本地清态，`signout()` 自身吞错并在 `finally` 再清一次）。
 */
export interface ProfileSignoutDeps {
  signout: () => Promise<void>
  clearSession: () => void
  reLaunchToLogin: () => void
}

const DEFAULT_PROFILE_SIGNOUT_DEPS: ProfileSignoutDeps = {
  signout,
  clearSession: clearAuthSession,
  reLaunchToLogin,
}

export function performProfileSignout(
  deps: ProfileSignoutDeps = DEFAULT_PROFILE_SIGNOUT_DEPS,
): Promise<void> {
  // 1) 先调 signout()：同步进入，凭据快照必须在下面的 clearSession() 之前完成。
  const pending = deps.signout()
  // 2) 同步清本地态并回登录页（防折返 / 防停留在已退出但可进首页的状态）。
  deps.clearSession()
  deps.reLaunchToLogin()
  // 3) best-effort 后台请求：不阻塞页面导航，也兜住注入依赖 reject 的情况。
  return Promise.resolve(pending).catch(() => {})
}
