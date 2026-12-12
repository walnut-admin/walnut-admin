import type { ComputedRef, Ref } from 'vue'
import type { QrConfirmResponse, QrScanResponse } from '@/api/auth/qr'
import { computed, ref } from 'vue'
import { getQrErrorCode } from '@/api/auth/qr'

/**
 * QR 确认页控制器（计划 §3.4 / §7.3 Q2）：只消费服务端 QrScanResponse，不持有 Web AT/RT。
 * 默认焦点固定在「拒绝」，approve/deny 都是显式 decision；纯函数可在 jsdom 里直接验证。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

export type QrConfirmPhase =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'submitting'
  | 'approved'
  | 'denied'
  | 'error'

/** 默认焦点 = 拒绝（§3.4；确认是显式高风险动作） */
export const QR_CONFIRM_DEFAULT_FOCUS = 'deny' as const
/** 「拒绝」按钮的 DOM id；组件与单测共用，避免焦点落点漂移 */
export const QR_CONFIRM_DENY_BUTTON_ID = 'qr-confirm-deny'

const CONFIRM_ERROR_MESSAGE_KEYS: Readonly<Record<number, string>> = {
  40050: 'qr.confirm.invalid',
  40051: 'qr.confirm.expired',
  40052: 'qr.confirm.stateConflict',
  40053: 'qr.confirm.stateConflict',
  40054: 'qr.confirm.scannerMismatch',
  40055: 'qr.confirm.invalid',
  40056: 'qr.confirm.invalid',
  40057: 'qr.confirm.rateLimited',
  40109: 'qr.confirm.duplicateAuth',
  50301: 'qr.confirm.unavailable',
}

export const QR_CONFIRM_GENERIC_ERROR_KEY = 'qr.confirm.genericError'

export function getQrConfirmErrorMessageKey(errorOrCode: unknown): string {
  const code = typeof errorOrCode === 'number' ? errorOrCode : getQrErrorCode(errorOrCode)
  return code === undefined
    ? QR_CONFIRM_GENERIC_ERROR_KEY
    : (CONFIRM_ERROR_MESSAGE_KEYS[code] ?? QR_CONFIRM_GENERIC_ERROR_KEY)
}

/**
 * 从确认页 URL fragment 读取 ticket：`#t=<ticket>`（可与其他 fragment 参数并存）。
 * 只接受 fragment —— query / path 会把 ticket 送进请求行与 Referrer，计划 §3.3 明确禁止。
 */
export function parseQrConfirmTicket(hash: string | null | undefined): string | null {
  if (hash === null || hash === undefined || hash === '') return null

  const normalized = hash.startsWith('#') ? hash.slice(1) : hash
  const ticket = new URLSearchParams(normalized).get('t')?.trim()

  return ticket === undefined || ticket === '' ? null : ticket
}

/** 默认焦点落点：给「拒绝」按钮 `focus()`（找不到节点时返回 false，不抛） */
export function focusDenyButton(doc: Document | undefined = globalThis.document): boolean {
  const element = doc?.getElementById(QR_CONFIRM_DENY_BUTTON_ID)

  if (element === null || element === undefined) return false

  element.focus()
  return true
}

export interface IQrConfirmApi {
  scan: (ticket: string) => Promise<QrScanResponse>
  confirm: (input: { ticket: string; decision: 'approve' | 'deny' }) => Promise<QrConfirmResponse>
}

export interface IQrConfirmControllerDeps {
  api: IQrConfirmApi
}

export interface IQrConfirmController {
  phase: Readonly<Ref<QrConfirmPhase>>
  scan: Readonly<Ref<QrScanResponse | null>>
  errorKey: Readonly<Ref<string | null>>
  busy: Readonly<Ref<boolean>>
  secondsLeft: Readonly<ComputedRef<number>>
  defaultFocus: typeof QR_CONFIRM_DEFAULT_FOCUS
  load: (ticket: string | null) => Promise<void>
  approve: () => Promise<void>
  deny: () => Promise<void>
  dispose: () => void
}

export function createQrConfirmController(deps: IQrConfirmControllerDeps): IQrConfirmController {
  const phase = ref<QrConfirmPhase>('idle')
  const scan = ref<QrScanResponse | null>(null)
  const errorKey = ref<string | null>(null)
  const busy = ref(false)
  const clock = ref(Date.now())

  let ticket: string | null = null
  let clockTimer: ReturnType<typeof setInterval> | null = null
  let disposed = false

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
    clock.value = Date.now()
    clockTimer = setInterval(() => {
      clock.value = Date.now()
    }, 1_000)
  }

  async function load(nextTicket: string | null): Promise<void> {
    stopClock()
    ticket = nextTicket
    scan.value = null
    errorKey.value = null

    if (ticket === null || ticket === '') {
      phase.value = 'error'
      errorKey.value = 'qr.confirm.missingTicket'
      return
    }

    phase.value = 'loading'
    busy.value = true

    try {
      const data = await deps.api.scan(ticket)

      if (disposed) return

      scan.value = data
      phase.value = 'ready'
      startClock()
    } catch (error) {
      if (disposed) return

      phase.value = 'error'
      errorKey.value = getQrConfirmErrorMessageKey(error)
    } finally {
      busy.value = false
    }
  }

  async function decide(decision: 'approve' | 'deny'): Promise<void> {
    if (ticket === null || phase.value !== 'ready') return

    phase.value = 'submitting'
    busy.value = true
    errorKey.value = null

    try {
      const data = await deps.api.confirm({ ticket, decision })

      if (disposed) return

      phase.value = decision === 'approve' ? 'approved' : 'denied'
      scan.value = scan.value === null ? null : { ...scan.value, ...data }
      stopClock()
    } catch (error) {
      if (disposed) return

      // 失败回到 ready：确认页保留服务端事实，允许重试 / 重新扫码；不把票自动消费。
      phase.value = 'ready'
      errorKey.value = getQrConfirmErrorMessageKey(error)
    } finally {
      busy.value = false
    }
  }

  async function approve(): Promise<void> {
    await decide('approve')
  }

  async function deny(): Promise<void> {
    await decide('deny')
  }

  function dispose(): void {
    disposed = true
    stopClock()
  }

  return {
    phase,
    scan,
    errorKey,
    busy,
    secondsLeft,
    defaultFocus: QR_CONFIRM_DEFAULT_FOCUS,
    load,
    approve,
    deny,
    dispose,
  }
}
