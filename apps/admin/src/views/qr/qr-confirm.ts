import type { IWalnutAdminRealm } from '@walnut/contract'
import type { ComputedRef, Ref } from 'vue'
import type { QrConfirmResponse, QrScanResponse } from '@/api/auth/qr'
import { Realm } from '@walnut/contract'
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

/** 确认页展示当前账号域：admin / app / 未知（AT 缺 claim）文案 key */
export type QrConfirmRealmLabelKey =
  | 'qr.confirm.realm.admin'
  | 'qr.confirm.realm.app'
  | 'qr.confirm.realm.unknown'

export function resolveQrConfirmRealmLabelKey(
  realm: IWalnutAdminRealm | null | undefined,
): QrConfirmRealmLabelKey {
  if (realm === Realm.ADMIN) return 'qr.confirm.realm.admin'
  if (realm === Realm.APP) return 'qr.confirm.realm.app'
  return 'qr.confirm.realm.unknown'
}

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
  /** 当前持有的 ticket（只在内存；终态 / 出错 / dispose 后清空） */
  ticket: Readonly<Ref<string | null>>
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
  const clock = ref(Date.now())
  const ticket = ref<string | null>(null)

  let clockTimer: ReturnType<typeof setInterval> | null = null
  let loadGeneration = 0
  let disposed = false

  // busy 由 phase 派生，不在多个异步分支里手工置位/复位（避免 load(null) /
  // supersede / dispose 路径遗留 busy=true 卡死按钮）。
  const busy = computed(() => phase.value === 'loading' || phase.value === 'submitting')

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
    const generation = ++loadGeneration
    ticket.value = nextTicket
    scan.value = null
    errorKey.value = null

    if (nextTicket === null || nextTicket === '') {
      ticket.value = null
      phase.value = 'error'
      errorKey.value = 'qr.confirm.missingTicket'
      return
    }

    phase.value = 'loading'

    try {
      const data = await deps.api.scan(nextTicket)

      // 后到的 load（例如确认页已挂载时又收到新深链）取代旧请求，旧响应不再覆盖状态。
      if (disposed || generation !== loadGeneration) return

      scan.value = data
      phase.value = 'ready'
      startClock()
    } catch (error) {
      if (disposed || generation !== loadGeneration) return

      // 出错即清除内存里的 ticket：失败票不再保留给后续 confirm 请求。
      ticket.value = null
      phase.value = 'error'
      errorKey.value = getQrConfirmErrorMessageKey(error)
    }
  }

  async function decide(decision: 'approve' | 'deny'): Promise<void> {
    const currentTicket = ticket.value
    if (currentTicket === null || phase.value !== 'ready') return

    const generation = loadGeneration
    phase.value = 'submitting'
    errorKey.value = null

    try {
      const data = await deps.api.confirm({ ticket: currentTicket, decision })

      if (disposed || generation !== loadGeneration) return

      phase.value = decision === 'approve' ? 'approved' : 'denied'
      scan.value = scan.value === null ? null : { ...scan.value, ...data }
      // 终态用后即焚：ticket 不再留在控制器内存里。
      ticket.value = null
      stopClock()
    } catch (error) {
      if (disposed || generation !== loadGeneration) return

      // 失败回到 ready：确认页保留服务端事实，允许重试 / 重新扫码；不把票自动消费。
      phase.value = 'ready'
      errorKey.value = getQrConfirmErrorMessageKey(error)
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
    loadGeneration += 1
    ticket.value = null
    scan.value = null
    errorKey.value = null
    phase.value = 'idle'
    stopClock()
  }

  return {
    phase,
    scan,
    errorKey,
    busy,
    ticket,
    secondsLeft,
    defaultFocus: QR_CONFIRM_DEFAULT_FOCUS,
    load,
    approve,
    deny,
    dispose,
  }
}
