/**
 * 存量跨端 / 跨域会话维护的过滤条件与结果类型。
 *
 * 零新表、零新列：判据只读 `auth_refresh_token` 的现役行 + `sys_user.realm`，
 * 写操作只有「撤销 RT 行」与「删 Redis 会话键」。输出**不承载任何凭据字段**
 * （jti / encrypted_token），从类型层面杜绝把 RT 原文带进 CLI 报告。
 */

/** 清理目标库（host / port / database / role，不含密码）；--expect-db / --expect-host 的断言源 */
export interface ISessionMaintenanceTarget {
  host: string
  port: number
  database: string
  role: string
}

export interface ISessionMaintenanceFilter {
  /** 定向到某个用户（32 位 hex / 带连字符 uuid 均可，服务内部归一） */
  userId?: string
  /** 定向到某个设备（`d1_...` 业务键，精确匹配） */
  deviceId?: string
}

/** 一行现役 RT 行被判为存量的原因（可多选；K7a 删除 client_realm_mismatch） */
export type SessionMaintenanceAnomalyReason = 'user_realm_mismatch' | 'unknown_client_type'

/** 仓储层原始行（只含判据需要的列；不含 jti / encrypted_token） */
export interface ISessionMaintenanceRawRow {
  id: string
  userId: string
  deviceId: string
  clientType: string
  realm: string
  userRealm: string
  sessionId: string | null
  expiredAt: Date
  createdAt: Date
}

/** 输出行：白名单字段 + 分类原因 */
export interface ISessionMaintenanceRow {
  id: string
  userId: string
  deviceId: string
  clientType: string
  realm: string
  userRealm: string
  sessionId: string | null
  expiredAt: Date
  createdAt: Date
  reasons: SessionMaintenanceAnomalyReason[]
}

export interface ISessionMaintenanceReport {
  total: number
  byClientType: Record<string, number>
  byRealm: Record<string, number>
  byReason: Record<string, number>
  userIds: string[]
  deviceIds: string[]
  rows: ISessionMaintenanceRow[]
}

/** 会话键删除失败的定向重试信息（白名单字段，不含 jti / token） */
export interface ISessionMaintenanceFailedSessionKey {
  userId: string
  deviceId: string
  sessionId: string
}

export interface ISessionMaintenanceApplyResult extends ISessionMaintenanceReport {
  /** 本次实际从 `revoked=false` 翻成 `true` 的行数 */
  revoked: number
  /** 本次新撤销行中成功调用 Redis 会话撤销的行数（sessionId 非空且未抛错） */
  sessionKeysRevoked: number
  /** 幂等重跑时对历史 `forceQuitOnline` 行重试删除会话键成功的行数 */
  sessionKeysRetried: number
  /** Redis 删除失败的行数（有限重试后仍失败；只 warn，不回滚 PG 撤销） */
  sessionKeyDeleteFailures: number
  /** 有限重试后仍失败的会话键（供运维定位；下次 --apply 会按 forceQuitOnline 自动重试） */
  failedSessionKeys: ISessionMaintenanceFailedSessionKey[]
}

export interface ISessionMaintenanceStats {
  /** 现役行总数（`revoked=false AND expired_at > now()`） */
  total: number
  byClientType: Record<string, number>
  byRealm: Record<string, number>
}
