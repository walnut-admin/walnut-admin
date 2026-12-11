import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { DBTransactionHooksStore } from '@walnut-server/db'
import { describe, expect, it, vi } from 'vitest'
import { AppTechCacheAuthzService } from '../authz.cache'

/**
 * P2 收口（2026-12-11）：授权版本 INCR 后必须通知实时面（socket 层按 userId 断开）。
 *
 * `bumpVersion` 是角色变更 / 用户禁用或软删 / 切角色 / 改密 / 全端登出的共同出口；
 * 事件是 best-effort（监听器异常由 event-emitter 隔离），但发射本身不能漏。
 *
 * P1（架构复审）：事件必须在**事务提交后**发（回滚不得误踢 socket）。事务内调用只把
 * hook 排队，提交阶段执行；无事务上下文立即执行。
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
  it('版本 INCR 后发出 AUTH_AUTHZ_VERSION_BUMPED（带新版本号），且不做 SCAN 清理', async () => {
    const { service, cache, eventEmitter } = makeService()

    await expect(service.bumpVersion('user-1')).resolves.toBe(7)

    expect(cache.incr).toHaveBeenCalledWith('AUTH:USER:VERSION:user-1')
    expect(cache.delByPattern).not.toHaveBeenCalled()
    expect(eventEmitter.emit).toHaveBeenCalledExactlyOnceWith(
      WalnutAdminConstAppEvent.AUTH_AUTHZ_VERSION_BUMPED,
      { userId: 'user-1', version: 7 },
    )
  })

  it('事务内 bump：事件先排队，事务提交（hooks 执行）后才 emit；回滚即不 emit', async () => {
    const { service, eventEmitter } = makeService()

    const committedHooks: Array<() => Promise<void>> = []
    await DBTransactionHooksStore.run(committedHooks, async () => {
      await service.bumpVersion('user-tx')
      // 事务尚未提交：hook 已排队，但事件不能提前发出
      expect(eventEmitter.emit).not.toHaveBeenCalled()
      expect(committedHooks).toHaveLength(1)
    })

    // 提交阶段由事务拦截器统一执行
    for (const hook of committedHooks) {
      await hook()
    }
    expect(eventEmitter.emit).toHaveBeenCalledExactlyOnceWith(
      WalnutAdminConstAppEvent.AUTH_AUTHZ_VERSION_BUMPED,
      { userId: 'user-tx', version: 7 },
    )

    // 回滚场景：hook 不执行 ⇒ 不 emit
    eventEmitter.emit.mockClear()
    const rolledBackHooks: Array<() => Promise<void>> = []
    await DBTransactionHooksStore.run(rolledBackHooks, async () => {
      await service.bumpVersion('user-rollback')
    })
    expect(rolledBackHooks).toHaveLength(1)
    expect(eventEmitter.emit).not.toHaveBeenCalled()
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
    expect(cache.delByPattern).not.toHaveBeenCalled()
  })
})
