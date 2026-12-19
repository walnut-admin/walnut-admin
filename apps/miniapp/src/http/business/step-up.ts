import type { SensitiveChallengeDescriptor } from '@walnut/request/sensitive-challenge'
import { parseSensitiveChallenge } from '@walnut/request/sensitive-challenge'

/**
 * 40119（敏感操作 step-up）miniapp 接线：`StepUpPort` → `/pages/step-up/index` 指引页。
 * 挑战来自响应 `meta`（与 40115 的 `/auth/mfa/*` 不同）；`meta` 非法 → 不弹页直接 false。
 * 用户确认 → runtime 用每请求 1 次的 `stepUp` 预算重放原请求一次；取消 / 返回 / 卸载 → false
 * 不重放；仍 40119 时预算耗尽，不再弹窗。并发 40119 共享同一待决页面；不采集验证码
 * （`/security/sensitive/verify` 凭据采集仍归 Web）。细节见 error-code-matrix §2.5 / §4。
 */
export const MINIAPP_STEP_UP_ROUTE = '/pages/step-up/index'
export const MINIAPP_STEP_UP_TITLE = '二次验证'
export const MINIAPP_STEP_UP_FALLBACK_MESSAGE =
  '该操作需要二次验证。请按服务端提示完成验证后点击“我已验证，继续”，本次操作只会重试一次。'

export interface MiniAppStepUpState {
  readonly id: number
  readonly challenge: SensitiveChallengeDescriptor
}

interface PendingStepUp {
  id: number
  promise: Promise<boolean>
  resolve: (ok: boolean) => void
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
 * 打开 step-up 指引页并等待用户选择。`meta` 非法 → resolve(false)（不导航）。
 * 已在等待同一个 40119 时复用当前 Promise（并发共享）。
 */
export function openMiniAppStepUp(input: { meta?: Record<string, unknown> }): Promise<boolean> {
  const challenge = parseSensitiveChallenge(input.meta)
  if (challenge === null) return Promise.resolve(false)

  if (pending !== null) return pending.promise

  const id = ++sequence
  current = { id, challenge }

  let resolve!: (ok: boolean) => void
  const promise = new Promise<boolean>((settle) => {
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
 * 误结清随后新开的 step-up。
 */
export function resolveMiniAppStepUp(id: number, ok: boolean): void {
  if (pending === null || pending.id !== id) return
  const active = pending
  pending = null
  current = null
  active.resolve(ok)
}

/** 测试用：丢弃当前待决（resolve(false)）与序列。 */
export function resetMiniAppStepUpForTests(): void {
  const active = pending
  pending = null
  current = null
  active?.resolve(false)
  sequence = 0
}
