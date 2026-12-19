import type { CapPort, EffectPorts } from '@walnut/request/types'
import { capTokenClient } from '@/api/cap'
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
 * 小程序 typed effects：`notify` 保持 no-op（旧层不弹全局 toast，文案由页面按 code 做 i18n 映射）；
 * MFA / forbidden / capability / transport 也抛错给页面。会话清理后的 reLaunch 改由 auth-sdk
 * `session:cleared` 事件桥接（`business/auth-client.ts`），避免 effect 与 SDK 各自 reLaunch 一次。
 */
export function createMiniAppEffectPorts(): EffectPorts {
  return {
    notify: () => undefined,
  }
}
