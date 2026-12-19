import type { BiometricReason, BiometricStatus } from '@/native/biometric'
import {
  canEnableBiometricLock,
  emptyBiometricStatus,
  isBiometricAvailable,
} from '@/native/biometric'

/**
 * 本机指纹锁（L1）纯状态机：不 import Vue / Capacitor / 浏览器 API，便于穷举单测。
 * gate：disabled（无会话/未开启/未初始化）｜locked（启用+会话但未解锁/被后台 cover/冷启动）｜
 * blocked（指纹不可用、lockout、失效、恢复中）｜unlocked（指纹通过或刚完成一次完整登录）。
 * 冷启动永远 unlocked=false；只有后台 ≤ grace 回前台才保留。recovering 在清会话→登录页期间继续遮挡。
 * 注意：这是本机 UX 门禁，不是服务端认证，不接触 AT/RT/sessionKey/signKey。
 */

/** 切后台超过该时长（毫秒）后回到前台必须重新验证指纹。 */
export const APP_LOCK_BACKGROUND_GRACE_MS = 30_000

export type AppLockGate = 'disabled' | 'locked' | 'unlocked' | 'blocked'

export type AppLockPhase = 'idle' | 'enabling' | 'verifying' | 'disabling'

export type AppLockBlockReason =
  | 'lockout'
  | 'lockout_permanent'
  | 'invalidated'
  | 'unavailable'
  | 'not_enrolled'
  | 'device_not_secure'
  | 'corrupt'
  | 'unknown'

export interface AppLockBlock {
  reason: AppLockBlockReason
  /** status 推导（启动/刷新时发现不可用）还是 prompt 结果（lockout 等）。 */
  source: 'status' | 'prompt'
}

export interface AppLockState {
  initialized: boolean
  hasSession: boolean
  enabled: boolean
  unlocked: boolean
  /** 切后台立即盖住业务 UI（防最近任务缩略图）；回前台按 grace 决定是否要再验。 */
  covered: boolean
  /** 「清会话 → 导航登录页」过渡期：即使 hasSession 已变 false 也继续显示锁屏/恢复 UI。 */
  recovering: boolean
  backgroundedAt: number | null
  phase: AppLockPhase
  block: AppLockBlock | null
  lastReason: BiometricReason | null
  /** 给登录页的一次性说明（指纹失效 / lockout 后走其他方式登录等）。 */
  notice: string | null
  status: BiometricStatus
  gate: AppLockGate
}

export type AppLockEvent =
  | { type: 'boot'; status: BiometricStatus; hasSession: boolean }
  | { type: 'session/changed'; hasSession: boolean }
  | { type: 'status/refreshed'; status: BiometricStatus }
  | { type: 'app/hidden'; now: number }
  | { type: 'app/visible'; now: number; graceMs: number }
  | { type: 'enable/start' }
  | { type: 'enable/success' }
  | { type: 'enable/failed'; reason: BiometricReason }
  | { type: 'verify/start' }
  | { type: 'verify/success' }
  | { type: 'verify/failed'; reason: BiometricReason }
  | { type: 'block/clear' }
  | { type: 'lock/now' }
  | { type: 'disable/start' }
  | { type: 'disable/success' }
  | { type: 'disable/failed'; reason: BiometricReason }
  | { type: 'vault/reset' }
  | { type: 'recover/start' }
  | { type: 'recover/end' }
  | { type: 'notice/set'; text: string }
  | { type: 'notice/clear' }

type AppLockStateBody = Omit<AppLockState, 'gate'>

export function deriveGate(state: AppLockStateBody): AppLockGate {
  if (state.recovering) return 'blocked'
  if (!state.hasSession || !state.enabled) return 'disabled'
  if (state.block !== null) return 'blocked'
  if (!state.unlocked || state.covered) return 'locked'
  return 'unlocked'
}

function withGate(state: AppLockStateBody): AppLockState {
  return { ...state, gate: deriveGate(state) }
}

export function createInitialAppLockState(): AppLockState {
  return withGate({
    initialized: false,
    hasSession: false,
    enabled: false,
    unlocked: false,
    covered: false,
    recovering: false,
    backgroundedAt: null,
    phase: 'idle',
    block: null,
    lastReason: null,
    notice: null,
    status: emptyBiometricStatus('UNKNOWN'),
  })
}

/** 冷启动 / 刷新时，由原生 status 推导出的“已开启但当前不可用”的阻塞原因。 */
export function blockFromStatus(status: BiometricStatus): AppLockBlock | null {
  if (!status.enabled) return null
  if (!status.deviceSecure) return { reason: 'device_not_secure', source: 'status' }
  if (!status.supported) return { reason: 'unavailable', source: 'status' }
  if (!status.enrolled) {
    if (
      status.reason === 'NONE_ENROLLED' ||
      status.reason === 'NOT_ENROLLED' ||
      status.reason === null
    ) {
      return { reason: 'not_enrolled', source: 'status' }
    }
    return { reason: 'unavailable', source: 'status' }
  }
  return null
}

/** `verify()` 失败码 → 阻塞原因（fatal 的由 controller 立即清态并回登录；lockout 留锁屏）。 */
export function blockFromVerifyFailure(reason: BiometricReason): AppLockBlock | null {
  switch (reason) {
    case 'LOCKOUT':
      return { reason: 'lockout', source: 'prompt' }
    case 'LOCKOUT_PERMANENT':
      return { reason: 'lockout_permanent', source: 'prompt' }
    case 'INVALIDATED':
      return { reason: 'invalidated', source: 'prompt' }
    case 'DECRYPT_FAILED':
    case 'VERIFIER_MISMATCH':
      return { reason: 'corrupt', source: 'prompt' }
    case 'NOT_ENROLLED':
    case 'NONE_ENROLLED':
      return { reason: 'not_enrolled', source: 'prompt' }
    case 'NO_HARDWARE':
    case 'UNSUPPORTED':
    case 'UNSUPPORTED_API':
      return { reason: 'unavailable', source: 'prompt' }
    case 'DEVICE_NOT_SECURE':
      return { reason: 'device_not_secure', source: 'prompt' }
    default:
      return null
  }
}

/** 把阻塞原因映射回 `verify()` 的失败码（状态机在 blocked 时不弹新 prompt）。 */
export function verifyReasonForBlock(block: AppLockBlock): BiometricReason {
  switch (block.reason) {
    case 'lockout':
      return 'LOCKOUT'
    case 'lockout_permanent':
      return 'LOCKOUT_PERMANENT'
    case 'invalidated':
      return 'INVALIDATED'
    case 'corrupt':
      return 'DECRYPT_FAILED'
    case 'not_enrolled':
      return 'NONE_ENROLLED'
    case 'device_not_secure':
      return 'DEVICE_NOT_SECURE'
    case 'unavailable':
      return 'UNAVAILABLE'
    default:
      return 'FAILED'
  }
}

/**
 * 后台时长是否已超过 grace：时钟回拨（elapsed < 0）按“已过期”fail-closed 处理。
 * 严格 `>`：恰好 30s 仍可免验证；31s 重新锁。
 */
export function isBackgroundExpired(
  backgroundedAt: number,
  now: number,
  graceMs = APP_LOCK_BACKGROUND_GRACE_MS,
): boolean {
  const elapsed = now - backgroundedAt
  return elapsed < 0 || elapsed > graceMs
}

function boot(state: AppLockState, event: Extract<AppLockEvent, { type: 'boot' }>): AppLockState {
  const base: AppLockStateBody = {
    ...state,
    initialized: true,
    hasSession: event.hasSession,
    enabled: event.status.enabled,
    // 冷启动 / WebView 重载永远重新上锁：不信任原生进程内 marker 或任何 JS 残留。
    unlocked: false,
    covered: false,
    recovering: false,
    backgroundedAt: null,
    phase: 'idle',
    block: event.status.enabled ? blockFromStatus(event.status) : null,
    lastReason: null,
    notice: null,
    status: event.status,
  }
  return withGate(base)
}

function sessionChanged(
  state: AppLockState,
  event: Extract<AppLockEvent, { type: 'session/changed' }>,
): AppLockState {
  if (state.hasSession === event.hasSession) return state

  if (!event.hasSession) {
    // 会话失效 / 被清：保留 enabled（用户下次登录后仍可用指纹锁），但必须重新解锁。
    return withGate({
      ...state,
      hasSession: false,
      unlocked: false,
      covered: false,
      backgroundedAt: null,
      block: null,
      lastReason: null,
    })
  }

  // 新的完整登录（OTP / OPAQUE / MFA 完成）本身就是强认证：视为本次已解锁；
  // 下一次冷启动 / 后台超时仍会重新要求指纹。
  return withGate({
    ...state,
    hasSession: true,
    unlocked: state.enabled,
    covered: false,
    recovering: false,
    backgroundedAt: null,
    block: null,
    lastReason: null,
    notice: null,
    phase: 'idle',
  })
}

function statusRefreshed(
  state: AppLockState,
  event: Extract<AppLockEvent, { type: 'status/refreshed' }>,
): AppLockState {
  const status = event.status
  if (!status.enabled) {
    return withGate({
      ...state,
      enabled: false,
      status,
      unlocked: false,
      covered: false,
      backgroundedAt: null,
      block: null,
      lastReason: null,
    })
  }

  const statusBlock = blockFromStatus(status)
  let block = state.block
  if (statusBlock !== null) {
    // 已由 prompt 判定的阻塞（如 lockout）保留；否则按 status 更新。
    block = state.block?.source === 'prompt' ? state.block : statusBlock
  } else if (block?.source === 'status') {
    block = null
  }

  return withGate({
    ...state,
    enabled: true,
    status,
    block,
    unlocked: block !== null ? false : state.unlocked,
    covered: block !== null ? false : state.covered,
    backgroundedAt: block !== null ? null : state.backgroundedAt,
    lastReason: state.lastReason,
  })
}

function appHidden(
  state: AppLockState,
  event: Extract<AppLockEvent, { type: 'app/hidden' }>,
): AppLockState {
  if (!state.enabled || !state.hasSession || state.recovering) return state
  if (state.backgroundedAt !== null) return state
  return withGate({ ...state, covered: true, backgroundedAt: event.now })
}

function appVisible(
  state: AppLockState,
  event: Extract<AppLockEvent, { type: 'app/visible' }>,
): AppLockState {
  if (state.backgroundedAt === null) {
    if (!state.covered) return state
    return withGate({ ...state, covered: false })
  }

  const expired = isBackgroundExpired(state.backgroundedAt, event.now, event.graceMs)
  const shouldLock = state.enabled && state.hasSession && expired
  return withGate({
    ...state,
    covered: false,
    backgroundedAt: null,
    unlocked: shouldLock ? false : state.unlocked,
  })
}

function verifyFailed(
  state: AppLockState,
  event: Extract<AppLockEvent, { type: 'verify/failed' }>,
): AppLockState {
  return withGate({
    ...state,
    phase: 'idle',
    unlocked: false,
    covered: false,
    backgroundedAt: null,
    block: blockFromVerifyFailure(event.reason) ?? state.block,
    lastReason: event.reason,
  })
}

/** 纯 reducer：所有分支都返回新的或不改动的状态；不放副作用（副作用在 controller）。 */
export function reduceAppLockState(state: AppLockState, event: AppLockEvent): AppLockState {
  switch (event.type) {
    case 'boot':
      return boot(state, event)

    case 'session/changed':
      return sessionChanged(state, event)

    case 'status/refreshed':
      return statusRefreshed(state, event)

    case 'app/hidden':
      return appHidden(state, event)

    case 'app/visible':
      return appVisible(state, event)

    case 'enable/start':
      if (state.phase !== 'idle' || state.enabled) return state
      return withGate({ ...state, phase: 'enabling', lastReason: null, notice: null })

    case 'enable/success':
      return withGate({
        ...state,
        phase: 'idle',
        enabled: true,
        unlocked: true,
        status: {
          ...state.status,
          enabled: true,
          hasVault: true,
          hasKey: true,
          unlocked: true,
          locked: false,
        },
        covered: false,
        backgroundedAt: null,
        block: null,
        lastReason: null,
        notice: null,
      })

    case 'enable/failed':
      return withGate({ ...state, phase: 'idle', lastReason: event.reason })

    case 'verify/start':
      if (state.phase !== 'idle' || !state.enabled) return state
      return withGate({ ...state, phase: 'verifying', lastReason: null, covered: false })

    case 'verify/success':
      return withGate({
        ...state,
        phase: 'idle',
        unlocked: true,
        status: { ...state.status, unlocked: true, locked: false },
        covered: false,
        backgroundedAt: null,
        block: null,
        lastReason: null,
      })

    case 'verify/failed':
      return verifyFailed(state, event)

    case 'block/clear':
      return withGate({ ...state, block: null, lastReason: null })

    case 'lock/now':
      if (!state.enabled || !state.hasSession || state.recovering) return state
      return withGate({
        ...state,
        unlocked: false,
        covered: false,
        backgroundedAt: null,
        lastReason: null,
      })

    case 'disable/start':
      if (state.phase !== 'idle') return state
      return withGate({ ...state, phase: 'disabling', lastReason: null })

    case 'disable/success':
      return withGate({
        ...state,
        phase: 'idle',
        enabled: false,
        unlocked: false,
        status: {
          ...state.status,
          enabled: false,
          hasVault: false,
          hasKey: false,
          unlocked: false,
          locked: false,
        },
        covered: false,
        backgroundedAt: null,
        block: null,
        lastReason: null,
        notice: null,
      })

    case 'disable/failed':
      return withGate({ ...state, phase: 'idle', lastReason: event.reason })

    case 'vault/reset':
      return withGate({
        ...state,
        enabled: false,
        unlocked: false,
        status: {
          ...state.status,
          enabled: false,
          hasVault: false,
          hasKey: false,
          unlocked: false,
          locked: false,
        },
        covered: false,
        backgroundedAt: null,
        block: null,
        lastReason: null,
        phase: 'idle',
      })

    case 'recover/start':
      return withGate({
        ...state,
        recovering: true,
        phase: 'idle',
        unlocked: false,
        covered: false,
        backgroundedAt: null,
        lastReason: null,
      })

    case 'recover/end':
      return withGate({ ...state, recovering: false, phase: 'idle' })

    case 'notice/set':
      return { ...state, notice: event.text }

    case 'notice/clear':
      return state.notice === null ? state : { ...state, notice: null }
  }
}

/** 锁屏（locked 或 blocked）是否应盖住 RouterView。 */
export function isGateVisible(state: AppLockState): boolean {
  return state.gate === 'locked' || state.gate === 'blocked'
}

/** 设置页「开启指纹解锁」是否可用：已登录、未开启、强生物识别可用。 */
export function canEnableLock(state: AppLockState): boolean {
  return (
    state.initialized &&
    state.hasSession &&
    !state.enabled &&
    state.phase === 'idle' &&
    canEnableBiometricLock(state.status)
  )
}

export function isLockAvailable(state: AppLockState): boolean {
  return isBiometricAvailable(state.status)
}
