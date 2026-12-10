import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { describe, expect, it, vi } from 'vitest'
import { AuthSessionService } from '../session.service'

/**
 * P1-5（2026-12-11）：会话键的 sid 归一。
 *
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

  return {
    service: new AuthSessionService(cache as never, tokenService as never, settings as never),
    cache,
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
})
