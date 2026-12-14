import type { ComputedRef, Ref } from 'wevu'
import type { QrScanner } from './scanner'
import type { QrApi, QrConfirmDecision, QrScanResponse } from '@/api/qr'
import { computed, ref } from 'wevu'
import { describeMiniAppQrError, toMiniAppQrError } from '@/api/qr'
import { describeQrPayloadFailure, parseQrLoginPayload } from '@/qr/payload'
import { QR_PERMISSION_DENIED_MESSAGE } from './scanner'

/**
 * 扫码确认控制器：idle → scanning → confirm → submitting → approved / denied。
 * 确认页只投影服务端白名单字段，不持有 Web AT/RT；ticket 只在闭包内存；
 * 默认决策 deny（小程序无 focus()，语义落在「拒绝按钮首位」）；取图 / API 全部注入。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

export type QrScanPhase = 'idle' | 'scanning' | 'confirm' | 'submitting' | 'approved' | 'denied'

export type QrScanErrorCode =
  | 'PERMISSION_DENIED'
  | 'SCANNER_UNAVAILABLE'
  | 'DECODE_FAILED'
  | 'PAYLOAD_INVALID'
  | ReturnType<typeof toMiniAppQrError>['code']

/** 默认决策 = 拒绝（确认是显式高风险动作，不提供「回车即批准」）。 */
export const QR_SCAN_DEFAULT_DECISION = 'deny' as const

/** 确认页展示字段（白名单）：即使服务端 / 中间层多塞 token 字段也不会进 UI。 */
export interface QrScanView {
  state: string
  version: number
  matchCode: string
  origin: string
  uaLabel: string
  region: string | null
  createdAt: number
  expiresAt: number
  account: {
    userNameMasked: string
  }
}

/** 把服务端响应收敛为确认页字段；额外字段在对象构造时被丢弃。 */
export function sanitizeQrScanResponse(response: QrScanResponse): QrScanView {
  const raw = response as Partial<QrScanResponse>
  const account = raw.account as Partial<QrScanResponse['account']> | undefined

  return {
    state: raw.state ?? 'PENDING',
    version: typeof raw.version === 'number' ? raw.version : 0,
    matchCode: raw.matchCode ?? '',
    origin: raw.origin ?? '',
    uaLabel: raw.uaLabel ?? '',
    region: raw.region ?? null,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    expiresAt: typeof raw.expiresAt === 'number' ? raw.expiresAt : 0,
    account: {
      userNameMasked: account?.userNameMasked ?? '',
    },
  }
}

/** 这些错误说明本端会话已不可用：页面应提供「重新登录」出口。 */
const SESSION_ENDING_CODES: ReadonlySet<QrScanErrorCode> = new Set([
  'SESSION_ENDED',
  'CLIENT_MISMATCH',
  'DUPLICATE_AUTH',
])

export interface QrScanControllerDeps {
  api: Pick<QrApi, 'scan' | 'confirm'>
  scanner: Pick<QrScanner, 'scan'>
  now?: () => number
  /** 确认成功后的回调（页面据此返回上一页）；控制器自身不改路由。 */
  onApproved?: () => void
  /** 会话被 HTTP 层清掉时返回 false（40109 / 40122 等）。 */
  isSessionAlive?: () => boolean
}

export interface QrScanController {
  phase: Readonly<Ref<QrScanPhase>>
  scan: Readonly<Ref<QrScanView | null>>
  error: Readonly<Ref<string>>
  errorCode: Readonly<Ref<QrScanErrorCode | null>>
  sessionEnded: Readonly<Ref<boolean>>
  /** 用户在微信扫码界面取消（不是错误；页面给一条轻提示）。 */
  cancelled: Readonly<Ref<boolean>>
  busy: Readonly<ComputedRef<boolean>>
  secondsLeft: Readonly<ComputedRef<number>>
  defaultDecision: typeof QR_SCAN_DEFAULT_DECISION
  start: () => Promise<void>
  approve: () => Promise<void>
  deny: () => Promise<void>
  reset: () => void
  dispose: () => void
}

export function createQrScanController(deps: QrScanControllerDeps): QrScanController {
  const phase = ref<QrScanPhase>('idle')
  const scan = ref<QrScanView | null>(null)
  const error = ref('')
  const errorCode = ref<QrScanErrorCode | null>(null)
  const sessionEnded = ref(false)
  const cancelled = ref(false)
  const clock = ref((deps.now ?? (() => Date.now()))())

  // ticket 只活在这个闭包里：不返回、不落 storage、不拼 URL。
  let ticket: string | null = null
  let clockTimer: ReturnType<typeof setInterval> | null = null
  let disposed = false

  const busy = computed(() => phase.value === 'scanning' || phase.value === 'submitting')

  const secondsLeft = computed(() => {
    const expiresAt = scan.value?.expiresAt ?? 0
    return expiresAt <= 0 ? 0 : Math.max(0, Math.ceil((expiresAt - clock.value) / 1_000))
  })

  function stopClock(): void {
    if (clockTimer !== null) {
      clearInterval(clockTimer)
      clockTimer = null
    }
  }

  function startClock(): void {
    stopClock()
    clock.value = (deps.now ?? (() => Date.now()))()
    clockTimer = setInterval(() => {
      clock.value = (deps.now ?? (() => Date.now()))()
    }, 1_000)
  }

  function clearFeedback(): void {
    error.value = ''
    errorCode.value = null
    sessionEnded.value = false
    cancelled.value = false
  }

  function fail(code: QrScanErrorCode, message: string): void {
    phase.value = 'idle'
    errorCode.value = code
    error.value = message
    sessionEnded.value =
      SESSION_ENDING_CODES.has(code) ||
      (deps.isSessionAlive !== undefined && !deps.isSessionAlive())
  }

  async function start(): Promise<void> {
    if (busy.value || phase.value === 'confirm') return

    clearFeedback()
    phase.value = 'scanning'

    let capture
    try {
      capture = await deps.scanner.scan()
    } catch (reason) {
      fail('SCANNER_UNAVAILABLE', reason instanceof Error ? reason.message : String(reason))
      return
    }

    if (disposed) return

    if (capture.status === 'cancelled') {
      phase.value = 'idle'
      cancelled.value = true
      return
    }

    if (capture.status === 'permission-denied') {
      fail('PERMISSION_DENIED', QR_PERMISSION_DENIED_MESSAGE)
      return
    }

    if (capture.status === 'unavailable') {
      fail(
        'SCANNER_UNAVAILABLE',
        capture.message.startsWith('无法打开扫码')
          ? capture.message
          : `无法打开扫码：${capture.message}`,
      )
      return
    }

    if (capture.text.trim() === '') {
      fail('DECODE_FAILED', '未识别到二维码内容，请重新扫描，或从相册选择清晰截图。')
      return
    }

    const parsed = parseQrLoginPayload(capture.text)
    if (!parsed.ok) {
      fail('PAYLOAD_INVALID', describeQrPayloadFailure(parsed.reason))
      return
    }

    ticket = parsed.ticket

    try {
      const response = await deps.api.scan(ticket)

      if (disposed) return

      scan.value = sanitizeQrScanResponse(response)
      phase.value = 'confirm'
      startClock()
    } catch (reason) {
      ticket = null
      const qrError = toMiniAppQrError(reason)
      fail(qrError.code, describeMiniAppQrError(qrError))
    }
  }

  async function decide(decision: QrConfirmDecision): Promise<void> {
    if (ticket === null || phase.value !== 'confirm') return

    phase.value = 'submitting'
    error.value = ''
    errorCode.value = null

    try {
      const response = await deps.api.confirm({ ticket, decision })

      if (disposed) return

      if (scan.value !== null) {
        scan.value = {
          ...scan.value,
          state: response.state,
          version: response.version,
        }
      }

      stopClock()
      // 票据已被确认端消费 / 拒绝：本端不再保留原文。
      ticket = null
      phase.value = decision === 'approve' ? 'approved' : 'denied'

      if (decision === 'approve') {
        deps.onApproved?.()
      }
    } catch (reason) {
      // 失败回到确认页：保留服务端事实，不自动消费 / 重试。
      phase.value = 'confirm'
      const qrError = toMiniAppQrError(reason)
      errorCode.value = qrError.code
      error.value = describeMiniAppQrError(qrError)
      sessionEnded.value =
        SESSION_ENDING_CODES.has(qrError.code) ||
        (deps.isSessionAlive !== undefined && !deps.isSessionAlive())
    }
  }

  function reset(): void {
    if (phase.value === 'submitting') return
    stopClock()
    ticket = null
    scan.value = null
    phase.value = 'idle'
    clearFeedback()
  }

  function dispose(): void {
    disposed = true
    stopClock()
    ticket = null
  }

  return {
    phase,
    scan,
    error,
    errorCode,
    sessionEnded,
    cancelled,
    busy,
    secondsLeft,
    defaultDecision: QR_SCAN_DEFAULT_DECISION,
    start,
    approve: () => decide('approve'),
    deny: () => decide('deny'),
    reset,
    dispose,
  }
}
