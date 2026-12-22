import type { ErrorPresentationCopy, ErrorSeverity } from '@walnut/error-presentation'

/**
 * admin 错误流程的**内存态**（当前 SPA 实例；不落盘、不写 URL、刷新即失）。
 * 由 `effects.ts` 在「码已判定」后记录，页面/守卫读取：
 * - `LoginNotice`：登录页一次性 banner（session-end / 设备页退出 / socket 强制下线），`consume` 即清；
 * - `DeviceBlockState`：40606/40607（及 40102+deviceBanned）设备页状态 + 「重新检测」返回路径；
 * - `AccountLockState`：40118 复用 `/lock` 时的「账号已锁定」专属文案 / 退出登录入口。
 * 本模块是叶子（只依赖类型）：router guard / store / effects / 页面都能 import，不构成环。
 */

export type LoginNoticeKind = 'session-end' | 'device-blocked' | 'device-locked'

/** 登录页一次性 banner（copy 形状与 `ErrorPresentationCopy` 相同，直接交给 `errorCopyText`）。 */
export interface LoginNotice extends ErrorPresentationCopy {
  kind: LoginNoticeKind
  /** `describeSessionEndNotice().reason`（如 forceQuitOnline / credentialChanged）；resolver 文案无此字段。 */
  reason?: string
  severity: ErrorSeverity
}

export type DeviceBlockPage = 'device-blocked' | 'device-locked'

export interface DeviceBlockState {
  page: DeviceBlockPage
  /** 触发码（40606 / 40607 / 40102+deviceBanned）；页面按 page 取规范文案，code 仅审计/测试用。 */
  code: number
  msg: string
  /** 被拦时的站内路径：`device-locked` 的「重新检测」回到这里（缺省回首页）。 */
  returnTo: string | null
  /** 脱敏后的设备编号（如 `d1_••••••a1b2`）；**永不存全量 deviceId**。 */
  deviceIdMasked: string | null
}

export interface AccountLockState {
  code: number
}

let loginNotice: LoginNotice | null = null
let deviceBlockState: DeviceBlockState | null = null
let accountLockState: AccountLockState | null = null
const loginNoticeListeners = new Set<(notice: LoginNotice | null) => void>()
const accountLockListeners = new Set<(state: AccountLockState | null) => void>()

function notifyLoginNoticeChanged(): void {
  for (const listener of [...loginNoticeListeners]) {
    try {
      listener(loginNotice)
    } catch {
      // 订阅只是 UI 响应式通知：单个监听器抛错不得影响登录页 notice 的写入 / 消费。
    }
  }
}

function notifyAccountLockState(): void {
  for (const listener of [...accountLockListeners]) {
    try {
      listener(accountLockState === null ? null : { ...accountLockState })
    } catch {
      // 状态订阅只是 UI 响应式通知：单个监听器抛错不得影响 40118 状态写入 / 跳转。
    }
  }
}

/**
 * 设备编号脱敏：只保留 `d1_` 前缀 + 末 4 位，中间统一圆点（如 `d1_••••••a1b2`）。
 * 全量 deviceId 不进页面文案、不进状态快照、不进 console。
 */
export function maskDeviceId(value: string | null | undefined): string | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (raw === '') return null
  const separator = raw.indexOf('_')
  const prefix = separator >= 0 ? raw.slice(0, separator + 1) : ''
  return `${prefix}••••••${raw.slice(-4)}`
}

/**
 * 登录页 notice 的「原因具体度」（F5）：通用强制下线（forceQuitOnline/Offline）低优先级，
 * 40109/40121/40102 revokeReason/40123/40124/40127、设备页退出原因等具体原因高优先级。
 * 两个到达顺序都收敛到具体原因：具体先写 → 通用不覆盖；通用先写 → 具体覆盖。
 */
export function loginNoticePriority(notice: LoginNotice): number {
  if (notice.kind !== 'session-end') return 2
  return notice.reason === 'forceQuitOnline' || notice.reason === 'forceQuitOffline' ? 1 : 2
}

export interface RememberLoginNoticeOptions {
  /**
   * 缺省 `true`：低优先级的通用 forceQuit 提示不得覆盖已存在的更具体 notice；
   * 显式 `false` 时无条件后写覆盖（保留给确有「必须换掉」语义的调用方）。
   */
  preserveMoreSpecific?: boolean
}

export function rememberLoginNotice(
  notice: LoginNotice | null,
  options: RememberLoginNoticeOptions = {},
): void {
  if (notice === null) {
    loginNotice = null
    notifyLoginNoticeChanged()
    return
  }
  const existing = loginNotice
  if (
    options.preserveMoreSpecific !== false &&
    existing !== null &&
    loginNoticePriority(existing) > loginNoticePriority(notice)
  ) {
    return
  }
  loginNotice = notice
  notifyLoginNoticeChanged()
}

export function peekLoginNotice(): LoginNotice | null {
  return loginNotice
}

/** 读取并清除（一次性）：登录页 onMounted 首次读取 / 迟到原因升级时调用，由本页 ref 持有展示。 */
export function consumeLoginNotice(): LoginNotice | null {
  const notice = loginNotice
  loginNotice = null
  if (notice !== null) notifyLoginNoticeChanged()
  return notice
}

export function clearLoginNotice(): void {
  loginNotice = null
  notifyLoginNoticeChanged()
}

/**
 * 已挂载登录页的 banner 是否应被「迟到 notice」升级：只允许 null→任意 / 通用→具体，
 * 不允许同级或降级覆盖（例如已展示具体 40102 原因后迟到的 forceQuitOnline 不得把 banner 变回通用）。
 */
export function shouldUpgradeLoginNotice(
  displayed: LoginNotice | null,
  incoming: LoginNotice | null,
): boolean {
  if (incoming === null) return false
  if (displayed === null) return true
  return loginNoticePriority(incoming) > loginNoticePriority(displayed)
}

/**
 * 订阅 login notice 变化（登录页已挂载时，迟到的具体原因仍能升级 banner；见 shouldUpgradeLoginNotice）。
 * 回调拿到当前全局 notice（consume / clear / reset 时为 null）；不立即回调当前值。
 */
export function subscribeLoginNotice(listener: (notice: LoginNotice | null) => void): () => void {
  loginNoticeListeners.add(listener)
  return () => {
    loginNoticeListeners.delete(listener)
  }
}

export function rememberDeviceBlockState(state: DeviceBlockState): void {
  deviceBlockState = state
}

export function readDeviceBlockState(): DeviceBlockState | null {
  return deviceBlockState
}

export function clearDeviceBlockState(): void {
  deviceBlockState = null
}

export function rememberAccountLockState(state: AccountLockState): void {
  accountLockState = { ...state }
  notifyAccountLockState()
}

export function readAccountLockState(): AccountLockState | null {
  return accountLockState
}

export function clearAccountLockState(): void {
  accountLockState = null
  notifyAccountLockState()
}

/**
 * 订阅 `AccountLockState` 变化（40118 复用 `/lock` 时的响应式来源）：已挂载的锁屏页在收到
 * 40118（如解锁链里的请求返回 40118）后也能立即显示账号锁定 banner / 退出入口；解锁清态时收起。
 * 不立即回调当前值（调用方用 `readAccountLockState()` 取初值）；返回取消订阅函数。
 */
export function subscribeAccountLockState(
  listener: (state: AccountLockState | null) => void,
): () => void {
  accountLockListeners.add(listener)
  return () => {
    accountLockListeners.delete(listener)
  }
}

/**
 * 登出 / 登录成功时清掉「与上一次会话绑定」的 transient 状态。
 * **不清 `loginNotice`**：40102 原因 banner 是在清会话（`Signout(false)`）之后才记录的，
 * 登录页还要读它；它由 `consumeLoginNotice` 一次性消费。
 */
export function clearErrorFlowSessionState(): void {
  deviceBlockState = null
  accountLockState = null
}

/** 测试隔离用：把全部内存态复位。 */
export function resetErrorFlowState(): void {
  loginNotice = null
  deviceBlockState = null
  accountLockState = null
  notifyLoginNoticeChanged()
  notifyAccountLockState()
}
