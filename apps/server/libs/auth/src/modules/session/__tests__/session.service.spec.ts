import { Buffer } from 'node:buffer'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { WalnutAdminExceptionSessionAbsoluteExpired } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { AuthSessionService } from '../session.service'

/**
 * 会话键的 sid 归一。
 * RT 行的 `session_id` 是 PG `uuid`（带连字符），AT/RT JWT 的 `sid` 是 32 hex。
 * 会话键必须统一成无连字符小写 —— 否则「按 RT 行 sessionId 删会话」会静默 miss，
 * 表现为「revoke-all 后旧 AT 仍然可用」（auth-p1.api-spec 实测抓出）。
 */

function makeService() {
  const cache = {
    get: vi.fn(async () => null),
    expire: vi.fn(async () => undefined),
    del: vi.fn(async () => undefined),
    delByPattern: vi.fn(async () => undefined),
  }
  const tokenService = { getRefreshTokenExpireSeconds: () => 3600 }
  const settings = {}
  const eventEmitter = { emit: vi.fn() }

  return {
    service: new AuthSessionService(
      cache as never,
      tokenService as never,
      settings as never,
      eventEmitter as never,
    ),
    cache,
    eventEmitter,
  }
}

describe('authSessionService：会话键 sid 归一', () => {
  it('uuid 形态（带连字符/大写）与 32 hex 命中同一个键', async () => {
    const { service, cache } = makeService()

    await service.getAuthSessionKeyHash('u1', 'd1', 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE')
    expect(cache.get).toHaveBeenLastCalledWith(
      `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:u1:d1:aaaaaaaabbbbccccddddeeeeeeeeeeee`,
    )

    await service.getAuthSessionKeyHash('u1', 'd1', 'aaaaaaaabbbbccccddddeeeeeeeeeeee')
    expect(cache.get).toHaveBeenLastCalledWith(
      `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:u1:d1:aaaaaaaabbbbccccddddeeeeeeeeeeee`,
    )
  })

  it('revokeSession 按 sid 精确删时同样归一', async () => {
    const { service, cache } = makeService()

    await service.revokeSession('u1', 'd1', 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE')

    expect(cache.delByPattern).toHaveBeenCalledWith(
      `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:u1:d1:aaaaaaaabbbbccccddddeeeeeeeeeeee`,
    )
  })

  it('revokeSession 发出 AUTH_SESSION_REVOKED，范围随入参三档（user / device / session）', async () => {
    const { service, eventEmitter } = makeService()

    await service.revokeSession('u1')
    expect(eventEmitter.emit).toHaveBeenLastCalledWith(
      WalnutAdminConstAppEvent.AUTH_SESSION_REVOKED,
      { userId: 'u1' },
    )

    await service.revokeSession('u1', 'd1')
    expect(eventEmitter.emit).toHaveBeenLastCalledWith(
      WalnutAdminConstAppEvent.AUTH_SESSION_REVOKED,
      { userId: 'u1', deviceId: 'd1' },
    )

    await service.revokeSession('u1', 'd1', 'sid-1')
    expect(eventEmitter.emit).toHaveBeenLastCalledWith(
      WalnutAdminConstAppEvent.AUTH_SESSION_REVOKED,
      { userId: 'u1', deviceId: 'd1', sessionId: 'sid-1' },
    )
  })

  it('未注入 EventEmitter 时撤销照常完成（纯单测 / 无实时面组合零副作用）', async () => {
    const cache = { delByPattern: vi.fn(async () => undefined) }
    const service = new AuthSessionService(
      cache as never,
      { getRefreshTokenExpireSeconds: () => 3600 } as never,
      {} as never,
    )

    await expect(service.revokeSession('u1')).resolves.toBeUndefined()
    expect(cache.delByPattern).toHaveBeenCalledOnce()
  })

  it('revokeSessionExcluding 只删旧会话，保留新 sid（含 uuid 归一）', async () => {
    const newHex = 'a'.repeat(32)
    const oldHex = '0'.repeat(32)
    const otherHex = 'b'.repeat(32)
    const cache = {
      get: vi.fn(async () => null),
      expire: vi.fn(async () => undefined),
      del: vi.fn(async () => undefined),
      delByPattern: vi.fn(async () => undefined),
      keysByPattern: vi.fn(async () => [
        `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:u1:d1:${oldHex}`,
        `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:u1:d1:${newHex}`,
        `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:u1:d2:${otherHex}`,
      ]),
    }
    const eventEmitter = { emit: vi.fn() }
    const service = new AuthSessionService(
      cache as never,
      { getRefreshTokenExpireSeconds: () => 3600 } as never,
      {} as never,
      eventEmitter as never,
    )

    // 调用方传 PG uuid 形态的新 sid，键内是无连字符 32 hex —— 归一后仍保留新键
    await service.revokeSessionExcluding('u1', new Set(['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa']))

    expect(cache.del).toHaveBeenCalledWith(
      `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:u1:d1:${oldHex}`,
    )
    expect(cache.del).toHaveBeenCalledWith(
      `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:u1:d2:${otherHex}`,
    )
    expect(cache.del).not.toHaveBeenCalledWith(
      `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:u1:d1:${newHex}`,
    )
    // 单 owner 清理只发一次撤销事件（重复清理会双发）
    expect(eventEmitter.emit).toHaveBeenCalledExactlyOnceWith(
      WalnutAdminConstAppEvent.AUTH_SESSION_REVOKED,
      { userId: 'u1' },
    )
  })

  it('三态读取：Redis get 拒绝 → getAuthSessionRecordOrError 返回 error（不伪装 missing）', async () => {
    const cache = { get: vi.fn(async () => Promise.reject(new Error('redis down'))) }
    const service = new AuthSessionService(
      cache as never,
      { getRefreshTokenExpireSeconds: () => 3600 } as never,
      {} as never,
    )

    // 精确区分「键缺失」（null）与「读失败」（error）
    await expect(service.getAuthSessionRecordOrError('u1', 'd1', 'sid-1')).resolves.toBe('error')
    await expect(service.getAuthSessionState('u1', 'd1', 'sid-1')).resolves.toBe('error')
    // 旧调用面保持 fail-closed null（JWT 侧按 40101 处理），但不等于 missing 语义
    await expect(service.getAuthSessionRecord('u1', 'd1', 'sid-1')).resolves.toBeNull()
  })

  it('三态读取：键确实缺失 → OrError / state 均为缺失态', async () => {
    const cache = { get: vi.fn(async () => null) }
    const service = new AuthSessionService(
      cache as never,
      { getRefreshTokenExpireSeconds: () => 3600 } as never,
      {} as never,
    )

    await expect(service.getAuthSessionRecordOrError('u1', 'd1', 'sid-1')).resolves.toBeNull()
    await expect(service.getAuthSessionState('u1', 'd1', 'sid-1')).resolves.toBe('missing')
  })

  it('touchAuthSessionTTL 遇到绝对过期 → 删键并抛 40123（不是静默返回）', async () => {
    const cache = {
      get: vi.fn(async () => ({
        authSessionKeyHash: Buffer.alloc(32, 1),
        realm: 'admin',
        clientType: 'admin-web',
        absoluteExpiresAt: Date.now() - 1_000,
      })),
      expire: vi.fn(async () => undefined),
      del: vi.fn(async () => undefined),
      delByPattern: vi.fn(async () => undefined),
    }
    const service = new AuthSessionService(
      cache as never,
      { getRefreshTokenExpireSeconds: () => 3600 } as never,
      {} as never,
    )

    await expect(service.touchAuthSessionTTL('u1', 'd1', 'sid-1')).rejects.toBeInstanceOf(
      WalnutAdminExceptionSessionAbsoluteExpired,
    )
    expect(cache.del).toHaveBeenCalledOnce()
    expect(cache.expire).not.toHaveBeenCalled()
  })
})
