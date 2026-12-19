import type { AuthSessionItem, AuthSessionRevokeAllResult } from '@/api/auth/session'

export interface ISessionRow {
  key: string
  sid: string | null
  deviceId: string
  deviceName: string | null
  realm: string
  clientType: string
  current: boolean
  createdAtText: string
  lastActiveAtText: string
  expiresAtText: string
  absoluteExpiresAtText: string
  canRevoke: boolean
}

export interface ISessionRowOptions {
  /** visitor-only 只读访客：可查看会话，但不可撤销。
   *  不依赖可变的权限串 — 复用 `isVisitorOnlyUser` 的调用方判定结果。 */
  visitorOnly?: boolean
}

/** 会话行可撤销判据：legacy 行（sid=null）无法按 sid 定位；visitor-only 不可写。 */
export function isSessionRevocable(
  item: Pick<AuthSessionItem, 'sid'>,
  visitorOnly = false,
): boolean {
  return !visitorOnly && typeof item.sid === 'string' && item.sid.trim() !== ''
}

export function canRevokeAllSessions(sessionCount: number, visitorOnly = false): boolean {
  return !visitorOnly && sessionCount > 0
}

export function formatSessionTime(value: string | null | undefined): string {
  if (!value) return '-'

  const time = Date.parse(value)
  if (Number.isNaN(time)) return '-'

  return new Date(time).toLocaleString()
}

export function toSessionRow(item: AuthSessionItem, options: ISessionRowOptions = {}): ISessionRow {
  return {
    key: `${item.deviceId}:${item.clientType}:${item.realm}:${item.sid ?? 'legacy'}`,
    sid: item.sid ?? null,
    deviceId: item.deviceId,
    deviceName: item.deviceName ?? null,
    realm: item.realm,
    clientType: item.clientType,
    current: item.current === true,
    createdAtText: formatSessionTime(item.createdAt),
    lastActiveAtText: formatSessionTime(item.lastActiveAt),
    expiresAtText: formatSessionTime(item.expiresAt),
    absoluteExpiresAtText: formatSessionTime(item.absoluteExpiresAt),
    canRevoke: isSessionRevocable(item, options.visitorOnly === true),
  }
}

export function listSessionRows(
  items: readonly AuthSessionItem[],
  options: ISessionRowOptions = {},
): ISessionRow[] {
  return items.map((item) => toSessionRow(item, options))
}

export type RevokeSessionActionResult = 'skipped' | 'cancelled' | 'revoked'

export interface IRevokeSessionActionDeps {
  row: Pick<AuthSessionItem, 'sid' | 'current'>
  visitorOnly: boolean
  confirm: () => Promise<boolean>
  revoke: (sid: string) => Promise<unknown>
  onRevoked: (row: Pick<AuthSessionItem, 'sid' | 'current'>) => Promise<void> | void
}

/**
 * 单会话撤销动作（可单测）：不可撤销 / 取消确认时不调用 API；成功后交给调用方
 * 决定刷新列表（其他会话）或退出本地登录态（当前会话）。
 */
export async function runRevokeSessionAction(
  deps: IRevokeSessionActionDeps,
): Promise<RevokeSessionActionResult> {
  if (!isSessionRevocable(deps.row, deps.visitorOnly)) return 'skipped'

  if (!(await deps.confirm())) return 'cancelled'

  // isSessionRevocable 已保证 sid 是非空字符串
  await deps.revoke(deps.row.sid as string)
  await deps.onRevoked(deps.row)

  return 'revoked'
}

export type RevokeAllActionResult =
  | { status: 'skipped' }
  | { status: 'cancelled' }
  | { status: 'revoked'; result: AuthSessionRevokeAllResult; keepCurrent: boolean }

export interface IRevokeAllActionDeps {
  sessionCount: number
  visitorOnly: boolean
  keepCurrent: boolean
  confirm: () => Promise<boolean>
  revokeAll: (keepCurrent: boolean) => Promise<AuthSessionRevokeAllResult>
  onRevoked: (
    result: AuthSessionRevokeAllResult,
    meta: { keepCurrent: boolean },
  ) => Promise<void> | void
}

/** 全端登出动作（可单测）：`keepCurrent=false` 时由调用方在 onRevoked 里清理本地会话。 */
export async function runRevokeAllAction(
  deps: IRevokeAllActionDeps,
): Promise<RevokeAllActionResult> {
  if (!canRevokeAllSessions(deps.sessionCount, deps.visitorOnly)) return { status: 'skipped' }

  if (!(await deps.confirm())) return { status: 'cancelled' }

  const result = await deps.revokeAll(deps.keepCurrent)
  await deps.onRevoked(result, { keepCurrent: deps.keepCurrent })

  return { status: 'revoked', result, keepCurrent: deps.keepCurrent }
}
