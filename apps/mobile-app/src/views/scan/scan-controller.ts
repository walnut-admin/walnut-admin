import type { ComputedRef, Ref } from 'vue'
import type { QrApi, QrConfirmDecision, QrScanResponse } from '@/api/qr'
import type { QrCaptureResult, QrCaptureSource, QrScanner } from '@/qr/scanner'
import { computed, ref } from 'vue'
import { describeMobileQrError, toMobileQrError } from '@/api/qr'
import { describeQrPayloadFailure, parseQrLoginPayload } from '@/qr/payload'

/**
 * 扫码确认控制器（M2；计划 §3.4 / §7.5 M2）。
 * 状态机：idle → capturing → scanning → confirm → submitting → approved / denied。
 * 页面只消费 `scan`（QrScanResponse 白名单投影），**不持有** Web AT / RT / sessionKey；
 * ticket 只在内存，不写 storage / URL；默认动作是「拒绝」；取图 / 解码走注入接缝。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

export type QrScanPhase =
  | 'idle'
  | 'capturing'
  | 'scanning'
  | 'confirm'
  | 'submitting'
  | 'approved'
  | 'denied'

export type QrScanErrorCode =
  | 'PERMISSION_DENIED'
  | 'SCANNER_UNAVAILABLE'
  | 'DECODE_FAILED'
  | 'PAYLOAD_INVALID'
  | 'SESSION_ENDED'
  | ReturnType<typeof toMobileQrError>['code']

/** 默认焦点 = 拒绝（§3.4：确认是显式高风险动作） */
export const QR_SCAN_DEFAULT_FOCUS = 'deny' as const
/** 「拒绝」按钮的 DOM id；组件与单测共用，避免焦点落点漂移 */
export const QR_SCAN_DENY_BUTTON_ID = 'qr-scan-deny'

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

/**
 * 把服务端响应收敛为确认页字段。ticket / AT / RT / sessionKey 一律不投影；
 * 额外字段在对象构造时被丢弃，不依赖调用方自觉。
 */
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

/** 默认焦点落点：给「拒绝」按钮 `focus()`（找不到节点时返回 false，不抛） */
export function focusQrDenyButton(doc: Document | undefined = globalThis.document): boolean {
  const element = doc?.getElementById(QR_SCAN_DENY_BUTTON_ID)

  if (element === null || element === undefined) return false

  element.focus()
  return true
}

export interface QrScanControllerDeps {
  api: Pick<QrApi, 'scan' | 'confirm'>
  scanner: Pick<QrScanner, 'capture'>
  /** 图片 URL → 二维码文本；注入 `decodeQrImageUrl`（单测返回固定 payload）。 */
  decode: (imageUrl: string) => Promise<string | null>
  now?: () => number
  /** 确认成功后的回调（页面用它回首页）；控制器自身不改路由。 */
  onApproved?: () => void
  /** 会话被 HTTP 层清掉时返回 false（40109 / 40122 等）；页面据此提供重新登录出口。 */
  isSessionAlive?: () => boolean
}

export interface QrScanController {
  phase: Readonly<Ref<QrScanPhase>>
  scan: Readonly<Ref<QrScanView | null>>
  error: Readonly<Ref<string>>
  errorCode: Readonly<Ref<QrScanErrorCode | null>>
  permissionDeniedSource: Readonly<Ref<QrCaptureSource | null>>
  sessionEnded: Readonly<Ref<boolean>>
  busy: Readonly<ComputedRef<boolean>>
  secondsLeft: Readonly<ComputedRef<number>>
  defaultFocus: typeof QR_SCAN_DEFAULT_FOCUS
  start: (source?: QrCaptureSource) => Promise<void>
  approve: () => Promise<void>
  deny: () => Promise<void>
  reset: () => void
  dispose: () => void
}

function captureFailureMessage(
  result: Extract<QrCaptureResult, { status: 'permission-denied' }>,
): string {
  return result.source === 'camera'
    ? '相机权限未开启。可在系统设置中允许相机，或改从相册选择二维码截图。'
    : '相册权限未开启。请在系统设置中允许访问照片后重试。'
}

export function createQrScanController(deps: QrScanControllerDeps): QrScanController {
  const phase = ref<QrScanPhase>('idle')
  const scan = ref<QrScanView | null>(null)
  const error = ref('')
  const errorCode = ref<QrScanErrorCode | null>(null)
  const permissionDeniedSource = ref<QrCaptureSource | null>(null)
  const sessionEnded = ref(false)
  const clock = ref((deps.now ?? (() => Date.now()))())

  let ticket: string | null = null
  let clockTimer: ReturnType<typeof setInterval> | null = null
  let disposed = false

  const busy = computed(
    () => phase.value === 'capturing' || phase.value === 'scanning' || phase.value === 'submitting',
  )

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

  function fail(code: QrScanErrorCode, message: string): void {
    phase.value = 'idle'
    errorCode.value = code
    error.value = message
    sessionEnded.value = deps.isSessionAlive !== undefined && !deps.isSessionAlive()
  }

  function clearFeedback(): void {
    error.value = ''
    errorCode.value = null
    permissionDeniedSource.value = null
    sessionEnded.value = false
  }

  async function start(source: QrCaptureSource = 'camera'): Promise<void> {
    if (busy.value || phase.value === 'confirm') return

    clearFeedback()
    phase.value = 'capturing'

    let capture: QrCaptureResult
    try {
      capture = await deps.scanner.capture(source)
    } catch (reason) {
      fail('SCANNER_UNAVAILABLE', reason instanceof Error ? reason.message : String(reason))
      return
    }

    if (disposed) return

    if (capture.status === 'cancelled') {
      phase.value = 'idle'
      return
    }

    if (capture.status === 'permission-denied') {
      permissionDeniedSource.value = capture.source
      fail('PERMISSION_DENIED', captureFailureMessage(capture))
      return
    }

    if (capture.status === 'unavailable') {
      fail(
        'SCANNER_UNAVAILABLE',
        source === 'camera'
          ? '无法打开相机，请重试或改从相册选择二维码截图。'
          : '无法打开相册，请稍后重试。',
      )
      return
    }

    phase.value = 'scanning'

    let text: string | null
    try {
      text = await deps.decode(capture.imageUrl)
    } catch {
      text = null
    }

    if (disposed) return

    if (text === null || text === '') {
      fail('DECODE_FAILED', '未识别到二维码，请对准二维码重试，或从相册选择清晰截图。')
      return
    }

    const parsed = parseQrLoginPayload(text)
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
      const qrError = toMobileQrError(reason)
      fail(qrError.code, describeMobileQrError(qrError))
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
      const qrError = toMobileQrError(reason)
      errorCode.value = qrError.code
      error.value = describeMobileQrError(qrError)
      sessionEnded.value = deps.isSessionAlive !== undefined && !deps.isSessionAlive()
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
    permissionDeniedSource,
    sessionEnded,
    busy,
    secondsLeft,
    defaultFocus: QR_SCAN_DEFAULT_FOCUS,
    start,
    approve: () => decide('approve'),
    deny: () => decide('deny'),
    reset,
    dispose,
  }
}
