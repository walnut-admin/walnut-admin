import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { describe, expect, it, vi } from 'vitest'
import { AppTechCacheAuthzService } from '../authz.cache'

/**
 * P2 收口（2026-12-11）：授权版本 INCR 后必须通知实时面（socket 层按 userId 断开）。
 *
 * `bumpVersion` 是角色变更 / 用户禁用或软删 / 切角色 / 改密 / 全端登出的共同出口；
 * 事件是 best-effort（监听器异常由 event-emitter 隔离），但发射本身不能漏。
 */

function makeService() {
  const cache = {
    incr: vi.fn(async () => 7),
    delByPattern: vi.fn(async () => undefined),
    getNumber: vi.fn(async () => 7),
    del: vi.fn(async () => undefined),
    set: vi.fn(async () => undefined),
  }
  const eventEmitter = { emit: vi.fn() }
  const tokenService = { getAccessTokenExpireSeconds: () => 1800 }

  const service = new AppTechCacheAuthzService(
    cache as never,
    tokenService as never,
    eventEmitter as never,
  )

  return { service, cache, eventEmitter }
}

describe('authzCache.bumpVersion：P2 实时面通知', () => {
  it('版本 INCR + 清快照后发出 AUTH_AUTHZ_VERSION_BUMPED（带新版本号）', async () => {
    const { service, cache, eventEmitter } = makeService()

    await expect(service.bumpVersion('user-1')).resolves.toBe(7)

    expect(cache.incr).toHaveBeenCalledWith('AUTH:USER:VERSION:user-1')
    expect(cache.delByPattern).toHaveBeenCalledWith('AUTH:USER:AUTHZ:user-1:*')
    expect(eventEmitter.emit).toHaveBeenCalledExactlyOnceWith(
      WalnutAdminConstAppEvent.AUTH_AUTHZ_VERSION_BUMPED,
      { userId: 'user-1', version: 7 },
    )
  })

  it('未注入 EventEmitter（纯单测 / 无实时面组合）时版本失效照常完成', async () => {
    const cache = {
      incr: vi.fn(async () => 3),
      delByPattern: vi.fn(async () => undefined),
    }
    const service = new AppTechCacheAuthzService(
      cache as never,
      { getAccessTokenExpireSeconds: () => 1800 } as never,
    )

    await expect(service.bumpVersion('user-2')).resolves.toBe(3)
    expect(cache.delByPattern).toHaveBeenCalledOnce()
  })
})
