import type { EntityManager } from 'typeorm'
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
