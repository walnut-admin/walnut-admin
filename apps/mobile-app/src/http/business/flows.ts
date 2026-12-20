import type { SensitiveChallengeDescriptor } from '@walnut/request/sensitive-challenge'
import type { AuthFlowEvent, StepUpPort, StepUpResult } from '@walnut/request/types'
import type { SignRecoveryRequirement } from '@/crypto/sign-recovery'
import { parseSensitiveChallenge } from '@walnut/request/sensitive-challenge'

/**
 * mobile-app 的 40118 / 40119 端侧流程（业务层，不 import Vue / router）。
 * 40118：`onAccountLocked` → replace `/account-locked`（无自动重试；错误仍以 account-locked 抛出）；
 * 主操作 `http.signout()` 撤 RT + 清态回登录。40119：`StepUpPort` → push `/step-up` 指引页，
 * 确认后 runtime 用每请求 1 次 `stepUp` 预算重放一次；取消 / 返回不重放；不采集验证码
 * （与 40115 MFA 流程不同）。导航由 `main.ts` 晚绑定 router（避免 http ↔ router 循环），
 * 未注入时退回动态 import router，失败按取消结清；细节见 error-code-matrix §2.5 / §4。
 */
export const MOBILE_ACCOUNT_LOCKED_ROUTE = 'account-locked'
export const MOBILE_STEP_UP_ROUTE = 'step-up'
export const MOBILE_SIGN_RECOVERY_ROUTE = 'sign-recovery'
export const MOBILE_ACCOUNT_LOCKED_TITLE = '账号已锁定'
export const MOBILE_ACCOUNT_LOCKED_FALLBACK =
  '账号已被锁定，当前设备暂时无法继续操作。请先解锁账号，再返回登录。'
export const MOBILE_STEP_UP_FALLBACK_MESSAGE =
  '该操作需要二次验证。请选择可用方式完成验证；通过后本次操作会自动重试一次，验证结果仅对本次操作有效。'
export const ACCOUNT_LOCKED_NAV_DEBOUNCE_MS = 1_000

export interface MobileHttpFlowNavigation {
  /** `router.replace` / `router.push` 的返回值（NavigationFailure | void | undefined）均可。 */
  toAccountLocked: () => unknown
  toStepUp: () => unknown
  /** R2-B：旧签名密钥丢失恢复页（push；用户可返回）。 */
  toSignRecovery: () => unknown
}

let navigation: MobileHttpFlowNavigation | null = null

/** 由 `main.ts`（router 就绪后）注入；传 null 清除（单测）。 */
export function configureMobileHttpFlows(next: MobileHttpFlowNavigation | null): void {
  navigation = next
}

async function navigateFlow(target: keyof MobileHttpFlowNavigation): Promise<void> {
  if (navigation !== null) {
    await navigation[target]()
    return
  }
  const { router } = await import('@/router/index')
  if (target === 'toSignRecovery') {
    await router.push({ name: MOBILE_SIGN_RECOVERY_ROUTE })
    return
  }
  await router.replace({
    name: target === 'toAccountLocked' ? MOBILE_ACCOUNT_LOCKED_ROUTE : MOBILE_STEP_UP_ROUTE,
  })
}

// ---- 40118 账号锁定 ----------------------------------------------------------

let lastServerMessage = ''
let lastAccountLockedNavigationAt = 0

export function getMobileAccountLockedMessage(): string {
  return lastServerMessage !== '' ? lastServerMessage : MOBILE_ACCOUNT_LOCKED_FALLBACK
}

/** 40118 effect：记录服务端文案；短时间去抖后导航到锁定页（并发 40118 只跳一次）。 */
export async function showMobileAccountLocked(input: AuthFlowEvent): Promise<void> {
  lastServerMessage = typeof input.msg === 'string' ? input.msg : ''

  const now = Date.now()
  if (now - lastAccountLockedNavigationAt < ACCOUNT_LOCKED_NAV_DEBOUNCE_MS) return
  lastAccountLockedNavigationAt = now

  try {
    await navigateFlow('toAccountLocked')
  } catch {
    // 导航失败：错误仍以 account-locked 抛给调用方（页面 catch 仍能内联展示，不静默成功）。
  }
}

export function createMobileAccountLockedEffect(): (input: AuthFlowEvent) => Promise<void> {
  return (input) => showMobileAccountLocked(input)
}

export function resetMobileAccountLockedForTests(): void {
  lastServerMessage = ''
  lastAccountLockedNavigationAt = 0
}

// ---- 40119 敏感操作 step-up --------------------------------------------------

export interface MobileStepUpState {
  readonly id: number
  readonly challenge: SensitiveChallengeDescriptor
}

interface PendingStepUp {
  id: number
  promise: Promise<StepUpResult>
  resolve: (result: StepUpResult) => void
}

let sequence = 0
let current: MobileStepUpState | null = null
let pending: PendingStepUp | null = null

export function readMobileStepUpState(): MobileStepUpState | null {
  return current
}

export function isMobileStepUpPending(): boolean {
  return pending !== null
}

/**
 * 打开 step-up 指引页并等待用户选择。`meta` 非法 → resolve(false)（不导航）。
 * 并发 40119 共享同一待决页面（不会叠页 / 多次重放）。
 */
export function openMobileStepUp(input: { meta?: Record<string, unknown> }): Promise<StepUpResult> {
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

  void navigateFlow('toStepUp').catch(() => {
    // 导航失败 → 按取消结清，避免请求悬挂（错误由调用页面 inline 展示）。
    resolveMobileStepUp(id, false)
  })

  return promise
}

/** 结清当前 step-up（页面按钮 / 卸载调用）；带 `id` 时只结清对应那一次。 */
export function resolveMobileStepUp(id: number, result: StepUpResult): void {
  if (pending === null || pending.id !== id) return
  const active = pending
  pending = null
  current = null
  active.resolve(result)
}

/** `StepUpPort` 实现：40119 → 验证页 → 成功 `{ ticket }` / 取消 false。 */
export function createMobileStepUpPort(): StepUpPort {
  return {
    verify: ({ meta }) => openMobileStepUp({ ...(meta === undefined ? {} : { meta }) }),
  }
}

export function resetMobileStepUpForTests(): void {
  const active = pending
  pending = null
  current = null
  active?.resolve(false)
  sequence = 0
}

// ---- R2-B 旧签名密钥丢失恢复 --------------------------------------------------

export const SIGN_RECOVERY_NAV_DEBOUNCE_MS = 1_000

let currentSignRecovery: SignRecoveryRequirement | null = null
let lastSignRecoveryNavigationAt = 0

/** 最近一次自动 reset 被拒的恢复需求（恢复页读取；null = 直接进入 / 无记录）。 */
export function readMobileSignRecoveryState(): SignRecoveryRequirement | null {
  return currentSignRecovery
}

export function clearMobileSignRecoveryState(): void {
  currentSignRecovery = null
}

/**
 * R2-B 恢复入口：记录恢复需求 + push `/sign-recovery`（1s 去抖；已在恢复页时由 main 注入的
 * `toSignRecovery` 短路）。错误仍由请求层原样抛出（不静默成功）；导航失败时需求仍保留，
 * 用户可从个人资料页的「安全重置本设备密钥」入口手动进入。
 */
export function showMobileSignRecovery(requirement: SignRecoveryRequirement): void {
  currentSignRecovery = requirement
  const now = Date.now()
  if (now - lastSignRecoveryNavigationAt < SIGN_RECOVERY_NAV_DEBOUNCE_MS) return
  lastSignRecoveryNavigationAt = now
  void navigateFlow('toSignRecovery').catch(() => {
    // 导航失败：保留需求记录；错误本身已抛给调用页面。
  })
}

/** `onSignRecoveryRequired` effect（组合根接到 fetch-client）。 */
export function createMobileSignRecoveryEffect(): (input: SignRecoveryRequirement) => void {
  return (input) => showMobileSignRecovery(input)
}

export function resetMobileSignRecoveryForTests(): void {
  currentSignRecovery = null
  lastSignRecoveryNavigationAt = 0
}
