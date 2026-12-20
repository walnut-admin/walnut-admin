import type { ErrorAction, ErrorResolution } from '@walnut/error-presentation'
import type { SensitiveChallengeDescriptor } from '@walnut/request/sensitive-challenge'
import type { AuthFlowEvent, ForbiddenEvent, StepUpPort, StepUpResult } from '@walnut/request/types'
import type { SignRecoveryRequirement } from '@/crypto/sign-recovery'
import { parseSensitiveChallenge } from '@walnut/request/sensitive-challenge'
import {
  isMobileMfaLanding,
  resolveMobileDevicePage,
  resolveMobileErrorPresentation,
} from './error-presentation'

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
export const MOBILE_DEVICE_BLOCKED_ROUTE = 'device-blocked'
export const MOBILE_DEVICE_LOCKED_ROUTE = 'device-locked'
/** 40118 resolver（mobile override：route + logout，无 retry / 无 Web 解锁面板）。 */
const ACCOUNT_LOCKED_PRESENTATION = resolveMobileErrorPresentation(40118)
export const MOBILE_ACCOUNT_LOCKED_TITLE =
  ACCOUNT_LOCKED_PRESENTATION.copy.fallbackTitle ?? '账号已锁定'
export const MOBILE_ACCOUNT_LOCKED_FALLBACK =
  ACCOUNT_LOCKED_PRESENTATION.copy.fallbackMessage ?? '账号已被锁定，请先解锁账号后再继续操作。'
export const MOBILE_STEP_UP_FALLBACK_MESSAGE =
  '该操作需要二次验证。请选择可用方式完成验证；通过后本次操作会自动重试一次，验证结果仅对本次操作有效。'
export const ACCOUNT_LOCKED_NAV_DEBOUNCE_MS = 1_000

/** 40118 的端侧动作：resolver native override 只有 `route + logout`（不提供 retry）。 */
export function getMobileAccountLockedActions(): readonly ErrorAction[] {
  return ACCOUNT_LOCKED_PRESENTATION.actions
}

export interface MobileHttpFlowNavigation {
  /** `router.replace` / `router.push` 的返回值（NavigationFailure | void | undefined）均可。 */
  toAccountLocked: () => unknown
  toStepUp: () => unknown
  /** R2-B：旧签名密钥丢失恢复页（push；用户可返回）。 */
  toSignRecovery: () => unknown
  /** 40607 / 40102+deviceBanned：replace 设备封禁页（允许无会话；不可返回）。 */
  toDeviceBlocked?: () => unknown
  /** 40606：replace 设备锁定页（允许无会话；解锁后由用户点「重新检测」）。 */
  toDeviceLocked?: () => unknown
  /** 40114 / 40115（非登录页）：replace 登录页的 MFA 步骤（`/login?step=mfa`）。 */
  toMfaRequired?: () => unknown
  /** 当前路由名（用于「已在登录页 / 安全重置页」判定；主入口注入，单测可省略）。 */
  currentRouteName?: () => string | undefined
}

let navigation: MobileHttpFlowNavigation | null = null

/** 由 `main.ts`（router 就绪后）注入；传 null 清除（单测）。 */
export function configureMobileHttpFlows(next: MobileHttpFlowNavigation | null): void {
  navigation = next
}

async function navigateFlow(target: keyof MobileHttpFlowNavigation): Promise<void> {
  const injected = navigation?.[target]
  if (injected !== undefined) {
    await injected()
    return
  }
  // 单测 / 非浏览器环境未注入导航时不做动态 import 兜底（避免 node 下实例化 hash router）。
  if (typeof window === 'undefined') return
  const { router } = await import('@/router/index')
  if (target === 'toSignRecovery') {
    await router.push({ name: MOBILE_SIGN_RECOVERY_ROUTE })
    return
  }
  if (target === 'toDeviceBlocked') {
    if (router.currentRoute.value.name !== MOBILE_DEVICE_BLOCKED_ROUTE) {
      await router.replace({ name: MOBILE_DEVICE_BLOCKED_ROUTE })
    }
    return
  }
  if (target === 'toDeviceLocked') {
    if (router.currentRoute.value.name !== MOBILE_DEVICE_LOCKED_ROUTE) {
      await router.replace({ name: MOBILE_DEVICE_LOCKED_ROUTE })
    }
    return
  }
  if (target === 'toMfaRequired') {
    if (router.currentRoute.value.name === 'login') return
    await router.replace({ name: 'login', query: { step: 'mfa' } })
    return
  }
  await router.replace({
    name: target === 'toAccountLocked' ? MOBILE_ACCOUNT_LOCKED_ROUTE : MOBILE_STEP_UP_ROUTE,
  })
}

// ---- 40118 账号锁定 ----------------------------------------------------------

let lastServerMessage = ''
let lastAccountLockedNavigationAt = 0

/**
 * 锁定页固定中文（mobile 无 i18n 目录，resolver copy 只有中文兜底），服务端 `msg` 必须与页面语言
 * 一致才展示。判据按**文字**而不是某个英文常量：任何未本地化成中文的 `msg` 都回落兜底。
 */
const CHINESE_CHARACTER_RE = /[\u3400-\u9FFF]/

/**
 * 锁定页主文案：服务端 `msg` 已本地化为中文时用它（保留服务端可本地化文案的原则），否则用 resolver
 * 中文兜底。不能无条件用它：mobile 只带 `Accept-Language`（按 `navigator.language` 落 `zh_CN`/`en_US`，
 * 英文设备即 `en_US`），nestjs-i18n 的 AcceptLanguageResolver 按 BCP47 匹配 `zh_CN`/`en_US` 目录
 * 失败 → 回落 `APP_I18N_FALLBACK=en_US`，40118 就成 `Account Locked`（Round13 F4 / media F4）。
 */
export function pickMobileAccountLockedMessage(serverMessage?: string): string {
  const message = typeof serverMessage === 'string' ? serverMessage.trim() : ''
  return message !== '' && CHINESE_CHARACTER_RE.test(message)
    ? message
    : MOBILE_ACCOUNT_LOCKED_FALLBACK
}

export function getMobileAccountLockedMessage(): string {
  return pickMobileAccountLockedMessage(lastServerMessage)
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
  // resolver：只有带 challengeId 的 40119 在 mobile 才解析到 step-up 页（actions 含 step-up）；
  // 无 challengeId（sign reset）→ silent + sign-recovery，交给恢复页，不进通用 step-up。
  const presentation = resolveMobileErrorPresentation(40119, {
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

// ---- 40606 / 40607 设备锁定 / 禁用（resolver page → 独立路由）----------------------

export type MobileDeviceBlockKind = 'blocked' | 'locked'

export interface MobileDeviceBlockState {
  readonly kind: MobileDeviceBlockKind
  /** 触发本次设备页的业务码（40606 / 40607；40102+deviceBanned 同为 40102）。 */
  readonly code: number
  readonly message: string
  /** 完整设备编号只存内存；仅在显式点击复制 / 联系管理员时写剪贴板，不打印 / 不写 URL。 */
  readonly rawDeviceId: string
  readonly maskedDeviceId: string
  readonly resolution: ErrorResolution
}

export const MOBILE_DEVICE_BLOCK_NAV_DEBOUNCE_MS = 1_500

let currentDeviceBlock: MobileDeviceBlockState | null = null
let lastDeviceBlockNavAt = 0
let pendingDeviceLoginNotice: MobileDeviceBlockKind | null = null

/** 设备编号脱敏：保留首 3 / 尾 4 位，中间固定 6 个圆点（例：`d1_••••••a1b2`）。 */
export function maskMobileDeviceId(deviceId: string): string {
  const value = deviceId.trim()
  if (value === '') return ''
  if (value.length <= 4) return '••••'
  if (value.length <= 8) return `${value.slice(0, 2)}••••${value.slice(-2)}`
  return `${value.slice(0, 3)}••••••${value.slice(-4)}`
}

function defaultDeviceCode(kind: MobileDeviceBlockKind): number {
  return kind === 'blocked' ? 40607 : 40606
}

function rememberDeviceBlock(
  kind: MobileDeviceBlockKind,
  input: { code?: number; meta?: Record<string, unknown>; msg?: string; deviceId?: string },
): MobileDeviceBlockState {
  const code = input.code ?? defaultDeviceCode(kind)
  const resolution = resolveMobileErrorPresentation(code, {
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  })
  const rawDeviceId = input.deviceId ?? ''
  currentDeviceBlock = {
    kind,
    code,
    message: input.msg ?? '',
    rawDeviceId,
    maskedDeviceId: maskMobileDeviceId(rawDeviceId),
    resolution,
  }
  return currentDeviceBlock
}

function navigateDevicePage(kind: MobileDeviceBlockKind): boolean {
  const now = Date.now()
  if (now - lastDeviceBlockNavAt < MOBILE_DEVICE_BLOCK_NAV_DEBOUNCE_MS) return false
  lastDeviceBlockNavAt = now
  const target = kind === 'blocked' ? 'toDeviceBlocked' : 'toDeviceLocked'
  void navigateFlow(target).catch(() => {
    // 导航失败：状态仍保留（错误照常抛给调用页）；不自动重试，避免循环。
  })
  return true
}

/**
 * 40607（或 40102+deviceBanned）：记录设备页状态 + replace 到 `device-blocked`。
 * resolver 的 page 不是 device-blocked → 不处理（返回 false）。
 */
export function showMobileDeviceBlocked(
  input: {
    code?: number
    meta?: Record<string, unknown>
    msg?: string
    deviceId?: string
  } = {},
): boolean {
  const resolution = resolveMobileErrorPresentation(input.code ?? 40607, {
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  })
  if (resolveMobileDevicePage(resolution) !== 'device-blocked') return false
  rememberDeviceBlock('blocked', input)
  return navigateDevicePage('blocked')
}

/** 40606：记录设备锁定状态 + replace 到 `device-locked`。resolver page 不符 → 不处理。 */
export function showMobileDeviceLocked(
  input: {
    code?: number
    meta?: Record<string, unknown>
    msg?: string
    deviceId?: string
  } = {},
): boolean {
  const resolution = resolveMobileErrorPresentation(input.code ?? 40606, {
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  })
  if (resolveMobileDevicePage(resolution) !== 'device-locked') return false
  rememberDeviceBlock('locked', input)
  return navigateDevicePage('locked')
}

/**
 * 40606 / 40607 全局处置（`effects.onForbidden`）：按 resolver 的 `page` 判定；
 * 只有 device-blocked / device-locked 由本端接管（返回 true），其余 forbidden 码 native resolver 均为
 * `inline` → 返回 false（错误抛给调用页内联展示）。
 */
export function handleMobileForbidden(input: ForbiddenEvent, deviceId = ''): boolean {
  const resolution = resolveMobileErrorPresentation(input.code, {
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  })
  const page = resolveMobileDevicePage(resolution)
  if (page === null) return false

  const context = {
    code: input.code,
    msg: input.msg,
    deviceId,
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  }
  if (page === 'device-blocked') showMobileDeviceBlocked(context)
  else showMobileDeviceLocked(context)
  return true
}

export function readMobileDeviceBlockState(): MobileDeviceBlockState | null {
  return currentDeviceBlock
}

export function clearMobileDeviceBlockState(): void {
  currentDeviceBlock = null
}

/** 设备页 / 会话被清时：onSessionCleared 的登录导航是否应让位给设备页（防被 replace 回登录）。 */
export function isMobileDeviceBlockActive(): boolean {
  return currentDeviceBlock !== null
}

/** 设备页「退出登录」跳登录页前记录一次性原因（登录页读后清）。 */
export function rememberMobileDeviceLoginNotice(kind: MobileDeviceBlockKind): void {
  pendingDeviceLoginNotice = kind
}

export function consumeMobileDeviceLoginNotice(): MobileDeviceBlockKind | null {
  const notice = pendingDeviceLoginNotice
  pendingDeviceLoginNotice = null
  return notice
}

export function peekMobileDeviceLoginNotice(): MobileDeviceBlockKind | null {
  return pendingDeviceLoginNotice
}

export function clearMobileDeviceLoginNotice(): void {
  pendingDeviceLoginNotice = null
}

export interface MobileDeviceBlockView {
  readonly kind: MobileDeviceBlockKind
  readonly resolution: ErrorResolution
  readonly severity: ErrorResolution['severity']
  readonly actions: ErrorResolution['actions']
  readonly maskedDeviceId: string
  readonly rawDeviceId: string
  /** 仅用户点击的「重新检测」入口（`actions` 含 `refresh`；绝不自动触发）。 */
  readonly canRecheck: boolean
  readonly canLogout: boolean
  readonly canClearSession: boolean
  readonly serverMessage: string
}

/**
 * 设备页 view-model：从当前状态（或按 page 槽位的默认码）解析按钮 / 文案 / 脱敏编号。
 * `actions` 语义：`refresh` 只是 UI 手动入口；`logout` / `clear-session` 只表示用户点击后的本地清态。
 */
export function readMobileDeviceBlockView(
  kind: MobileDeviceBlockKind,
  fallbackDeviceId = '',
): MobileDeviceBlockView {
  const active = currentDeviceBlock?.kind === kind ? currentDeviceBlock : null
  const resolution = active?.resolution ?? resolveMobileErrorPresentation(defaultDeviceCode(kind))
  const actions = resolution.actions
  const rawDeviceId = active?.rawDeviceId ?? fallbackDeviceId
  return {
    kind,
    resolution,
    severity: resolution.severity,
    actions,
    rawDeviceId,
    maskedDeviceId: active?.maskedDeviceId ?? maskMobileDeviceId(rawDeviceId),
    canRecheck: actions.includes('refresh'),
    canLogout: actions.includes('logout'),
    canClearSession: actions.includes('clear-session'),
    serverMessage: active?.message ?? '',
  }
}

export function resetMobileDeviceBlockForTests(): void {
  currentDeviceBlock = null
  pendingDeviceLoginNotice = null
  lastDeviceBlockNavAt = 0
}

// ---- 40114 / 40115：非登录页统一落点（登录页 MFA 步骤）----------------------------

export const MOBILE_MFA_NAV_DEBOUNCE_MS = 1_000
/** 自带 MFA / 登录内联状态的页面（路由名）：命中时不切页。 */
export const MOBILE_MFA_INLINE_ROUTES: ReadonlySet<string> = new Set(['login', 'sign-recovery'])

let lastMfaLandingAt = 0

/**
 * resolver（mobile override）对 40114 / 40115 给 `ui: 'inline'` + MFA tag：
 *   - 已在登录页（MFA 步骤内联）/ 安全重置页（自带内联 MFA 表单）→ 页面状态机承接，不切页；
 *   - 其它已登录页面 → `replace` 到登录页的 MFA 步骤（`?step=mfa`，由路由守卫放行 + 登录页恢复 MFA）。
 * 由 tag 判定，不写码表 if/else；1s 去抖防并发信号叠跳。40119（step-up）不经过本函数。
 */
export function showMobileMfaRequired(input: {
  code: number
  meta?: Record<string, unknown>
}): boolean {
  const resolution = resolveMobileErrorPresentation(input.code, {
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  })
  if (!isMobileMfaLanding(resolution)) return false

  const currentName = navigation?.currentRouteName?.()
  if (currentName !== undefined && MOBILE_MFA_INLINE_ROUTES.has(currentName)) return false

  const now = Date.now()
  if (now - lastMfaLandingAt < MOBILE_MFA_NAV_DEBOUNCE_MS) return false
  lastMfaLandingAt = now

  void navigateFlow('toMfaRequired').catch(() => {
    // 导航失败：错误仍抛给调用页（页面按 inline 提示）。
  })
  return true
}

export function resetMobileMfaLandingForTests(): void {
  lastMfaLandingAt = 0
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
