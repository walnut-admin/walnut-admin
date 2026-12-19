import type { CapPort, EffectPorts, StepUpPort } from '@walnut/request/types'
import { capTokenClient } from '@/api/cap'
import { showMiniAppAccountLocked } from './account-lock'
import { currentRequestContext } from './context'
import { openMiniAppStepUp } from './step-up'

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
 * 小程序 typed effects：`notify` 保持 no-op（页面按 code 做 i18n 映射）；MFA / forbidden /
 * capability / transport 也抛错给页面；会话清理后的 reLaunch 由 auth-sdk `session:cleared`
 * 事件桥接。40118：`onAccountLocked` → 独立锁定页（不自动重试；错误仍以 account-locked 抛出）。
 */
export function createMiniAppEffectPorts(): EffectPorts {
  return {
    notify: () => undefined,
    onAccountLocked: ({ msg }) => {
      showMiniAppAccountLocked({ ...(msg === undefined ? {} : { msg }) })
    },
  }
}

/**
 * 40119（敏感操作 step-up）端口：打开最小可操作指引页，用户确认后由 runtime 重放原请求 1 次。
 * 描述符非法 → false（不弹窗，落回错误）；与 40115（MFA 再验证）不共用页面 / 流程。
 */
export function createMiniAppStepUpPort(): StepUpPort {
  return {
    verify: ({ meta }) => openMiniAppStepUp({ ...(meta === undefined ? {} : { meta }) }),
  }
}
