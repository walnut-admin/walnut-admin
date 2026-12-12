import type { ComputedRef, Ref } from 'vue'
import type {
  DeviceIntentClaimResponse,
  DeviceIntentCreateResponse,
} from '@/utils/desktop/device-login'
import { computed, ref } from 'vue'
import {
  buildDeviceLoginDeepLink,
  getDeviceLoginErrorCode,
  getDeviceLoginErrorMessageKey,
  openDeviceLoginDeepLink,
} from '@/utils/desktop/device-login'

/**
 * Web 发起端 · 本机桌面端一键登录状态机（计划 §4.9 / §7.4）。
 *
 * 只做深链-only 首期：create → 打开 `walnut-admin://auth/device` → 按服务端 `pollAfterMs`
 * 调 claim → CLAIMED 后把 AT / sessionKey 交给 `ExecuteCoreFnAfterAuth`。
 * **不调用 approve / 不弹任何确认**：确认只发生在桌面主进程的原生确认框。
 * verifier / intentId 只活在本控制器内存里；40109 不自动重试、不静默登出。
 * 不包含 loopback 探测（后续批次）。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

/** 服务端未给 `pollAfterMs` 时的兜底间隔 */
export const DEVICE_LOGIN_POLL_FALLBACK_MS = 1_500
/** 网络失败退避基数（2s → 4s → 8s …，封顶 15s） */
export const DEVICE_LOGIN_POLL_BACKOFF_BASE_MS = 2_000
export const DEVICE_LOGIN_POLL_MAX_BACKOFF_MS = 15_000
/** 轮询总时长在票 `expiresAt` 之后的宽限（服务端 claimDeadline 可能延长） */
export const DEVICE_LOGIN_POLL_GRACE_MS = 30_000
/** 打开深链后无任何回应的提示时间（计划 §4.9：3s 后提示改用验证码） */
export const DEVICE_LOGIN_NO_RESPONSE_MS = 3_000

export const DEVICE_LOGIN_PHASE = {
  IDLE: 'idle',
  CREATING: 'creating',
  WAITING: 'waiting',
  CLAIMED: 'claimed',
  UNAVAILABLE: 'unavailable',
} as const

export type IDeviceLoginPhase = (typeof DEVICE_LOGIN_PHASE)[keyof typeof DEVICE_LOGIN_PHASE]

export type DeviceLoginState =
  | DeviceIntentClaimResponse['state']
  | 'EXPIRED'
  | 'DENIED'
  | 'CANCELLED'
  | 'CONSUMED'
  | 'INVALID'

const TERMINAL_CLAIM_ERRORS: ReadonlySet<number> = new Set([40060, 40061, 40062, 40063, 40109])

/** 服务端 `pollAfterMs` 的安全钳制：过小会把轮询打成轰炸，过大只影响延迟 */
export function normalizeDevicePollDelay(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return DEVICE_LOGIN_POLL_FALLBACK_MS
  }

  return Math.max(500, Math.min(Math.round(value), 10_000))
}

/** 第 n 次连续失败后的下一次延迟（0 = 正常间隔） */
export function nextDevicePollDelay(failures: number): number {
  if (failures <= 0) return DEVICE_LOGIN_POLL_FALLBACK_MS

  return Math.min(
    DEVICE_LOGIN_POLL_BACKOFF_BASE_MS * 2 ** (failures - 1),
    DEVICE_LOGIN_POLL_MAX_BACKOFF_MS,
  )
}

/**
 * 42901 的 `meta.retryAfterSec`（服务端登录 intent 限流统一回这个字段）。
 * 非法 / 缺失返回 null，由调用方回落到指数退避。
 */
export function getDeviceRetryAfterMs(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null

  const meta = (error as { meta?: unknown }).meta
  if (typeof meta !== 'object' || meta === null) return null

  const seconds = (meta as { retryAfterSec?: unknown }).retryAfterSec
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null

  return Math.round(seconds * 1_000)
}

/** 服务端 `expiresAt` 换算的剩余秒数（向上取整；已过期 = 0） */
export function remainingDeviceSeconds(expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 1_000))
}

function isTerminalClaimError(code: number | undefined): boolean {
  return code !== undefined && TERMINAL_CLAIM_ERRORS.has(code)
}

export interface IDeviceLoginFlowApi {
  create: (data?: { replace?: boolean }) => Promise<DeviceIntentCreateResponse>
  claim: (intentId: string, verifier: string) => Promise<DeviceIntentClaimResponse>
}

export interface IDeviceLoginFlowDeps {
  api: IDeviceLoginFlowApi
  /** claim 成功后的唯一会话入口（调用方接 `ExecuteCoreFnAfterAuth`） */
  onAuthorized: (accessToken: string, sessionKey: string) => void | Promise<void>
  /** 40109 的「退出当前会话」入口（调用方接 signout API） */
  onExitOtherSession?: () => void | Promise<void>
  /** 创建失败 / 用户放弃时的「改用密码 / 验证码」入口 */
  onFallback?: () => void
  /** 打开深链（测试注入；默认 `window.location.assign`） */
  openDeepLink?: (url: string) => void
  /** 深链打开失败只提示不中断轮询（浏览器可能静默拒绝自定义协议） */
  log?: (message: string) => void
}

export interface IDeviceLoginFlowController {
  phase: Readonly<Ref<IDeviceLoginPhase>>
  state: Readonly<Ref<DeviceLoginState | null>>
  intentId: Readonly<Ref<string | null>>
  matchCode: Readonly<Ref<string>>
  errorKey: Readonly<Ref<string | null>>
  busy: Readonly<Ref<boolean>>
  deepLinkOpened: Readonly<Ref<boolean>>
  /** 3s 内没有 ATTACHED / APPROVED 的可见提示（不停止轮询） */
  noResponse: Readonly<Ref<boolean>>
  isWaiting: Readonly<ComputedRef<boolean>>
  isAttached: Readonly<ComputedRef<boolean>>
  isClaimed: Readonly<ComputedRef<boolean>>
  isTerminal: Readonly<ComputedRef<boolean>>
  secondsLeft: Readonly<ComputedRef<number>>
  start: () => Promise<void>
  retry: () => Promise<void>
  cancel: () => void
  exitOtherSession: () => Promise<void>
  fallback: () => void
  dispose: () => void
}

export function createDeviceLoginFlowController(
  deps: IDeviceLoginFlowDeps,
): IDeviceLoginFlowController {
  const openDeepLink = deps.openDeepLink ?? openDeviceLoginDeepLink
  const phase = ref<IDeviceLoginPhase>(DEVICE_LOGIN_PHASE.IDLE)
  const state = ref<DeviceLoginState | null>(null)
  const intentId = ref<string | null>(null)
  const matchCode = ref('')
  const errorKey = ref<string | null>(null)
  const busy = ref(false)
  const deepLinkOpened = ref(false)
  const noResponse = ref(false)
  const expiresAt = ref(0)
  const pollInterval = ref(DEVICE_LOGIN_POLL_FALLBACK_MS)
  const clock = ref(Date.now())

  let verifier: string | null = null
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let clockTimer: ReturnType<typeof setInterval> | null = null
  let noResponseTimer: ReturnType<typeof setTimeout> | null = null
  let pollFailures = 0
  let disposed = false

  const isWaiting = computed(() => phase.value === DEVICE_LOGIN_PHASE.WAITING)
  const isAttached = computed(
    () => phase.value === DEVICE_LOGIN_PHASE.WAITING && state.value === 'ATTACHED',
  )
  const isClaimed = computed(() => phase.value === DEVICE_LOGIN_PHASE.CLAIMED)
  const isTerminal = computed(
    () =>
      state.value === 'EXPIRED' ||
      state.value === 'DENIED' ||
      state.value === 'CANCELLED' ||
      state.value === 'CONSUMED' ||
      state.value === 'INVALID',
  )
  const secondsLeft = computed(() => remainingDeviceSeconds(expiresAt.value, clock.value))

  function stopPolling(): void {
    if (pollTimer !== null) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
  }

  function stopClock(): void {
    if (clockTimer !== null) {
      clearInterval(clockTimer)
      clockTimer = null
    }
  }

  function stopNoResponseTimer(): void {
    if (noResponseTimer !== null) {
      clearTimeout(noResponseTimer)
      noResponseTimer = null
    }
  }

  function stopAllTimers(): void {
    stopPolling()
    stopClock()
    stopNoResponseTimer()
  }

  function reset(): void {
    stopAllTimers()
    phase.value = DEVICE_LOGIN_PHASE.IDLE
    state.value = null
    intentId.value = null
    matchCode.value = ''
    errorKey.value = null
    deepLinkOpened.value = false
    noResponse.value = false
    expiresAt.value = 0
    pollInterval.value = DEVICE_LOGIN_POLL_FALLBACK_MS
    verifier = null
    pollFailures = 0
  }

  function startClock(): void {
    stopClock()
    clock.value = Date.now()

    clockTimer = setInterval(() => {
      clock.value = Date.now()

      if (expiresAt.value <= 0 || isClaimed.value) return

      const deadline = expiresAt.value + DEVICE_LOGIN_POLL_GRACE_MS
      if (clock.value >= deadline) {
        // 服务端确认前先本地收敛；下一次服务端响应仍以它为准（不会再轮询）。
        state.value = 'EXPIRED'
        phase.value = DEVICE_LOGIN_PHASE.UNAVAILABLE
        errorKey.value = 'device.login.expired'
        stopAllTimers()
      }
    }, 1_000)
  }

  function scheduleNoResponseHint(): void {
    stopNoResponseTimer()
    noResponse.value = false

    noResponseTimer = setTimeout(() => {
      // 3s 无 ATTACHED / APPROVED：只提示「没有反应？使用验证码」，继续轮询到过期。
      if (phase.value === DEVICE_LOGIN_PHASE.WAITING && !isAttached.value) {
        noResponse.value = true
      }
    }, DEVICE_LOGIN_NO_RESPONSE_MS)
  }

  function schedulePoll(delay: number): void {
    stopPolling()

    if (disposed || expiresAt.value <= 0 || phase.value !== DEVICE_LOGIN_PHASE.WAITING) return

    const deadline = expiresAt.value + DEVICE_LOGIN_POLL_GRACE_MS
    const remaining = deadline - Date.now()

    if (remaining <= 0) {
      state.value = 'EXPIRED'
      phase.value = DEVICE_LOGIN_PHASE.UNAVAILABLE
      errorKey.value = 'device.login.expired'
      stopAllTimers()
      return
    }

    pollTimer = setTimeout(
      () => {
        void pollOnce()
      },
      Math.min(normalizeDevicePollDelay(delay), remaining),
    )
  }

  async function start(): Promise<void> {
    if (phase.value === DEVICE_LOGIN_PHASE.CREATING) return

    reset()
    phase.value = DEVICE_LOGIN_PHASE.CREATING

    try {
      // replace=true：同设备已有活跃票时先取消旧票，保证服务端返回 intentId + verifier。
      const data = await deps.api.create({ replace: true })

      if (disposed) return

      if (data.intentId === null || data.intentId === undefined || data.intentId === '') {
        phase.value = DEVICE_LOGIN_PHASE.UNAVAILABLE
        errorKey.value = 'device.login.unavailable'
        return
      }
      if (data.verifier === null || data.verifier === undefined || data.verifier === '') {
        phase.value = DEVICE_LOGIN_PHASE.UNAVAILABLE
        errorKey.value = 'device.login.unavailable'
        return
      }

      intentId.value = data.intentId
      verifier = data.verifier
      matchCode.value = data.matchCode
      expiresAt.value = data.expiresAt
      pollInterval.value = normalizeDevicePollDelay(data.pollAfterMs)
      state.value = 'PENDING'
      phase.value = DEVICE_LOGIN_PHASE.WAITING
      pollFailures = 0

      startClock()
      scheduleNoResponseHint()

      try {
        openDeepLink(buildDeviceLoginDeepLink(data.intentId, data.challenge))
        deepLinkOpened.value = true
      } catch {
        // 深链被浏览器拒绝：仍保持轮询（用户可能已手动打开桌面端），3s 后给降级提示。
        deps.log?.('[device-login] deep link could not be opened')
        noResponse.value = true
      }

      schedulePoll(pollInterval.value)
    } catch (error) {
      if (disposed) return

      phase.value = DEVICE_LOGIN_PHASE.UNAVAILABLE
      errorKey.value = getDeviceLoginErrorMessageKey(error)
    }
  }

  async function pollOnce(): Promise<void> {
    pollTimer = null

    if (disposed || phase.value !== DEVICE_LOGIN_PHASE.WAITING) return
    if (intentId.value === null || verifier === null) return
    if (state.value === 'EXPIRED') return

    try {
      const data = await deps.api.claim(intentId.value, verifier)

      if (disposed) return

      pollFailures = 0
      // PENDING 只是服务端票据状态，不代表桌面端已被唤起；只有 ATTACHED 起才算「有响应」。
      if (data.state !== 'PENDING') noResponse.value = false
      if (typeof data.expiresAt === 'number' && data.expiresAt > 0) {
        expiresAt.value = data.expiresAt
      }

      if (data.state === 'CLAIMED') {
        const accessToken = data.accessToken ?? ''
        const sessionKey = data.sessionKey ?? ''
        if (accessToken === '' || sessionKey === '') {
          phase.value = DEVICE_LOGIN_PHASE.UNAVAILABLE
          errorKey.value = 'device.login.genericError'
          stopAllTimers()
          return
        }

        state.value = 'CLAIMED'
        phase.value = DEVICE_LOGIN_PHASE.CLAIMED
        stopAllTimers()

        // verifier 已完成使命：清掉内存里的唯一秘密，再交给唯一会话入口。
        verifier = null
        await deps.onAuthorized(accessToken, sessionKey)
        return
      }

      state.value = data.state
      pollInterval.value = normalizeDevicePollDelay(data.pollAfterMs ?? pollInterval.value)
      schedulePoll(pollInterval.value)
    } catch (error) {
      if (disposed) return

      const code = getDeviceLoginErrorCode(error)

      if (code === 50301) {
        phase.value = DEVICE_LOGIN_PHASE.UNAVAILABLE
        errorKey.value = getDeviceLoginErrorMessageKey(code)
        stopAllTimers()
        return
      }

      if (isTerminalClaimError(code)) {
        if (code === 40060) state.value = 'INVALID'
        if (code === 40061) state.value = 'EXPIRED'
        if (code === 40109) state.value = 'DENIED'
        if (code === 40062) state.value = 'DENIED'
        if (code === 40063) state.value = 'DENIED'

        errorKey.value = getDeviceLoginErrorMessageKey(code)
        stopAllTimers()
        return
      }

      // 42901 / 网络 / 5xx：优先按服务端 retryAfterSec 退避，否则指数退避；终态不重试。
      pollFailures += 1
      const retryAfterMs = getDeviceRetryAfterMs(error)
      schedulePoll(retryAfterMs ?? nextDevicePollDelay(pollFailures))
    }
  }

  async function retry(): Promise<void> {
    await start()
  }

  function cancel(): void {
    // 服务端没有 cancel 端点（本批端点范围）；本地停止轮询即可，票按 TTL 过期。
    reset()
  }

  async function exitOtherSession(): Promise<void> {
    if (busy.value) return

    busy.value = true
    errorKey.value = null

    try {
      await deps.onExitOtherSession?.()
      await start()
    } catch (error) {
      errorKey.value = getDeviceLoginErrorMessageKey(error)
    } finally {
      busy.value = false
    }
  }

  function fallback(): void {
    deps.onFallback?.()
  }

  function dispose(): void {
    disposed = true
    stopAllTimers()
    verifier = null
  }

  return {
    phase,
    state,
    intentId,
    matchCode,
    errorKey,
    busy,
    deepLinkOpened,
    noResponse,
    isWaiting,
    isAttached,
    isClaimed,
    isTerminal,
    secondsLeft,
    start,
    retry,
    cancel,
    exitOtherSession,
    fallback,
    dispose,
  }
}
