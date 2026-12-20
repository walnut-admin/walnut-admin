import type {
  AuthFlowEvent,
  CapPort,
  EffectPorts,
  ForbiddenEvent,
  SessionExpiredEvent,
  StepUpPort,
} from '@walnut/request/types'
import { capTokenClient } from '@/api/cap'
import { showMiniAppAccountLocked } from './account-lock'
import { currentRequestContext } from './context'
import { showMiniAppDeviceBlocked, showMiniAppDeviceLocked } from './device-block'
import {
  readMiniAppErrorShape,
  resolveMiniAppDevicePage,
  resolveMiniAppErrorPresentation,
} from './error-presentation'
import { showMiniAppMfaLanding } from './mfa-landing'
import { rememberMiniAppSessionEndNotice } from './session-end-notice'
import { openMiniAppStepUp } from './step-up'

/**
 * CAP 端口（40111 / 40116 / 40117）：沿用旧 `ensureFreshCapToken(usedToken)` 语义 ——
 * 并发请求已换到新 token 时直接重放；否则失效旧 token 并等 `capTokenClient.solve()`（内部单飞）。
 * runtime 在 `interpret` 开头同步调 `getToken()`；context 里是本次请求**实际发出**的 X-Cap-Token。
 * resolver 对 native 的这三个码均为 `silent`（WASM PoW 自动求解 / 40117 刷新失败仍自动重解、不弹层）。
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
 * 40606 / 40607 全局处置（`onForbidden`）：按 resolver 的 `page` / `actions` 判定是否落设备专用页；
 * 只有 `device-blocked` / `device-locked` 由本端接管（返回 true），其余 forbidden 码 native resolver
 * 均为 `inline` → 返回 false，错误抛给调用页内联展示（`notify` no-op）。
 */
export function handleMiniAppForbidden(input: ForbiddenEvent): boolean {
  const resolution = resolveMiniAppErrorPresentation(input.code, {
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  })
  const page = resolveMiniAppDevicePage(resolution)
  if (page === null) return false

  const context = {
    code: input.code,
    msg: input.msg,
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  }
  if (page === 'device-blocked') showMiniAppDeviceBlocked(context)
  else showMiniAppDeviceLocked(context)
  return true
}

/**
 * 40114 / 40115：native resolver 为 `inline` + MFA tag；非登录/MFA 页按 tag 统一回 MFA 落点
 * （登录/MFA/安全重置页内联承接，不切页）。见 `mfa-landing.ts`。
 */
export function handleMiniAppMfaFlow(input: AuthFlowEvent): void {
  showMiniAppMfaLanding({
    code: input.code,
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  })
}

/**
 * 会话终态（40102 + revokeReason 等）：request 判定终态并清态后回调；记录登录页一次性原因。
 * 只记 `describeSessionEndNotice` 的 present 原因（rotate 并发宽限不展示）；不清态、不导航
 * （导航由 auth-sdk `session:cleared` 事件桥接；`deviceBanned` 走设备页）。
 */
export function handleMiniAppSessionExpired(input: SessionExpiredEvent): void {
  // `meta` 由 request 透传（SessionExpiredEvent.meta）；结构读取兼容旧调用方。
  const shape = readMiniAppErrorShape(input)
  if (shape === null) return
  // 40102 的专属原因只能来自 wire meta.revokeReason；无 meta（非 wire 调用）时留给 layer 从
  // 抛出错误上的 meta 记录（避免先用 generic 覆盖真实原因）。其它终态码仅凭 code 即可。
  if (shape.code === 40102 && shape.meta === undefined) return
  rememberMiniAppSessionEndNotice({
    code: shape.code,
    ...(shape.meta === undefined ? {} : { meta: shape.meta }),
  })
}

/**
 * 小程序 typed effects：notify no-op；onForbidden → 设备页；onMfa* → MFA 落点；
 * onSessionExpired → 一次性原因；onAccountLocked → 40118 锁定页；40122 不设全局出口（inline）。
 */
export function createMiniAppEffectPorts(): EffectPorts {
  return {
    notify: () => undefined,
    onAccountLocked: ({ msg }) => {
      showMiniAppAccountLocked({ ...(msg === undefined ? {} : { msg }) })
    },
    onForbidden: (input) => handleMiniAppForbidden(input),
    onMfaRequired: (input) => handleMiniAppMfaFlow(input),
    onMfaVerifyFailed: (input) => handleMiniAppMfaFlow(input),
    onSessionExpired: (input) => handleMiniAppSessionExpired(input),
  }
}

/**
 * 40119（敏感操作 step-up）端口：打开最小可操作指引页，用户确认后由 runtime 重放原请求 1 次。
 * 描述符非法 / resolver 判定非 step-up 页（无 challengeId → silent + sign-recovery）→ false；
 * 与 40115（MFA 再验证）不共用页面 / 流程。
 */
export function createMiniAppStepUpPort(): StepUpPort {
  return {
    verify: ({ meta }) => openMiniAppStepUp({ ...(meta === undefined ? {} : { meta }) }),
  }
}
