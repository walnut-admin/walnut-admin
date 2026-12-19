import type { AuthTokenPayload } from '@walnut/api-types'
import type { ComputedRef, Ref } from 'vue'
import type { QrConfirmResponse, QrStatusResponse, QrTicketResponse } from '@/api/auth/qr'
import { computed, ref } from 'vue'
import { getQrErrorCode, getQrErrorMessageKey } from '@/api/auth/qr'

/**
 * Web 扫码登录控制器（计划 §3.3 / §3.6 / §7.3 Q2）：只把服务端状态翻译成页面视图状态。
 * API 与授权回调由调用方注入，可用假 API + 假定时器直接测状态机。
 * 不变量：ticket 只在内存；创建失败（含 50301）不渲染二维码；只认更大 version；
 * APPROVED 不自动登录；exchange 的 40109 不自动重试 / 不静默登出。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

export type QrLoginState = QrStatusResponse['state']

export const QR_LOGIN_PHASE = {
  IDLE: 'idle',
  CREATING: 'creating',
  READY: 'ready',
  UNAVAILABLE: 'unavailable',
} as const

export type IQrLoginPhase = (typeof QR_LOGIN_PHASE)[keyof typeof QR_LOGIN_PHASE]

/** 首次轮询 1.5s（§3.3 / §3.6） */
export const QR_POLL_INITIAL_MS = 1_500
/** 正常轮询间隔 2s */
export const QR_POLL_INTERVAL_MS = 2_000
/** 失败退避基数（2s → 4s → 8s → …，封顶 15s） */
export const QR_POLL_BACKOFF_BASE_MS = 2_000
export const QR_POLL_MAX_BACKOFF_MS = 15_000
/** 轮询总时长上限：`expiresAt + 30s`（§3.3） */
export const QR_POLL_GRACE_MS = 30_000

const TERMINAL_STATES: ReadonlySet<QrLoginState> = new Set([
  'CONSUMED',
  'DENIED',
  'CANCELLED',
  'EXPIRED',
])

export function isTerminalQrState(state: QrLoginState | null): boolean {
  return state !== null && TERMINAL_STATES.has(state)
}

/** 第 n 次连续失败后的下一次延迟（0 = 正常间隔） */
export function nextQrPollDelay(failures: number): number {
  if (failures <= 0) return QR_POLL_INTERVAL_MS

  return Math.min(QR_POLL_BACKOFF_BASE_MS * 2 ** (failures - 1), QR_POLL_MAX_BACKOFF_MS)
}

/** 服务端 `expiresAt` 换算的剩余秒数（向上取整；已过期 = 0） */
export function remainingSeconds(expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 1_000))
}

/**
 * 与服务端 `maskAccountName` 同口径的本地掩码（只用于「是否切换账号」的提示比对）。
 * 服务端只回掩码账号，本地「上次登录账号」是明文 —— 两侧都先掩码再比较。
 */
export function maskUserName(userName: string): string {
  // eslint-disable-next-line no-control-regex -- 与服务端 UA / 账号清洗同口径
  const name = userName.replace(/[\u0000-\u001F\u007F]/g, '').trim()

  if (name === '') return ''
  if (name.length <= 2) return `${name[0]}*`

  return `${name[0]}${'*'.repeat(name.length - 2)}${name[name.length - 1]}`
}

/** 页面展示用的二维码内容（ticket 只在 fragment；不从服务端 qrPayload 之外拼 query） */
export function buildQrPayload(ticket: string): string {
  return `walnut-admin://auth/qr#t=${ticket}`
}

export interface IQrLoginApi {
  create: (input: { replace: boolean }) => Promise<QrTicketResponse>
  status: (ticket: string) => Promise<QrStatusResponse>
  cancel: (ticket: string) => Promise<QrConfirmResponse>
  exchange: (ticket: string) => Promise<AuthTokenPayload>
}

export interface IQrLoginControllerDeps {
  api: IQrLoginApi
  /** exchange 成功后的唯一会话入口（调用方接 `ExecuteCoreFnAfterAuth`） */
  onAuthorized: (
    accessToken: string,
    sessionKey: string,
    sessionExportKey?: string,
  ) => void | Promise<void>
  /** 40109 的「退出当前会话」入口（调用方接 signout API） */
  onExitOtherSession?: () => void | Promise<void>
  /** 创建失败时的「改用密码 / 验证码」入口 */
  onFallback?: () => void
}

export interface IQrLoginController {
  phase: Readonly<Ref<IQrLoginPhase>>
  state: Readonly<Ref<QrLoginState | null>>
  ticket: Readonly<Ref<string | null>>
  qrUrl: Readonly<Ref<string>>
  matchCode: Readonly<Ref<string>>
  approvedAccount: Readonly<Ref<string | null>>
  errorKey: Readonly<Ref<string | null>>
  busy: Readonly<Ref<boolean>>
  hasTicket: Readonly<ComputedRef<boolean>>
  showQrCode: Readonly<ComputedRef<boolean>>
  isApproved: Readonly<ComputedRef<boolean>>
  isTerminal: Readonly<ComputedRef<boolean>>
  secondsLeft: Readonly<ComputedRef<number>>
  qrExpireSeconds: Readonly<Ref<number>>
  create: () => Promise<void>
  exchange: () => Promise<void>
  cancel: () => Promise<void>
  exitOtherSession: () => Promise<void>
  fallback: () => void
  dispose: () => void
}

export function createQrLoginController(deps: IQrLoginControllerDeps): IQrLoginController {
  const phase = ref<IQrLoginPhase>(QR_LOGIN_PHASE.IDLE)
  const state = ref<QrLoginState | null>(null)
  const ticket = ref<string | null>(null)
  const qrUrl = ref('')
  const matchCode = ref('')
  const approvedAccount = ref<string | null>(null)
  const errorKey = ref<string | null>(null)
  const busy = ref(false)
  const expiresAt = ref(0)
  const version = ref(-1)
  const clock = ref(Date.now())
  const qrExpireSeconds = ref(0)

  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let clockTimer: ReturnType<typeof setInterval> | null = null
  let pollFailures = 0
  let disposed = false

  const hasTicket = computed(() => ticket.value !== null)
  const showQrCode = computed(
    () =>
      phase.value === QR_LOGIN_PHASE.READY &&
      hasTicket.value &&
      (state.value === null || state.value === 'PENDING'),
  )
  const isApproved = computed(() => state.value === 'APPROVED')
  const isTerminal = computed(() => isTerminalQrState(state.value))
  const secondsLeft = computed(() => remainingSeconds(expiresAt.value, clock.value))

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

  function startClock(): void {
    stopClock()
    clock.value = Date.now()

    clockTimer = setInterval(() => {
      clock.value = Date.now()

      if (
        expiresAt.value > 0 &&
        clock.value >= expiresAt.value &&
        !isApproved.value &&
        !isTerminal.value
      ) {
        // 服务端确认过期前先本地收敛（WQRCode 的计时器同口径）；刷新后以服务端为准。
        state.value = 'EXPIRED'
        stopPolling()
      }
    }, 1_000)
  }

  function resetView(): void {
    stopPolling()
    stopClock()
    phase.value = QR_LOGIN_PHASE.CREATING
    state.value = null
    ticket.value = null
    qrUrl.value = ''
    matchCode.value = ''
    approvedAccount.value = null
    errorKey.value = null
    expiresAt.value = 0
    version.value = -1
    qrExpireSeconds.value = 0
    pollFailures = 0
  }

  async function create(): Promise<void> {
    if (phase.value === QR_LOGIN_PHASE.CREATING) return

    resetView()

    try {
      // replace=true：同 Web 设备已有活跃票时先取消旧票，保证服务端返回 ticket 原文。
      const data = await deps.api.create({ replace: true })

      if (disposed) return

      if (data.ticket === null || data.ticket === undefined || data.ticket === '') {
        phase.value = QR_LOGIN_PHASE.UNAVAILABLE
        errorKey.value = 'qr.login.unavailable'
        return
      }

      ticket.value = data.ticket
      qrUrl.value = data.qrPayload ?? buildQrPayload(data.ticket)
      matchCode.value = data.matchCode
      expiresAt.value = data.expiresAt
      version.value = data.version
      qrExpireSeconds.value = Math.max(1, remainingSeconds(data.expiresAt, Date.now()))
      phase.value = QR_LOGIN_PHASE.READY

      startClock()
      schedulePoll(QR_POLL_INITIAL_MS)
    } catch (error) {
      if (disposed) return

      // 50301 与任何创建失败都不渲染二维码（§3.3 第 1 条）。
      phase.value = QR_LOGIN_PHASE.UNAVAILABLE
      errorKey.value = getQrErrorMessageKey(error)
    }
  }

  function schedulePoll(delay: number): void {
    stopPolling()

    if (expiresAt.value <= 0) return

    const deadline = expiresAt.value + QR_POLL_GRACE_MS
    const remaining = deadline - Date.now()

    if (remaining <= 0) {
      if (!isTerminal.value && !isApproved.value) state.value = 'EXPIRED'
      return
    }

    pollTimer = setTimeout(
      () => {
        void pollOnce()
      },
      Math.min(delay, remaining),
    )
  }

  async function pollOnce(): Promise<void> {
    pollTimer = null

    if (disposed || ticket.value === null) return
    if (isApproved.value || isTerminal.value) return

    const deadline = expiresAt.value + QR_POLL_GRACE_MS
    if (Date.now() >= deadline) {
      state.value = 'EXPIRED'
      return
    }

    try {
      const data = await deps.api.status(ticket.value)

      if (disposed) return

      pollFailures = 0
      applyStatus(data)

      if (isApproved.value || isTerminal.value) return

      schedulePoll(QR_POLL_INTERVAL_MS)
    } catch (error) {
      if (disposed) return

      const code = getQrErrorCode(error)

      if (code === 50301) {
        phase.value = QR_LOGIN_PHASE.UNAVAILABLE
        errorKey.value = getQrErrorMessageKey(code)
        stopPolling()
        return
      }

      if (code === 40050) {
        state.value = 'EXPIRED'
        errorKey.value = getQrErrorMessageKey(code)
        stopPolling()
        return
      }

      if (code === 40051) {
        state.value = 'EXPIRED'
        stopPolling()
        return
      }

      if (code === 40052) {
        state.value = 'EXPIRED'
        errorKey.value = getQrErrorMessageKey(code)
        stopPolling()
        return
      }

      pollFailures += 1
      errorKey.value = null
      schedulePoll(nextQrPollDelay(pollFailures))
    }
  }

  function applyStatus(data: QrStatusResponse): void {
    // 只认更大 version（§3.3 第 3 条）；乱序 / 重放响应不能把 UI 拉回旧状态。
    if (data.version <= version.value) return

    version.value = data.version
    state.value = data.state

    if (data.state === 'APPROVED') {
      approvedAccount.value = data.approved?.userNameMasked ?? ''
      stopPolling()
      return
    }

    if (isTerminalQrState(data.state)) {
      approvedAccount.value = null
      stopPolling()
    }
  }

  async function exchange(): Promise<void> {
    if (busy.value || ticket.value === null || !isApproved.value) return

    busy.value = true
    errorKey.value = null

    try {
      const data = await deps.api.exchange(ticket.value)

      if (disposed) return

      // 不自己写 token 存储：调用方必须走 `ExecuteCoreFnAfterAuth`（§3.3 第 5 条）。
      // `sessionExportKey` 为新增可选字段：旧服务端响应没有它时不传第三参（保持旧行为 / 旧测试）。
      if (typeof data.sessionExportKey === 'string' && data.sessionExportKey !== '') {
        await deps.onAuthorized(data.accessToken, data.sessionKey, data.sessionExportKey)
      } else {
        await deps.onAuthorized(data.accessToken, data.sessionKey)
      }
    } catch (error) {
      if (disposed) return

      const key = getQrErrorMessageKey(error)
      errorKey.value = key

      if (key === 'qr.login.expired') state.value = 'EXPIRED'
      if (key === 'qr.login.unavailable') phase.value = QR_LOGIN_PHASE.UNAVAILABLE
    } finally {
      busy.value = false
    }
  }

  async function cancel(): Promise<void> {
    if (busy.value || ticket.value === null) return

    busy.value = true
    errorKey.value = null

    try {
      const data = await deps.api.cancel(ticket.value)

      if (disposed) return

      version.value = Math.max(version.value, data.version)
      state.value = data.state
      approvedAccount.value = null
      stopPolling()
    } catch (error) {
      if (disposed) return
      errorKey.value = getQrErrorMessageKey(error)
    } finally {
      busy.value = false
    }
  }

  async function exitOtherSession(): Promise<void> {
    if (busy.value) return

    busy.value = true
    errorKey.value = null

    try {
      await deps.onExitOtherSession?.()
      await create()
    } catch (error) {
      errorKey.value = getQrErrorMessageKey(error)
    } finally {
      busy.value = false
    }
  }

  function fallback(): void {
    deps.onFallback?.()
  }

  function dispose(): void {
    disposed = true
    stopPolling()
    stopClock()
  }

  return {
    phase,
    state,
    ticket,
    qrUrl,
    matchCode,
    approvedAccount,
    errorKey,
    busy,
    hasTicket,
    showQrCode,
    isApproved,
    isTerminal,
    secondsLeft,
    qrExpireSeconds,
    create,
    exchange,
    cancel,
    exitOtherSession,
    fallback,
    dispose,
  }
}
