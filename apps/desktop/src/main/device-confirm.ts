import type {
  IWalnutAdminDesktopApprovePayload,
  IWalnutAdminDesktopIntentDecision,
} from '@walnut/contract/desktop'
import type { KeyObject } from 'node:crypto'
import type { VerifiedDeviceSummary } from './device-summary'
import { WalnutAdminDesktopIntentDecision } from '@walnut/contract/desktop'
import { signDeviceApprove } from './device-key'

/**
 * 原生确认框（ADR 0042 Decision 5 / 计划 §4.7）。
 *
 * 展示字段只来自主进程验签后的服务端摘要；renderer 只能提交 `intentId + decision`，
 * 额外字段（origin / account / matchCode…）在解析层丢弃，绝不拼进对话框。
 * 默认焦点在「拒绝」，超时按拒绝收尾；摘要不可用 / 过期 / 不匹配时只给「拒绝」。
 * 本文件不 import electron：`showDialog` 由主进程注入，单测用替身。
 * LINK: apps/docs/src/zh-CN/content/adr/0042-desktop-quick-login-fixed-port-device-key.md
 */

export const DEVICE_CONFIRM_TIMEOUT_MS = 60_000

/** 按钮文案（顺序即语义：index 0 拒绝，index 1 允许）。 */
export const DEVICE_CONFIRM_BUTTONS = ['拒绝', '允许'] as const

/** 摘要不可用时的固定提示（不含任何 renderer 提供的字符串）。 */
export const DEVICE_CONFIRM_UNVERIFIED_MESSAGE = '无法验证登录请求的来源'

/** 设备密钥不可用时的固定提示。 */
export const DEVICE_CONFIRM_KEY_UNAVAILABLE_MESSAGE = '此设备无法完成快捷登录'

export type DeviceConfirmDialogType = 'none' | 'info' | 'error' | 'question' | 'warning'

/** 原生对话框参数（Electron `MessageBoxOptions` 的最小子集，便于单测替身）。 */
export interface DeviceConfirmDialogOptions {
  type: DeviceConfirmDialogType
  title: string
  message: string
  detail?: string
  buttons: string[]
  defaultId: number
  cancelId: number
  noLink: boolean
}

export interface DeviceConfirmDialogResult {
  response: number
}

export type ShowDeviceDialog = (
  options: DeviceConfirmDialogOptions,
) => Promise<DeviceConfirmDialogResult>

/** 主进程持有的设备密钥（私钥不得越过主进程边界）。 */
export interface DeviceConfirmKey {
  keyId: string
  privateKey: KeyObject
}

/** 主进程维护的一条「已下发但未处理」的 intent。 */
export interface DeviceConfirmPending {
  intentId: string
  challenge: string
  ref: string
  /** 本地过期时间（来自已验签摘要；摘要不可用时为收到时间 + 宽限窗口）。 */
  expiresAt: number
  /** 已验签摘要；null 表示摘要不可用（只显示 intentId + 拒绝）。 */
  summary: VerifiedDeviceSummary | null
  /** 摘要不可用的分类（日志 / 降级文案用，不展示细节）。 */
  summaryReason?: string | null
}

export type DeviceConfirmFailureReason =
  | 'expired'
  | 'key-unavailable'
  | 'sign-failed'
  | 'dialog-error'
  | 'summary-unavailable'

export interface DeviceConfirmSuccess {
  ok: true
  intentId: string
  challenge: string
  decision: IWalnutAdminDesktopIntentDecision
  issuedAt: number
  keyId: string
  /** base64url(Ed25519(approve text))，由 renderer 原样提交给服务端 approve / deny 端点 */
  signature: string
  /** 已验签摘要的指纹；摘要不可用时为 null（仅用于主进程关联，不是凭据） */
  summaryFingerprint: string | null
}

export interface DeviceConfirmFailure {
  ok: false
  reason: DeviceConfirmFailureReason
}

export type DeviceConfirmResult = DeviceConfirmSuccess | DeviceConfirmFailure

export interface DeviceConfirmDependencies {
  showDialog: ShowDeviceDialog
  /** 每次弹框时读取：密钥可能在启动后变为不可用（safeStorage 状态 / 文件损坏） */
  getDeviceKey: () => DeviceConfirmKey | null
  now?: () => number
  timeoutMs?: number
  /** 时间展示（默认本地化）；测试可注入稳定格式 */
  formatTime?: (value: number) => string
  log?: (message: string) => void
}

function formatDefaultTime(value: number): string {
  return new Date(value).toLocaleString('zh-CN', { hour12: false })
}

/**
 * 展示字段清洗：去掉控制字符与换行，避免服务端签过的 UA / 站点串伪造对话框行。
 * 只影响展示；被签载荷与 fingerprint 保持原样。
 */
function displayText(value: string, fallback: string): string {
  // eslint-disable-next-line no-control-regex -- 与 UA 清洗同口径（C0 + DEL + C1）
  const cleaned = value.replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').trim()
  return cleaned === '' ? fallback : cleaned
}

function isUsableSummary(
  pending: DeviceConfirmPending,
  now: number,
): pending is DeviceConfirmPending & { summary: VerifiedDeviceSummary } {
  const summary = pending.summary
  if (summary === null) return false
  if (summary.payload.intentId !== pending.intentId) return false
  if (summary.payload.challenge !== pending.challenge) return false
  if (summary.payload.expiresAt <= now) return false
  return true
}

/**
 * 构造确认框。`allowApprove` 为 false 时只给「拒绝」：
 * 摘要不可用、过期、intent/challenge 不匹配、设备密钥不可用、或 renderer 请求的是拒绝。
 */
export function buildDeviceConfirmDialog(
  pending: DeviceConfirmPending,
  requestedDecision: IWalnutAdminDesktopIntentDecision,
  options: {
    keyAvailable: boolean
    now: number
    formatTime?: (value: number) => string
  },
): DeviceConfirmDialogOptions {
  const formatTime = options.formatTime ?? formatDefaultTime

  if (!isUsableSummary(pending, options.now)) {
    return {
      type: 'warning',
      title: '确认桌面登录',
      message: DEVICE_CONFIRM_UNVERIFIED_MESSAGE,
      detail:
        `intentId：${pending.intentId}\n\n` +
        '服务端摘要无法验证（已过期或签名无效）。为避免钓鱼攻击，本次请求只能拒绝。',
      buttons: [DEVICE_CONFIRM_BUTTONS[0]],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }
  }

  const { payload } = pending.summary

  if (!options.keyAvailable) {
    return {
      type: 'error',
      title: '确认桌面登录',
      message: DEVICE_CONFIRM_KEY_UNAVAILABLE_MESSAGE,
      detail:
        `intentId：${pending.intentId}\n\n` +
        '设备密钥不可用（安全存储未就绪或被禁用）。本次请求只能拒绝，请改用密码 / 验证码登录。',
      buttons: [DEVICE_CONFIRM_BUTTONS[0]],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }
  }

  const allowApprove = requestedDecision === WalnutAdminDesktopIntentDecision.APPROVE
  const remainingSeconds = Math.max(0, Math.ceil((payload.expiresAt - options.now) / 1000))
  const account = payload.confirmer?.userNameMasked ?? '确认账号待绑定'
  const origin = displayText(payload.origin, '未知站点')
  const uaLabel = displayText(payload.uaLabel, '未知')
  const region = displayText(payload.region, '未知')

  return {
    type: 'question',
    title: '确认桌面登录',
    message: `来自 ${origin} 的登录请求`,
    detail: [
      `站点：${origin}`,
      `浏览器 / 系统：${uaLabel}`,
      `地点：${region}`,
      `匹配码：${displayText(payload.matchCode, '未知')}`,
      `发起时间：${formatTime(payload.createdAt)}`,
      `有效期至：${formatTime(payload.expiresAt)}（剩余 ${remainingSeconds}s）`,
      `账号：${displayText(account, '确认账号待绑定')}`,
    ].join('\n'),
    buttons: allowApprove ? [...DEVICE_CONFIRM_BUTTONS] : [DEVICE_CONFIRM_BUTTONS[0]],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  }
}

interface DialogOutcome {
  response: number
  timedOut: boolean
}

/** 给 `showMessageBox` 套一个超时：超时按拒绝收尾（Electron 没有关闭原生框的 API）。 */
async function showDialogWithTimeout(
  showDialog: ShowDeviceDialog,
  options: DeviceConfirmDialogOptions,
  timeoutMs: number,
): Promise<DialogOutcome> {
  if (timeoutMs <= 0) {
    const result = await showDialog(options)
    return { response: result.response, timedOut: false }
  }

  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<DialogOutcome>((resolvePromise) => {
    timer = setTimeout(resolvePromise, timeoutMs, { response: 0, timedOut: true })
    timer.unref?.()
  })

  try {
    return await Promise.race([
      showDialog(options).then((result): DialogOutcome => ({
        response: result.response,
        timedOut: false,
      })),
      timeout,
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * 弹原生确认框并签名；调用方只对内存集合里的 intent 调用它。
 * 过期 / 密钥不可用 / 载荷非法 / 对话框异常一律 fail-closed（不产生 approve）。
 */
export async function confirmDeviceIntent(
  pending: DeviceConfirmPending,
  requestedDecision: IWalnutAdminDesktopIntentDecision,
  dependencies: DeviceConfirmDependencies,
): Promise<DeviceConfirmResult> {
  const now = dependencies.now ?? Date.now
  const timeoutMs = dependencies.timeoutMs ?? DEVICE_CONFIRM_TIMEOUT_MS
  const log = dependencies.log ?? (() => {})

  if (now() >= pending.expiresAt) {
    log(`[desktop/device-confirm] rejected reason=expired ref=${pending.ref}`)
    return { ok: false, reason: 'expired' }
  }

  const key = dependencies.getDeviceKey()
  const dialog = buildDeviceConfirmDialog(pending, requestedDecision, {
    keyAvailable: key !== null,
    now: now(),
    ...(dependencies.formatTime === undefined ? {} : { formatTime: dependencies.formatTime }),
  })

  let outcome: DialogOutcome
  try {
    outcome = await showDialogWithTimeout(dependencies.showDialog, dialog, timeoutMs)
  } catch {
    log(`[desktop/device-confirm] rejected reason=dialog-error ref=${pending.ref}`)
    return { ok: false, reason: 'dialog-error' }
  }

  if (outcome.timedOut) {
    log(`[desktop/device-confirm] timeout decision=deny ref=${pending.ref}`)
  }

  const issuedAt = now()
  if (issuedAt >= pending.expiresAt) {
    log(`[desktop/device-confirm] rejected reason=expired-after-dialog ref=${pending.ref}`)
    return { ok: false, reason: 'expired' }
  }

  if (key === null) {
    log(`[desktop/device-confirm] rejected reason=key-unavailable ref=${pending.ref}`)
    return { ok: false, reason: 'key-unavailable' }
  }

  const usableSummary = isUsableSummary(pending, issuedAt) ? pending.summary : null
  const approvePressed = dialog.buttons.length > 1 && outcome.response === 1
  const decision =
    approvePressed &&
    usableSummary !== null &&
    requestedDecision === WalnutAdminDesktopIntentDecision.APPROVE
      ? WalnutAdminDesktopIntentDecision.APPROVE
      : WalnutAdminDesktopIntentDecision.DENY

  const payload: IWalnutAdminDesktopApprovePayload = {
    intentId: pending.intentId,
    challenge: pending.challenge,
    decision,
    issuedAt,
  }

  try {
    const signature = signDeviceApprove(key.privateKey, payload)

    return {
      ok: true,
      intentId: payload.intentId,
      challenge: payload.challenge,
      decision,
      issuedAt,
      keyId: key.keyId,
      signature,
      summaryFingerprint: usableSummary?.fingerprint ?? null,
    }
  } catch {
    log(`[desktop/device-confirm] rejected reason=sign-failed ref=${pending.ref}`)
    return { ok: false, reason: 'sign-failed' }
  }
}

const BASE64URL_PATTERN = /^[\w-]+$/

/**
 * 解析 renderer 经 IPC 提交的确认请求：**只读 `intentId + decision`**，
 * 其余键（origin / account / matchCode / 任何展示字段）一律丢弃。
 */
export function parseDeviceConfirmRequest(
  value: unknown,
): { intentId: string; decision: IWalnutAdminDesktopIntentDecision } | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null

  const record = value as Record<string, unknown>
  const intentId = record.intentId
  const decision = record.decision

  if (
    typeof intentId !== 'string' ||
    intentId.length === 0 ||
    intentId.length > 128 ||
    !BASE64URL_PATTERN.test(intentId)
  ) {
    return null
  }
  if (
    decision !== WalnutAdminDesktopIntentDecision.APPROVE &&
    decision !== WalnutAdminDesktopIntentDecision.DENY
  ) {
    return null
  }

  return { intentId, decision }
}
