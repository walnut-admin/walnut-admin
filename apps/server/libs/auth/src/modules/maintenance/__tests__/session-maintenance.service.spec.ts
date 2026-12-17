import type {
  ISessionMaintenanceFilter,
  ISessionMaintenanceRawRow,
  ISessionMaintenanceStats,
} from '../session-maintenance.dto'
import { Logger } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WalnutAdminAuthAuditEvent } from '../../audit/auth-audit.service'
import { SessionMaintenanceService } from '../session-maintenance.service'

/**
 * 存量跨端/跨域会话维护服务：dry-run 不写、apply 只撤目标、幂等、Redis 失败只 warn。
 * K7a 分类判据：行 realm ≠ 用户 realm，或 client_type 不在五端合法值内。
 * 不再由 client_type 推导 realm（`client_realm_mismatch` 已删除）。
 * fake repository 只回放 SQL 已筛出的异常行，分类与输出由服务负责。
 */

const now = new Date('2026-12-11T00:00:00.000Z')

function rawRow(patch: Partial<ISessionMaintenanceRawRow>): ISessionMaintenanceRawRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    userId: '22222222-2222-4222-8222-222222222222',
    deviceId: 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    clientType: 'admin-web',
    realm: 'admin',
    userRealm: 'admin',
    sessionId: '33333333-3333-4333-8333-333333333333',
    expiredAt: now,
    createdAt: now,
    ...patch,
  }
}

class FakeRepository {
  rows: ISessionMaintenanceRawRow[] = []
  retryRows: ISessionMaintenanceRawRow[] = []
  revoked = false
  revokeCalls = 0
  clearedBatches: string[][] = []
  retryCalls = 0
  stats: ISessionMaintenanceStats = { total: 0, byClientType: {}, byRealm: {} }

  async listLegacy(_filter: ISessionMaintenanceFilter): Promise<ISessionMaintenanceRawRow[]> {
    return this.rows
  }

  async revokeLegacy(_filter: ISessionMaintenanceFilter): Promise<ISessionMaintenanceRawRow[]> {
    this.revokeCalls += 1
    if (this.revoked) return []
    this.revoked = true
    return this.rows
  }

  async listRevokedForSessionKeyRetry(
    _filter: ISessionMaintenanceFilter,
    cursor?: { createdAt: Date; id: string },
    _limit?: number,
  ): Promise<ISessionMaintenanceRawRow[]> {
    this.retryCalls += 1
    if (cursor !== undefined) return []
    return this.retryRows
  }

  async clearSessionKeyCleanupPending(ids: readonly string[]): Promise<void> {
    this.clearedBatches.push([...ids])
  }

  async getActiveStats(): Promise<ISessionMaintenanceStats> {
    return this.stats
  }

  async getTargetInfo() {
    return { host: 'db.internal', port: 5432, database: 'walnut_pg', role: 'walnut' }
  }
}

class FakeSessionService {
  calls: Array<{ userId: string; deviceId: string; sessionId: string }> = []
  fail = false
  /** 前 N 次调用抛错，之后成功（验证有限重试） */
  failuresRemaining = 0
  attempts = 0

  async revokeSession(userId: string, deviceId: string, sessionId: string): Promise<void> {
    this.attempts += 1
    if (this.fail) {
      throw new Error('redis unavailable')
    }
    if (this.failuresRemaining > 0) {
      this.failuresRemaining -= 1
      throw new Error('transient redis error')
    }
    this.calls.push({ userId, deviceId, sessionId })
  }
}

class FakeAuditService {
  events: Array<{ type: string; outcome: string; userId?: string | null; reason?: string | null }> =
    []

  emit(event: FakeAuditService['events'][number]): void {
    this.events.push(event)
  }
}

function createService(repo: FakeRepository, session = new FakeSessionService()) {
  const audit = new FakeAuditService()
  const service = new SessionMaintenanceService(repo as never, session, audit)

  return { service, audit, session }
}

describe('service preview（dry-run 不写）', () => {
  it('按两类判据分类，并给出 total / byClientType / byRealm / byReason / userIds', async () => {
    const repo = new FakeRepository()
    repo.rows = [
      // 行 realm（app）≠ 用户 realm（admin）；不再因 clientType 推导再判一次
      rawRow({
        id: 'r1',
        userId: 'u1',
        clientType: 'admin-desktop',
        realm: 'app',
        userRealm: 'admin',
      }),
      // 旧端类型（不在五个合法值内）
      rawRow({ id: 'r2', userId: 'u1', deviceId: 'd2', clientType: 'legacy-x', sessionId: null }),
      // 行 realm 与用户 realm 不一致（端合法）
      rawRow({ id: 'r3', userId: 'u2', deviceId: 'd3', clientType: 'admin-web', userRealm: 'app' }),
    ]
    const { service, audit } = createService(repo)

    const report = await service.preview({})

    expect(repo.revokeCalls).toBe(0)
    expect(audit.events).toEqual([])
    expect(report.total).toBe(3)
    expect(report.byClientType).toEqual({ 'admin-desktop': 1, 'legacy-x': 1, 'admin-web': 1 })
    expect(report.byRealm).toEqual({ app: 1, admin: 2 })
    expect(report.byReason).toEqual({
      unknown_client_type: 1,
      user_realm_mismatch: 2,
    })
    expect(report.byReason).not.toHaveProperty('client_realm_mismatch')
    expect(report.userIds.sort()).toEqual(['u1', 'u2'])
    expect(report.rows.find((row) => row.id === 'r2')?.reasons).toEqual(['unknown_client_type'])
  })

  it('k7a：即使上游送来 admin × miniapp 行，也不因 clientType 被判异常（只按 user.realm）', async () => {
    const repo = new FakeRepository()
    repo.rows = [
      rawRow({ id: 'r-admin-mini', userId: 'u1', clientType: 'miniapp', realm: 'admin' }),
    ]
    const { service } = createService(repo)

    const report = await service.preview({})

    expect(report.byReason).toEqual({})
    expect(report.rows[0]?.reasons).toEqual([])
  })

  it('输出不含 jti / encrypted_token 原文（行类型不承载凭据字段）', async () => {
    const repo = new FakeRepository()
    repo.rows = [rawRow({ id: 'r1', clientType: 'miniapp', realm: 'app' })]
    // 模拟「上游误把 jti 塞进行对象」：序列化只白名单字段，不允许透传
    ;(repo.rows[0] as unknown as Record<string, unknown>).jti = 'raw-jti-value'
    ;(repo.rows[0] as unknown as Record<string, unknown>).encryptedToken = 'raw-token-value'

    const { service } = createService(repo)
    const report = await service.preview({})

    const serialized = JSON.stringify(report)
    expect(serialized).not.toContain('raw-jti-value')
    expect(serialized).not.toContain('raw-token-value')
    expect(serialized).not.toContain('jti')
  })
})

describe('service apply（只撤目标 + 幂等 + Redis 失败不阻断）', () => {
  it('撤销目标行、删对应会话键、按用户发审计事件', async () => {
    const repo = new FakeRepository()
    repo.rows = [
      rawRow({ id: 'r1', userId: 'u1', deviceId: 'd1', sessionId: 's1', realm: 'app' }),
      rawRow({ id: 'r2', userId: 'u1', deviceId: 'd2', sessionId: null, clientType: 'legacy-x' }),
      rawRow({ id: 'r3', userId: 'u2', deviceId: 'd3', sessionId: 's3', userRealm: 'app' }),
    ]
    const { service, audit, session } = createService(repo)

    const result = await service.apply({})

    expect(repo.revokeCalls).toBe(1)
    expect(result.revoked).toBe(3)
    // 只有 session_id 非空的行需要删 Redis 会话键
    expect(session.calls).toEqual([
      { userId: 'u1', deviceId: 'd1', sessionId: 's1' },
      { userId: 'u2', deviceId: 'd3', sessionId: 's3' },
    ])
    expect(result.sessionKeysRevoked).toBe(2)
    expect(result.sessionKeyDeleteFailures).toBe(0)
    // 成功清理的行清待清理标记（r2 无 sessionId 不标记）
    expect(repo.clearedBatches).toEqual([['r1', 'r3']])

    // 每个受影响用户一条 security_policy 审计事件，reason 固定
    expect(audit.events).toHaveLength(2)
    expect(audit.events.map((event) => event.userId).sort()).toEqual(['u1', 'u2'])
    expect(
      audit.events.every((event) => event.type === WalnutAdminAuthAuditEvent.SECURITY_POLICY),
    ).toBe(true)
    expect(audit.events.every((event) => event.reason === 'legacy-cross-realm-cleanup')).toBe(true)

    // 输出同样不含 jti
    expect(JSON.stringify(result)).not.toContain('jti')
  })

  it('重复 apply 幂等：第二次没有目标行 → revoked=0 且不再发审计', async () => {
    const repo = new FakeRepository()
    repo.rows = [rawRow({ id: 'r1', userId: 'u1', realm: 'app' })]
    const { service, audit } = createService(repo)

    const first = await service.apply({})
    const second = await service.apply({})

    expect(first.revoked).toBe(1)
    expect(second.revoked).toBe(0)
    expect(second.sessionKeysRevoked).toBe(0)
    expect(audit.events).toHaveLength(1)
  })

  it('redis 删除失败：有限重试后仍失败只 warn，apply 正常返回、审计照发并报告失败行', async () => {
    const repo = new FakeRepository()
    repo.rows = [rawRow({ id: 'r1', userId: 'u1', deviceId: 'd1', sessionId: 's1', realm: 'app' })]
    const session = new FakeSessionService()
    session.fail = true
    const { service, audit } = createService(repo, session)
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)

    try {
      const result = await service.apply({})

      expect(result.revoked).toBe(1)
      expect(result.sessionKeysRevoked).toBe(0)
      expect(result.sessionKeysRetried).toBe(0)
      expect(result.sessionKeyDeleteFailures).toBe(1)
      expect(result.failedSessionKeys).toEqual([{ userId: 'u1', deviceId: 'd1', sessionId: 's1' }])
      expect(session.attempts).toBe(3)
      // 失败行保留待清理标记（不清标记），下次 apply 自动重试
      expect(repo.clearedBatches).toEqual([])
      expect(audit.events).toHaveLength(1)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('after 3 attempts'))
      expect(
        log.mock.calls.some((call) =>
          String(call[0]).includes('[AuthMetrics] legacy_session_key_cleanup'),
        ),
      ).toBe(true)
    } finally {
      warn.mockRestore()
      log.mockRestore()
    }
  })

  it('redis 瞬时失败：有限重试内成功，不记失败行', async () => {
    const repo = new FakeRepository()
    repo.rows = [rawRow({ id: 'r1', userId: 'u1', deviceId: 'd1', sessionId: 's1', realm: 'app' })]
    const session = new FakeSessionService()
    session.failuresRemaining = 2
    const { service, audit } = createService(repo, session)

    const result = await service.apply({})

    expect(session.attempts).toBe(3)
    expect(session.calls).toEqual([{ userId: 'u1', deviceId: 'd1', sessionId: 's1' }])
    expect(result.sessionKeysRevoked).toBe(1)
    expect(result.sessionKeyDeleteFailures).toBe(0)
    expect(result.failedSessionKeys).toEqual([])
    expect(audit.events).toHaveLength(1)
  })

  it('幂等重跑：历史 forceQuitOnline 行重试删除会话键，不重复撤销 / 审计', async () => {
    const repo = new FakeRepository()
    repo.revoked = true
    repo.rows = [rawRow({ id: 'r-done', userId: 'u1', deviceId: 'd1', sessionId: 's1' })]
    repo.retryRows = [
      rawRow({ id: 'r-done', userId: 'u1', deviceId: 'd1', sessionId: 's1' }),
      rawRow({ id: 'r-old', userId: 'u2', deviceId: 'd2', sessionId: 's2' }),
    ]
    const { service, audit, session } = createService(repo)

    const result = await service.apply({})

    // 历史 forceQuitOnline 行全部幂等重试删除会话键（两次调用均成功）；不重复撤销 / 审计
    expect(result.revoked).toBe(0)
    expect(result.sessionKeysRevoked).toBe(0)
    expect(result.sessionKeysRetried).toBe(2)
    expect(result.sessionKeyDeleteFailures).toBe(0)
    expect(session.calls).toEqual([
      { userId: 'u1', deviceId: 'd1', sessionId: 's1' },
      { userId: 'u2', deviceId: 'd2', sessionId: 's2' },
    ])
    // 历史重试成功后同样清待清理标记（Convergence）
    expect(repo.clearedBatches).toEqual([['r-done', 'r-old']])
    expect(audit.events).toEqual([])
  })

  it('历史待清理行本轮失败：不清标记，下次 apply 仅重试仍待清理的行', async () => {
    const repo = new FakeRepository()
    repo.revoked = true
    repo.retryRows = [
      rawRow({ id: 'r-old-1', userId: 'u1', deviceId: 'd1', sessionId: 's1' }),
      rawRow({ id: 'r-old-2', userId: 'u2', deviceId: 'd2', sessionId: 's2' }),
    ]
    const session = new FakeSessionService()
    // 第一条（最老）失败多次后成功与否由 sessionId 决定：这里让 s1 始终失败
    const originalRevoke = session.revokeSession.bind(session)
    session.revokeSession = async (userId, deviceId, sessionId) => {
      if (sessionId === 's1') {
        session.attempts += 1
        throw new Error('redis down for s1')
      }
      await originalRevoke(userId, deviceId, sessionId)
    }
    const { service } = createService(repo, session)
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    try {
      const result = await service.apply({})

      expect(result.sessionKeysRetried).toBe(1)
      expect(result.sessionKeyDeleteFailures).toBe(1)
      expect(result.failedSessionKeys).toEqual([{ userId: 'u1', deviceId: 'd1', sessionId: 's1' }])
      // 只有成功清理的 s2 被清标记；s1 保留待清理
      expect(repo.clearedBatches).toEqual([['r-old-2']])
    } finally {
      warn.mockRestore()
    }
  })
})

describe('service getTargetInfo（--expect-db / --expect-host 的数据源）', () => {
  it('返回 host / port / database / role（不含密码）', async () => {
    const repo = new FakeRepository()
    const { service } = createService(repo)

    await expect(service.getTargetInfo()).resolves.toEqual({
      host: 'db.internal',
      port: 5432,
      database: 'walnut_pg',
      role: 'walnut',
    })
  })
})

describe('service getStats（活跃会话计数基线）', () => {
  let logLines: string[]

  beforeEach(() => {
    logLines = []
    vi.spyOn(Logger.prototype, 'log').mockImplementation((message?: unknown) => {
      logLines.push(String(message))
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('返回现役行总数与按端/域分组，并打 [AuthMetrics] active_sessions 行', async () => {
    const repo = new FakeRepository()
    repo.stats = {
      total: 3,
      byClientType: { 'admin-web': 2, miniapp: 1 },
      byRealm: { admin: 2, app: 1 },
    }
    const { service } = createService(repo)

    const stats = await service.getStats()

    expect(stats).toEqual({
      total: 3,
      byClientType: { 'admin-web': 2, miniapp: 1 },
      byRealm: { admin: 2, app: 1 },
    })
    expect(logLines.join('\n')).toContain('[AuthMetrics] active_sessions')
  })
})
