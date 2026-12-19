import { describe, expect, it, vi } from 'vitest'
import { AppMonitorCacheController } from '../cache.controller'

/**
 * 监控台全量清缓存（clear）绕过 setAppSettings 直接操作 Redis：
 * 必须同步失效 appSettings 进程内 memo 并广播其他实例（与 deleteCache 同口径），
 * 否则清缓存后本进程仍可能继续读旧 memo。
 */
describe('appMonitorCacheController.clearCache', () => {
  it('clear 后失效 appSettings memo（并返回 true）', async () => {
    const clear = vi.fn(async () => true)
    const invalidateMemoForExternalCacheRemoval = vi.fn()
    const controller = new AppMonitorCacheController(
      { clear } as never,
      { invalidateMemoForExternalCacheRemoval } as never,
    )

    await expect(controller.clearCache()).resolves.toBe(true)
    expect(clear).toHaveBeenCalledOnce()
    expect(invalidateMemoForExternalCacheRemoval).toHaveBeenCalledOnce()
  })
})
