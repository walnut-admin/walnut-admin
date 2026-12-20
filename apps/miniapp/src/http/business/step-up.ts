import type { SensitiveChallengeDescriptor } from '@walnut/request/sensitive-challenge'
import type { StepUpResult } from '@walnut/request/types'
import { parseSensitiveChallenge } from '@walnut/request/sensitive-challenge'
import { resolveMiniAppErrorPresentation } from './error-presentation'

/**
 * 40119 敏感 step-up miniapp 接线：`StepUpPort` → `/pages/step-up/index` 验证页。
 * 服务端不再接受设备级 15 分钟授权重放：页面用 40119 的 challengeId 换一次性
 * `{ ticket, expiresAt }` 交回 runtime，runtime 在签名前写 `X-Sign-Ticket` 并重放一次（消费即焚）。
 * meta 非法 / 取消 / 卸载 → false；重放后仍 40119 → 预算耗尽，不再弹页、不循环。
 */
export const MINIAPP_STEP_UP_ROUTE = '/pages/step-up/index'
export const MINIAPP_STEP_UP_TITLE = '二次验证'
export const MINIAPP_STEP_UP_FALLBACK_MESSAGE =
  '该操作需要二次验证。请选择可用方式完成验证；通过后本次操作会自动重试一次，验证结果仅对本次操作有效。'

export interface MiniAppStepUpState {
  readonly id: number
  readonly challenge: SensitiveChallengeDescriptor
}

interface PendingStepUp {
  id: number
  promise: Promise<StepUpResult>
  resolve: (result: StepUpResult) => void
}

let sequence = 0
let current: MiniAppStepUpState | null = null
let pending: PendingStepUp | null = null

export function readMiniAppStepUpState(): MiniAppStepUpState | null {
  return current
}

export function isMiniAppStepUpPending(): boolean {
  return pending !== null
}

/**
 * 打开 step-up 验证页并等待用户完成验证。`meta` 非法 → resolve(null)（不导航）。
 * 已在等待同一个 40119 时复用当前 Promise（并发共享）。
 */
export function openMiniAppStepUp(input: {
  meta?: Record<string, unknown>
}): Promise<StepUpResult> {
  // resolver：只有带 challengeId 的 40119 在 native 才解析到 step-up 页（actions 含 step-up）；
  // 无 challengeId（sign reset）→ silent + sign-recovery，交给恢复页，不进通用 step-up。
  const presentation = resolveMiniAppErrorPresentation(40119, {
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  })
  if (presentation.page !== 'step-up' || !presentation.actions.includes('step-up')) {
    return Promise.resolve(false)
  }

  const challenge = parseSensitiveChallenge(input.meta)
  if (challenge === null) return Promise.resolve(false)

  if (pending !== null) return pending.promise

  const id = ++sequence
  current = { id, challenge }

  let resolve!: (result: StepUpResult) => void
  const promise = new Promise<StepUpResult>((settle) => {
    resolve = settle
  })
  pending = { id, promise, resolve }

  try {
    wx.navigateTo({ url: MINIAPP_STEP_UP_ROUTE })
  } catch {
    // 页面栈满 / 路由不可用：不留下悬空 Promise，也不重放（落回错误由页面 inline 展示）。
    resolveMiniAppStepUp(id, false)
  }

  return promise
}

/**
 * 结清当前 step-up（页面按钮 / onUnload 调用）。带 `id` 时只结清对应那一次，避免旧页面卸载
 * 误结清随后新开的 step-up。`result`：`{ ticket, expiresAt }` = 验证成功；
 * `true` = 旧式无票成功（仅兼容旧测试夹具，服务端已不接受）；`false` / `null` = 取消或失败。
 */
export function resolveMiniAppStepUp(id: number, result: StepUpResult): void {
  if (pending === null || pending.id !== id) return
  const active = pending
  pending = null
  current = null
  active.resolve(result)
}

/** 测试用：丢弃当前待决（resolve(false)）与序列。 */
export function resetMiniAppStepUpForTests(): void {
  const active = pending
  pending = null
  current = null
  active?.resolve(false)
  sequence = 0
}
