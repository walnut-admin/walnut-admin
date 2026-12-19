import type { CapPort, EffectPorts } from '@walnut/request/types'
import { capTokenClient } from '@/api/cap'
import { getCurrentRoute, isLoginRoute, reLaunchToLogin } from '@/pages/login/guard'
import { currentRequestContext } from './context'

/**
 * CAP 端口（40111 / 40116 / 40117）：沿用旧 `ensureFreshCapToken(usedToken)` 语义 ——
 * 并发请求已换到新 token 时直接重放；否则失效旧 token 并等 `capTokenClient.solve()`（内部单飞）。
 * runtime 在 `interpret` 开头同步调 `getToken()`；context 里是本次请求**实际发出**的 X-Cap-Token。
 */
export function createMiniAppCapPort(): CapPort {
  return {
    getToken: () => {
      const context = currentRequestContext()
      if (context !== undefined) return context.sentCapToken
      return capTokenClient.getToken()
    },
    async solve({ usedToken }) {
      const current = capTokenClient.getToken()
      if (current !== null && current !== '' && current !== usedToken) {
        return true
      }
      capTokenClient.invalidate(usedToken)
      try {
        await capTokenClient.solve()
        return true
      } catch {
        return false
      }
    },
  }
}

/**
 * 小程序 typed effects：`notify` 保持 no-op（旧层从不弹全局 toast，文案由页面按 code 做 i18n 映射）；
 * `onSessionExpired` 在 `clearSession` 后不在登录页时 reLaunch（旧 `endAuthSession` 后半段）；
 * MFA / forbidden / capability / transport 旧层也只抛错给页面，不在此处路由 / 提示。
 */
export function createMiniAppEffectPorts(): EffectPorts {
  return {
    notify: () => undefined,
    onSessionExpired: () => {
      if (!isLoginRoute(getCurrentRoute())) reLaunchToLogin()
    },
  }
}
