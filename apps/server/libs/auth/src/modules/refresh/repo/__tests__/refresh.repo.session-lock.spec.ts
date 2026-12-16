import type { EntityManager } from 'typeorm'
import { describe, expect, it } from 'vitest'
import { AuthRefreshRepositoryService } from '../refresh.repo.service'

/**
 * 用户级会话写链锁（`lockUserSessionScope`）与设备封禁撤销的加锁顺序。
 * refresh 轮换与 revoke-all / 按 sid 踢 / signout / security-policy / 设备封禁
 * 必须共享同一把事务级 advisory 锁；这里钉住 SQL 形态、非事务退化为 no-op、
 * 以及设备封禁「读 active owner → 按 userId 排序加锁 → UPDATE」的顺序。
 */

const LOCK_SQL = 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))'

function lockKeyValue(userId: string): string {
  return `auth.session:${userId}`
}

describe('authRefreshRepositoryService.lockUserSessionScope', () => {
  it('活跃事务内按 userId 归一化键获取 pg_advisory_xact_lock', async () => {
    const queries: Array<{ sql: string; params?: unknown[] }> = []
    const em = {
      queryRunner: { isTransactionActive: true },
      query: async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params })
        return []
      },
    } as unknown as EntityManager
    const service = new AuthRefreshRepositoryService({ manager: {} } as never)

    await service.lockUserSessionScope('11111111-1111-4111-8111-111111111111', em)

    expect(queries).toEqual([
      { sql: LOCK_SQL, params: [lockKeyValue('11111111-1111-4111-8111-111111111111')] },
    ])
  })

  it('无 em / 非活跃事务不拿锁（连接级 manager 或自动提交语句上没有事务级锁语义）', async () => {
    let queried = false
    const dataSource = {
      manager: {
        getRepository: () => {
          throw new Error('lock no-op should not touch repository')
        },
      },
    }
    const service = new AuthRefreshRepositoryService(dataSource as never)
    const inactiveEm = {
      queryRunner: { isTransactionActive: false },
      query: async () => {
        queried = true
        return []
      },
    } as unknown as EntityManager

    await service.lockUserSessionScope('user-1')
    await service.lockUserSessionScope('user-1', inactiveEm)

    expect(queried).toBe(false)
  })
})

describe('authRefreshRepositoryService.updateRevokedByDeviceId', () => {
  it('先读 active owner，按 userId 排序加用户级锁，再执行 UPDATE（防并发轮换漏撤）', async () => {
    const order: string[] = []
    const queries: Array<{ sql: string; params?: unknown[] }> = []
    const updates: unknown[] = []
    const repository = {
      find: async () => {
        order.push('find')
        return [{ userId: 'user-b' }, { userId: 'user-a' }, { userId: 'user-b' }]
      },
      update: async (...args: unknown[]) => {
        order.push('update')
        updates.push(args)
        return { affected: 2 }
      },
    }
    const em = {
      queryRunner: { isTransactionActive: true },
      getRepository: () => repository,
      query: async (sql: string, params?: unknown[]) => {
        order.push('lock')
        queries.push({ sql, params })
        return []
      },
    } as unknown as EntityManager
    const service = new AuthRefreshRepositoryService({ manager: repository } as never)

    const userIds = await service.updateRevokedByDeviceId('dev-1', 'deviceBanned', em)

    expect(order).toEqual(['find', 'lock', 'lock', 'update'])
    expect(queries).toEqual([
      { sql: LOCK_SQL, params: [lockKeyValue('user-a')] },
      { sql: LOCK_SQL, params: [lockKeyValue('user-b')] },
    ])
    expect(updates).toEqual([
      [
        { deviceId: 'dev-1', revoked: false },
        { revoked: true, revokeReason: 'deviceBanned' },
      ],
    ])
    expect(userIds).toEqual(['user-a', 'user-b'])
  })
})
