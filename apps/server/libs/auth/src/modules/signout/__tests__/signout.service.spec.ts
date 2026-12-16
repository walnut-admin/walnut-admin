import type { EntityManager } from 'typeorm'
import { DBTransactionHooksStore } from '@walnut-server/db'
import { describe, expect, it, vi } from 'vitest'
import { AuthSignoutService } from '../signout.service'

/**
 * ADMIN_KICK 审计的 actorId 落点：管理员 force-quit 必须把操作者 userId 写进审计事件
 * （此前 `actorId` 字段全仓无写入点，审计只能看到「某用户被踢」而看不到「谁踢的」）。
 */

const TARGET_USER_ID = '11111111-1111-4111-8111-111111111111'
const ACTOR_ID = '22222222-2222-4222-8222-222222222222'
const DEVICE_ID = `d1_${'c'.repeat(32)}`
const EM = { marker: 'entity-manager' } as unknown as EntityManager

function createService() {
  const emits: unknown[][] = []
  const revokeRTForUserDevice = vi.fn(async () => true)

  const service = new AuthSignoutService(
    {} as never,
    { revokeRTForUserDevice } as never,
    { revokeSession: vi.fn(async () => undefined) } as never,
    { delVerifiedCache: vi.fn(async () => undefined) } as never,
    {} as never,
    {} as never,
    {} as never,
    { emit: (...args: unknown[]) => emits.push(args) } as never,
  )

  return { service, emits, revokeRTForUserDevice }
}

describe('authSignoutService.admin-kick：审计 actorId', () => {
  it('离线设备踢人：ADMIN_KICK 事件带上操作者 actorId 与目标用户', async () => {
    const { service, emits } = createService()

    await service.doSignout(
      TARGET_USER_ID,
      {
        trigger: 'admin-kick',
        deviceId: DEVICE_ID,
        fingerprint: 'fp',
        isOnline: false,
        actorId: ACTOR_ID,
      },
      EM,
    )

    const event = emits[0]?.[0] as {
      type: string
      actorId?: string | null
      targetUserId?: string | null
      userId?: string | null
      deviceId?: string | null
    }
    expect(event).toMatchObject({
      type: 'admin_kick',
      actorId: ACTOR_ID,
      targetUserId: TARGET_USER_ID,
      userId: TARGET_USER_ID,
      deviceId: DEVICE_ID,
    })
  })

  it('在线设备踢人同样带 actorId（socket 通知分支）', async () => {
    const emits: unknown[][] = []
    const forceQuitMonitorBySocket = vi.fn(async () => undefined)
    const service = new AuthSignoutService(
      {} as never,
      { revokeRTForUserDevice: vi.fn(async () => true) } as never,
      { revokeSession: vi.fn(async () => undefined) } as never,
      { delVerifiedCache: vi.fn(async () => undefined) } as never,
      {} as never,
      {} as never,
      { forceQuitMonitorBySocket } as never,
      { emit: (...args: unknown[]) => emits.push(args) } as never,
    )

    await service.doSignout(
      TARGET_USER_ID,
      {
        trigger: 'admin-kick',
        deviceId: DEVICE_ID,
        fingerprint: 'fp',
        isOnline: true,
        actorId: ACTOR_ID,
      },
      EM,
    )

    expect(forceQuitMonitorBySocket).toHaveBeenCalledOnce()
    expect((emits[0]?.[0] as { actorId?: string }).actorId).toBe(ACTOR_ID)
  })
})

describe('authSignoutService.security-policy：BE-05 提交后清理 + 保留新会话 sid', () => {
  function createPolicyService() {
    const revokeRTForUser = vi.fn(async () => undefined)
    const revokeSession = vi.fn(async () => undefined)
    const revokeSessionExcluding = vi.fn(async () => undefined)
    const bumpVersion = vi.fn(async () => 1)
    const clearUserPermissionsCache = vi.fn(async () => undefined)
    const delVerifiedCacheForUser = vi.fn(async () => undefined)
    const forceQuitMonitorsBySocket = vi.fn(async () => undefined)

    const service = new AuthSignoutService(
      { clearUserPermissionsCache } as never,
      { revokeRTForUser } as never,
      { revokeSession, revokeSessionExcluding } as never,
      { delVerifiedCacheForUser } as never,
      { bumpVersion } as never,
      {} as never,
      { forceQuitMonitorsBySocket } as never,
      { emit: vi.fn() } as never,
    )

    return {
      service,
      revokeRTForUser,
      revokeSession,
      revokeSessionExcluding,
      bumpVersion,
      clearUserPermissionsCache,
      delVerifiedCacheForUser,
      forceQuitMonitorsBySocket,
    }
  }

  it('事务内只排 after-commit hook：回滚路径不删旧会话；提交后按 preserveSessionIds 保留新 sid', async () => {
    const mocks = createPolicyService()
    const preserveSessionIds = new Set<string>(['new-sid-hex'])
    const hooks: Array<() => Promise<void>> = []

    await DBTransactionHooksStore.run(hooks, async () => {
      await mocks.service.doSignout(
        TARGET_USER_ID,
        { trigger: 'security-policy', revokeReason: 'updatePhoneNumber' },
        EM,
        { preserveSessionIds },
      )

      // 事务提交前：RT 行撤销 / av bump 已排入 DB/Redis 写腿，但 Redis 会话清理一个都没执行
      expect(mocks.revokeRTForUser).toHaveBeenCalledExactlyOnceWith(
        TARGET_USER_ID,
        EM,
        'updatePhoneNumber',
        expect.objectContaining({ preserveSessionIds, skipSessionCleanup: true }),
      )
      expect(mocks.bumpVersion).toHaveBeenCalledExactlyOnceWith(TARGET_USER_ID)
      expect(mocks.revokeSession).not.toHaveBeenCalled()
      expect(mocks.revokeSessionExcluding).not.toHaveBeenCalled()
      expect(hooks).toHaveLength(1)
    })

    // 事务回滚（hooks 未执行）→ 旧会话保持完好（不被提前删除）
    expect(mocks.revokeSession).not.toHaveBeenCalled()
    expect(mocks.revokeSessionExcluding).not.toHaveBeenCalled()

    // 提交路径：执行 hook → 排除新 sid 清旧会话 + 清权限/MFA 缓存
    await hooks[0]!()
    expect(mocks.revokeSessionExcluding).toHaveBeenCalledExactlyOnceWith(
      TARGET_USER_ID,
      preserveSessionIds,
    )
    expect(mocks.revokeSession).not.toHaveBeenCalled()
    expect(mocks.clearUserPermissionsCache).toHaveBeenCalledExactlyOnceWith(TARGET_USER_ID)
    expect(mocks.delVerifiedCacheForUser).toHaveBeenCalledExactlyOnceWith(TARGET_USER_ID)
    expect(mocks.forceQuitMonitorsBySocket).toHaveBeenCalledExactlyOnceWith(
      TARGET_USER_ID,
      'updatePhoneNumber',
    )
  })

  it('未传 preserveSessionIds 时保持原全量清理语义', async () => {
    const mocks = createPolicyService()
    const hooks: Array<() => Promise<void>> = []

    await DBTransactionHooksStore.run(hooks, async () => {
      await mocks.service.doSignout(
        TARGET_USER_ID,
        { trigger: 'security-policy', revokeReason: 'updatePass' },
        EM,
      )
    })
    await hooks[0]!()

    expect(mocks.revokeSession).toHaveBeenCalledExactlyOnceWith(TARGET_USER_ID)
    expect(mocks.revokeSessionExcluding).not.toHaveBeenCalled()
    // 安全策略路径自己拥有会话清理（revokeRTForUser 跳过），只清理一次
    expect(mocks.revokeRTForUser).toHaveBeenCalledExactlyOnceWith(
      TARGET_USER_ID,
      EM,
      'updatePass',
      { skipSessionCleanup: true },
    )
  })

  it('提交回滚（hooks 未执行）时不清理会话，且 av bump 不产生额外会话撤销事件', async () => {
    const mocks = createPolicyService()
    const hooks: Array<() => Promise<void>> = []

    await DBTransactionHooksStore.run(hooks, async () => {
      await mocks.service.doSignout(
        TARGET_USER_ID,
        { trigger: 'security-policy', revokeReason: 'updatePass' },
        EM,
      )
    })

    // 事务回滚：hook 未执行 → 会话键保持完好
    expect(hooks).toHaveLength(1)
    expect(mocks.revokeSession).not.toHaveBeenCalled()
    expect(mocks.revokeSessionExcluding).not.toHaveBeenCalled()
    expect(mocks.revokeRTForUser).toHaveBeenCalledOnce()
  })
})
