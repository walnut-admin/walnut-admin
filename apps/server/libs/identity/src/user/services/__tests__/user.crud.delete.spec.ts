import type { EntityManager } from 'typeorm'
import { Logger } from '@nestjs/common'
import { WalnutAdminConstSafeUserId } from '@walnut-server/const/role'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SysUserCrudService } from '../user.crud.service'

/**
 * 用户软删要顺手清掉该用户的锁缓存。
 * 判据：`WALNUT_CACHE_SECURITY:LOCK:<uid>:*`（global / 各设备键 / UNLOCK_AUTH）**无 TTL**，
 * 被软删用户若曾置锁就留下孤儿键（恢复删除或重建同 uuid 时读到旧锁定态）。
 * 清理走 `AppTechCacheLockService.clearUserLockCache`（既有 API），且是 best-effort：
 * 缓存抖动不得把已成功的删除变成 500 —— 失败只 logger.warn。
 */

const TARGET_ID = '11111111-1111-4111-8111-111111111111'
const OPERATOR_ID = '99999999-9999-4999-8999-999999999999'
const EM = { marker: 'entity-manager' } as unknown as EntityManager

function makeService(options?: { clearUserLockCache?: () => Promise<void> }) {
  const deleteSoftById = vi.fn(async () => ({ id: TARGET_ID, deleted: true }))
  const invalidateForUser = vi.fn(async () => undefined)
  const clearUserLockCache = vi.fn(options?.clearUserLockCache ?? (async () => undefined))
  const delPermissionsForUser = vi.fn(async () => undefined)
  const bumpVersionAfterCommit = vi.fn(async () => undefined)

  const service = new SysUserCrudService(
    { deleteSoftById } as never,
    {} as never,
    {} as never,
    { delPermissionsForUser } as never,
    { clearUserLockCache } as never,
    { bumpVersionAfterCommit } as never,
    { invalidateForUser },
    { assertTargetUserProtected: vi.fn(async () => undefined) },
  )

  return {
    service,
    deleteSoftById,
    invalidateForUser,
    clearUserLockCache,
    delPermissionsForUser,
    bumpVersionAfterCommit,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('userCrudService.delete：锁缓存清理（P6）', () => {
  it('删除成功 → data-scope 与锁缓存都被清理（锁缓存按 uid 清）', async () => {
    const { service, deleteSoftById, invalidateForUser, clearUserLockCache } = makeService()

    await expect(service.delete(TARGET_ID, OPERATOR_ID, EM)).resolves.toEqual({
      id: TARGET_ID,
      deleted: true,
    })

    expect(deleteSoftById).toHaveBeenCalledExactlyOnceWith(TARGET_ID, OPERATOR_ID, EM)
    expect(invalidateForUser).toHaveBeenCalledExactlyOnceWith(TARGET_ID)
    expect(clearUserLockCache).toHaveBeenCalledExactlyOnceWith(TARGET_ID)
  })

  it('锁缓存清理抛错 → 删除仍然成功（best-effort，只 warn 不冒泡）', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const { service, deleteSoftById, invalidateForUser, clearUserLockCache } = makeService({
      clearUserLockCache: async () => {
        throw new Error('redis down')
      },
    })

    await expect(service.delete(TARGET_ID, OPERATOR_ID, EM)).resolves.toEqual({
      id: TARGET_ID,
      deleted: true,
    })

    expect(deleteSoftById).toHaveBeenCalledOnce()
    // 锁缓存失败不影响同批的 data-scope 失效（两者互不依赖）
    expect(invalidateForUser).toHaveBeenCalledOnce()
    expect(clearUserLockCache).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledOnce()
    expect(String(warn.mock.calls[0]?.[0])).toContain(TARGET_ID)
    expect(String(warn.mock.calls[0]?.[0])).toContain('redis down')
  })

  it('自删 / 删安全用户被前置守卫拒掉 → 既不落库也不碰锁缓存', async () => {
    const { service, deleteSoftById, clearUserLockCache } = makeService()

    await expect(service.delete(TARGET_ID, TARGET_ID, EM)).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )

    const [safeUserId] = WalnutAdminConstSafeUserId
    if (safeUserId === undefined) throw new Error('WalnutAdminConstSafeUserId 不应为空')
    await expect(service.delete(safeUserId, OPERATOR_ID, EM)).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )

    expect(deleteSoftById).not.toHaveBeenCalled()
    expect(clearUserLockCache).not.toHaveBeenCalled()
  })
})
