import type { ErrorAction, ErrorResolution, ErrorSeverity } from '@walnut/error-presentation'
import type { MiniAppDevicePageId } from './error-presentation'
import { getDeviceId } from '@/api/auth-token'
import { getCurrentRoute } from '@/pages/login/guard'
import {
  MINIAPP_DEVICE_PAGE_ROUTES,
  resolveMiniAppDevicePage,
  resolveMiniAppErrorPresentation,
} from './error-presentation'

/**
 * 40606/40607 miniapp 设备页状态 + 导航：page/actions/copy/severity 全来自 `@walnut/error-presentation`。
 * blocked = logout + clear-session（无重新检测）；locked = refresh（仅手动）+ logout。
 * 只存内存态并做防循环 `reLaunch` 去抖；不自动重试、不打印 / 不写 URL 完整 deviceId。
 * 40102+deviceBanned 由 resolver variant 同样落 `device-blocked`（与 onForbidden 共用去抖）。
 */
export type MiniAppDeviceBlockKind = 'blocked' | 'locked'

export interface MiniAppDeviceBlockState {
  readonly kind: MiniAppDeviceBlockKind
  /** 触发本次设备页的业务码（40606 / 40607；40102+deviceBanned 同为 40102）。 */
  readonly code: number
  /** 服务端 msg（原样保留给页面可选展示；文案优先用 resolver copy）。 */
  readonly message: string
  /** 完整设备编号：只存内存，仅「复制设备编号 / 联系管理员」显式点击时写剪贴板。 */
  readonly rawDeviceId: string
  /** 脱敏编号（页面展示 / 日志红线）。 */
  readonly maskedDeviceId: string
  /** 解析后的完整表现（page / actions / tags / copy / severity / locked / once）。 */
  readonly resolution: ErrorResolution
}

export const MINIAPP_DEVICE_BLOCK_RELAUNCH_DEBOUNCE_MS = 1_500

let current: MiniAppDeviceBlockState | null = null
let lastRelaunchAt = 0
/** 退出设备页回登录页时的一次性原因（登录页读后清）。 */
let pendingLoginNotice: MiniAppDeviceBlockKind | null = null

function readDeviceIdSafely(): string {
  try {
    return getDeviceId()
  } catch {
    return ''
  }
}

/**
 * 设备编号脱敏：保留可辨识的首 3 / 尾 4 位，中间固定 6 个圆点（例：`d1_••••••a1b2`）。
 * 短编号全遮 / 只留头尾各 2 位，避免把「脱敏」做成可逆展示。
 */
export function maskDeviceId(deviceId: string): string {
  const value = deviceId.trim()
  if (value === '') return ''
  if (value.length <= 4) return '••••'
  if (value.length <= 8) return `${value.slice(0, 2)}••••${value.slice(-2)}`
  return `${value.slice(0, 3)}••••••${value.slice(-4)}`
}

function defaultCode(kind: MiniAppDeviceBlockKind): number {
  return kind === 'blocked' ? 40607 : 40606
}

function navigateToDevicePage(kind: MiniAppDeviceBlockKind): boolean {
  const target = MINIAPP_DEVICE_PAGE_ROUTES[kind === 'blocked' ? 'device-blocked' : 'device-locked']
  const now = Date.now()
  if (
    getCurrentRoute() === target ||
    now - lastRelaunchAt < MINIAPP_DEVICE_BLOCK_RELAUNCH_DEBOUNCE_MS
  ) {
    return false
  }
  lastRelaunchAt = now
  try {
    wx.reLaunch({ url: target })
    return true
  } catch {
    // 页面栈尚未就绪：状态保留，错误仍由请求层抛给调用页（不静默成功）。
    return false
  }
}

function rememberDeviceBlock(
  kind: MiniAppDeviceBlockKind,
  input: { code?: number; meta?: Record<string, unknown>; msg?: string; deviceId?: string },
): MiniAppDeviceBlockState {
  const code = input.code ?? defaultCode(kind)
  const resolution = resolveMiniAppErrorPresentation(code, {
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  })
  const rawDeviceId = input.deviceId ?? readDeviceIdSafely()
  current = {
    kind,
    code,
    message: input.msg ?? '',
    rawDeviceId,
    maskedDeviceId: maskDeviceId(rawDeviceId),
    resolution,
  }
  return current
}

/**
 * 40607（或 40102+deviceBanned）：记录设备页状态 + `reLaunch` 到 `device-blocked`。
 * 返回是否真的发起了导航（去抖 / 已在该页 → false）。resolver 的 page 不是 device-blocked → 不处理。
 */
export function showMiniAppDeviceBlocked(
  input: {
    code?: number
    meta?: Record<string, unknown>
    msg?: string
    deviceId?: string
  } = {},
): boolean {
  const resolution = resolveMiniAppErrorPresentation(input.code ?? 40607, {
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  })
  if (resolveMiniAppDevicePage(resolution) !== 'device-blocked') return false
  rememberDeviceBlock('blocked', input)
  return navigateToDevicePage('blocked')
}

/** 40606：记录设备锁定状态 + `reLaunch` 到 `device-locked`。resolver page 不符 → 不处理。 */
export function showMiniAppDeviceLocked(
  input: {
    code?: number
    meta?: Record<string, unknown>
    msg?: string
    deviceId?: string
  } = {},
): boolean {
  const resolution = resolveMiniAppErrorPresentation(input.code ?? 40606, {
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  })
  if (resolveMiniAppDevicePage(resolution) !== 'device-locked') return false
  rememberDeviceBlock('locked', input)
  return navigateToDevicePage('locked')
}

export function readMiniAppDeviceBlockState(): MiniAppDeviceBlockState | null {
  return current
}

/** 离开设备页 / 登录成功后清状态（避免旧设备页文案污染后续页面）。 */
export function clearMiniAppDeviceBlockState(): void {
  current = null
}

/** 设备页「退出登录」跳登录页前记录一次性原因（登录页读后清；与 session-end notice 互斥展示）。 */
export function rememberMiniAppDeviceLoginNotice(kind: MiniAppDeviceBlockKind): void {
  pendingLoginNotice = kind
}

export function consumeMiniAppDeviceLoginNotice(): MiniAppDeviceBlockKind | null {
  const notice = pendingLoginNotice
  pendingLoginNotice = null
  return notice
}

export function peekMiniAppDeviceLoginNotice(): MiniAppDeviceBlockKind | null {
  return pendingLoginNotice
}

export function clearMiniAppDeviceLoginNotice(): void {
  pendingLoginNotice = null
}

export interface MiniAppDeviceBlockView {
  readonly kind: MiniAppDeviceBlockKind
  readonly resolution: ErrorResolution
  readonly severity: ErrorSeverity
  readonly actions: readonly ErrorAction[]
  readonly maskedDeviceId: string
  readonly rawDeviceId: string
  /** 仅用户点击的「重新检测」入口（`actions` 含 `refresh`；绝不自动触发）。 */
  readonly canRecheck: boolean
  /** 用户手动退出登录（`actions` 含 `logout`）。 */
  readonly canLogout: boolean
  /** 退出时只清本地会话、不再发会循环的 signout API（`actions` 含 `clear-session`）。 */
  readonly canClearSession: boolean
  /** 服务端 msg（为空时页面只用 resolver copy）。 */
  readonly serverMessage: string
}

/**
 * 页面 view-model：从当前状态（或按 page 槽位的默认码）解析出按钮 / 文案 / 脱敏编号。
 * `actions` 语义：`refresh` 只是 UI 手动入口；`logout` / `clear-session` 只表示用户点击后的本地清态。
 */
export function readMiniAppDeviceBlockView(kind: MiniAppDeviceBlockKind): MiniAppDeviceBlockView {
  const active = current?.kind === kind ? current : null
  const resolution = active?.resolution ?? resolveMiniAppErrorPresentation(defaultCode(kind))
  const actions = resolution.actions
  const rawDeviceId = active?.rawDeviceId ?? readDeviceIdSafely()
  return {
    kind,
    resolution,
    severity: resolution.severity,
    actions,
    rawDeviceId,
    maskedDeviceId: active?.maskedDeviceId ?? maskDeviceId(rawDeviceId),
    canRecheck: actions.includes('refresh'),
    canLogout: actions.includes('logout'),
    canClearSession: actions.includes('clear-session'),
    serverMessage: active?.message ?? '',
  }
}

/** 测试用：清空状态 / 去抖 / 登录提示。 */
export function resetMiniAppDeviceBlockForTests(): void {
  current = null
  pendingLoginNotice = null
  lastRelaunchAt = 0
}

/** 供页面 / 测试：把设备页 kind 映射成 resolver 页面槽位。 */
export function devicePageSlotOf(kind: MiniAppDeviceBlockKind): MiniAppDevicePageId {
  return kind === 'blocked' ? 'device-blocked' : 'device-locked'
}
