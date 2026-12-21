/**
 * `@walnut/error-presentation` 的封闭词表（纯数据 + 纯守卫）。
 *
 * 这些常量是「表现层词汇」的唯一真源：类型从它们推导，`validate.ts` 用它们做静态校验，
 * 端 adapter 用它们做穷举 switch。**不含任何 UI / 路由 / i18n 实现**，也不含传输动作
 * （refresh / sign / retry 预算归 `@walnut/request`）。
 */

import { WalnutAdminConstAppResponseCode } from '@walnut/contract'

/** 三套端。Web + Desktop 共用 `web`（Desktop 只是桌面壳，业务代码 = admin 构建）。 */
export const ALL_ERROR_SURFACES = ['web', 'miniapp', 'mobile'] as const
export type ErrorSurface = (typeof ALL_ERROR_SURFACES)[number]

export const ALL_ERROR_SEVERITIES = ['info', 'warning', 'error', 'critical'] as const
export type ErrorSeverity = (typeof ALL_ERROR_SEVERITIES)[number]

/**
 * 证据级别：决定 B3 归档用真实流程还是 ErrorMap 演练。
 * - production：有生产触发点（或真实可达的登出入口）；
 * - drill-only：无生产 throw，只能 `GET /app/error/:code` 演练（B3 必须标「演练」）；
 * - reserved：保留、不建 UI；
 * - deprecated：已弃用（当前无成员）。
 */
export const ALL_EVIDENCE_CLASSES = ['production', 'drill-only', 'reserved', 'deprecated'] as const
export type EvidenceClass = (typeof ALL_EVIDENCE_CLASSES)[number]

/** 用户侧「看到什么」的单一 UI 形态（由 actions 的首个主呈现动作推导，不单独手写）。 */
export const ALL_ERROR_UI_KINDS = ['none', 'toast', 'inline', 'modal', 'page', 'console'] as const
export type ErrorUiKind = (typeof ALL_ERROR_UI_KINDS)[number]

/**
 * 稳定「页面槽位」：共享层不写路由字符串；端 adapter 把槽位翻成本端路由名 / 路径。
 * 未使用的槽位（`home` / `server-error`）留给端 adapter 的机械映射；本表不产生它们。
 */
export const ALL_ERROR_PAGES = [
  'login',
  'home',
  'not-allowed',
  'mfa-required',
  'mfa-verified',
  'account-locked',
  'device-blocked',
  'device-locked',
  'sign-recovery',
  'step-up',
  'server-error',
] as const
export type ErrorPageId = (typeof ALL_ERROR_PAGES)[number]

/**
 * admin `/not-allowed?type=` 的受控子原因（原 `ADMIN_NOT_ALLOWED_ROUTE_MAP` 的 value）。
 * 只在 `page: 'not-allowed'` 上出现；native 不消费（native 没有 not-allowed 页）。
 */
export const ALL_ERROR_NOT_ALLOWED_REASONS = [
  'notAllowed',
  'os',
  'browser',
  'ip',
  'userAgent',
  'device',
  'deviceLocked',
  'deviceBanned',
  'riskTooHigh',
  'tooManyRequests',
  'capjsTokenInvalid',
] as const
export type ErrorNotAllowedReason = (typeof ALL_ERROR_NOT_ALLOWED_REASONS)[number]

/** 供 adapter 做额外行为 / 文案选择的稳定标签（不是 UI 动作）。 */
export const ALL_ERROR_TAGS = [
  'session-ended',
  'force-quit',
  'duplicate-auth',
  'device-banned',
  'device-locked',
  'device-reset',
  'cap-interaction',
  'cap-refresh',
  'risk-challenge',
  'step-up',
  'mfa-required',
  'mfa-verify-failed',
  'sign-recovery',
  'rate-limited',
  'retry-after',
  'realm-conflict',
  'account-locked',
  'login-intent',
  'wechat-legacy',
  'reserved',
  'unknown-code',
  'response-signature',
] as const
export type ErrorTag = (typeof ALL_ERROR_TAGS)[number]

/**
 * 表现层动作词汇（不是 `@walnut/request` 的传输动作）。每次 actions 有序：首位是主呈现动作
 * （route|dialog|toast|inline|silent|log-only，与 ui 一一对应），其余是附加意图 / 入口。
 * 主呈现：toast / inline / dialog / route / silent / log-only。交互意图：reopen-cap（配 dialog）、
 * step-up（配 dialog|route）。手动入口：retry / refresh（只表示 UI 按钮，绝不自动重试 / 刷新会话；
 * 预算与 refresh 归 request）。会话终态表现：terminal（落登录页并提示原因）/ clear-session
 * （清本地会话，不发会循环的 signout API）/ logout（退出登录入口）——本包不决定清态 / 撤 RT。
 */
export const ALL_ERROR_ACTIONS = [
  'toast',
  'inline',
  'dialog',
  'route',
  'silent',
  'log-only',
  'reopen-cap',
  'step-up',
  'retry',
  'refresh',
  'terminal',
  'clear-session',
  'logout',
] as const
export type ErrorAction = (typeof ALL_ERROR_ACTIONS)[number]

/**
 * 语义动作：锁定码（`locked: true`）的端 override **不得增删**这些动作，也不得改
 * `page` / `notAllowedType` / `tags` / `once`（详见 `resolve.ts` 的锁定规则）。
 * 不在表里的主呈现动作（`toast` / `inline` / `silent` / `log-only`）是「呈现通道」，允许端间改写。
 */
export const ERROR_SEMANTIC_ACTIONS = [
  'route',
  'dialog',
  'reopen-cap',
  'step-up',
  'retry',
  'refresh',
  'terminal',
  'clear-session',
  'logout',
] as const

/** 主呈现动作（恰好出现一次，且必须是 actions[0]）；与 `ui` 的对应关系见 `deriveErrorUiKind`。 */
export const ERROR_PRIMARY_ACTIONS = [
  'route',
  'dialog',
  'toast',
  'inline',
  'silent',
  'log-only',
] as const

/** `ui` 的推导表：主呈现动作 → `ErrorUiKind`。 */
const PRIMARY_ACTION_UI: Readonly<Partial<Record<ErrorAction, ErrorUiKind>>> = {
  route: 'page',
  dialog: 'modal',
  toast: 'toast',
  inline: 'inline',
  silent: 'none',
  'log-only': 'console',
}

/** 人类可读分组（仅文档 / 统计 / 筛选；**不是** request 的 CodeClass）。 */
export const ALL_ERROR_GROUPS = [
  'success',
  'request-invalid',
  'crypto',
  'login-intent-qr',
  'login-intent-device',
  'auth-refresh',
  'auth-signature',
  'auth-session',
  'auth-credential',
  'auth-wechat',
  'captcha',
  'step-up',
  'mfa',
  'account-lock',
  'capability',
  'forbidden',
  'device',
  'rate-limit',
  'not-found',
  'timeout',
  'server-error',
  'service-unavailable',
] as const
export type ErrorGroup = (typeof ALL_ERROR_GROUPS)[number]

/**
 * 触发阶段（调用方补充的**非 wire** 事实；缺省 `response`）：
 * - response：普通业务响应；
 * - refresh-failure：刷新失败分类（40102 + revokeReason）；
 * - socket：socket force:quit（仅 web；复用原因文案）；
 * - transport：传输错误（本表不覆盖；保留词表供调用方统一语境）；
 * - response-signature：客户端合成 `40099 + kind='response-signature'`；
 * - cap-refresh-failed：CAP 无感刷新失败 → 回退交互 CAP（仅 40117 用）。
 */
export const ALL_ERROR_STAGES = [
  'response',
  'refresh-failure',
  'socket',
  'transport',
  'response-signature',
  'cap-refresh-failed',
] as const
export type ErrorStage = (typeof ALL_ERROR_STAGES)[number]

/**
 * 服务端 40102 撤销墓碑的受控 `meta.revokeReason` 值集（wire 词表）。
 *
 * 镜像 `apps/server/libs/const/src/app/setting.ts` 的 `WalnutAdminConstRevokeRTType`
 * （contract 还没有这份词表；**待上提 @walnut/contract**）。只做白名单映射，未知值一律回落通用文案。
 */
export const SESSION_END_REVOKE_REASONS = [
  'rotate',
  'updatePass',
  'resetPass',
  'updateEmail',
  'updatePhoneNumber',
  'forceQuitOnline',
  'forceQuitOffline',
  'currentRoleBanned',
  'currentUserBanned',
  'deviceBanned',
  'deviceHighRisk',
  'versionUpgrade',
  'userKickOther',
] as const
export type SessionEndRevokeReason = (typeof SESSION_END_REVOKE_REASONS)[number]

export function isSessionEndRevokeReason(value: unknown): value is SessionEndRevokeReason {
  return isOneOf(SESSION_END_REVOKE_REASONS, value)
}

/** 从 contract 枚举现算的 90 个码（升序；含 `20000 SUCCESS`）。校验表覆盖率的唯一真源。 */
export const ALL_ERROR_CODES: readonly number[] = Object.freeze(
  [...new Set<number>(Object.values(WalnutAdminConstAppResponseCode))].sort((a, b) => a - b),
)

const ERROR_CODE_SET: ReadonlySet<number> = new Set(ALL_ERROR_CODES)

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

export function isErrorSurface(value: unknown): value is ErrorSurface {
  return isOneOf(ALL_ERROR_SURFACES, value)
}

export function isErrorSeverity(value: unknown): value is ErrorSeverity {
  return isOneOf(ALL_ERROR_SEVERITIES, value)
}

export function isEvidenceClass(value: unknown): value is EvidenceClass {
  return isOneOf(ALL_EVIDENCE_CLASSES, value)
}

export function isErrorUiKind(value: unknown): value is ErrorUiKind {
  return isOneOf(ALL_ERROR_UI_KINDS, value)
}

export function isErrorPageId(value: unknown): value is ErrorPageId {
  return isOneOf(ALL_ERROR_PAGES, value)
}

export function isErrorNotAllowedReason(value: unknown): value is ErrorNotAllowedReason {
  return isOneOf(ALL_ERROR_NOT_ALLOWED_REASONS, value)
}

export function isErrorTag(value: unknown): value is ErrorTag {
  return isOneOf(ALL_ERROR_TAGS, value)
}

export function isErrorAction(value: unknown): value is ErrorAction {
  return isOneOf(ALL_ERROR_ACTIONS, value)
}

export function isErrorGroup(value: unknown): value is ErrorGroup {
  return isOneOf(ALL_ERROR_GROUPS, value)
}

export function isErrorStage(value: unknown): value is ErrorStage {
  return isOneOf(ALL_ERROR_STAGES, value)
}

export function isKnownErrorCode(value: unknown): value is number {
  return typeof value === 'number' && ERROR_CODE_SET.has(value)
}

/** 是否主呈现动作（决定 `ui` 的那一个）。接受 unknown，供校验器面对未校验的自定义表。 */
export function isErrorPrimaryAction(action: unknown): boolean {
  if (typeof action !== 'string') return false
  return PRIMARY_ACTION_UI[action as ErrorAction] !== undefined
}

/** 是否语义动作（锁定码的 override 不可增删）。 */
export function isSemanticErrorAction(action: ErrorAction): boolean {
  return (ERROR_SEMANTIC_ACTIONS as readonly string[]).includes(action)
}

/**
 * 由 actions 推导 `ui`：取**第一个**主呈现动作；无主呈现动作时回落 `none`
 * （合法表要求恰好一个且位于首位，由 `validateErrorPresentation` 机械校验）。
 */
export function deriveErrorUiKind(actions: readonly ErrorAction[]): ErrorUiKind {
  for (const action of actions) {
    const ui = PRIMARY_ACTION_UI[action]
    if (ui !== undefined) return ui
  }
  return 'none'
}
