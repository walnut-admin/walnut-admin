import type { EntityManager } from 'typeorm'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { AppMonitorUserService, monitorUnboundVisitorId } from '../user.service'

/**
 * 心跳 upsert：行键 = 服务端 deviceId；visitorId 兼容口径（round3 40099 根因修复）。
 * 旧口径「已存行指纹不同 / 指纹属于另一台设备 → 40099」会让同一指纹在清 cookie / 新上下文 /
 * 并发首写后的心跳永久失败。新口径：已有行保留原值；空闲指纹首写；指纹被占 / 23505 →
 * `unbound-device:<deviceId>` 占位值建行（不抢旧行、不 40099）。
 * 负对照：把 filter 改回 `{ visitorId }`；把指纹不同/被占改回 40099；删掉 23505 回落占位值；
 * 删掉空 deviceId no-op；删掉 `delete updatePayload.deviceId`。
 */

const DEVICE_ID = `d1_${'b'.repeat(32)}`
const OTHER_DEVICE_ID = `d2_${'c'.repeat(32)}`
const VISITOR_ID = '020ce1fb9ab27da269915faff17a6814'
const ATTACKER_VISITOR_ID = 'ffffffffffffffffffffffffffffffff'
const EM = { marker: 'entity-manager' } as unknown as EntityManager

interface IRepoCall {
  filter: Record<string, unknown>
  update: Record<string, unknown>
  options: Record<string, unknown>
}

interface IAdoptCall {
  id: string
  visitorId: string
  deviceId: string
  update: Record<string, unknown>
}

function createService(
  options: {
    rowExists?: boolean
    boundVisitorId?: string
    visitorRow?: { id: string; visitorId: string; deviceId: string | null } | null
    adoptResult?: { id: string; userId?: string | null; left?: boolean } | null
  } = {},
) {
  const calls: IRepoCall[] = []
  const adoptCalls: IAdoptCall[] = []

  const findOneAndUpdate = vi.fn(
    async (
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      opts: Record<string, unknown>,
    ) => {
      calls.push({ filter, update, options: opts })
      return options.rowExists === false ? null : { id: 'spec-row', userId: null, left: false }
    },
  )

  // 首写时序：行还不存在 ⇒ null（不参与校验）；行存在时返回「这台设备已登记的指纹」
  const findFirstByDeviceId = vi.fn(async () =>
    options.boundVisitorId === undefined ? null : { visitorId: options.boundVisitorId },
  )

  const findFirstByVisitorId = vi.fn(async () => options.visitorRow ?? null)

  const adoptPhantomRow = vi.fn(
    async (id: string, visitorId: string, deviceId: string, update: Record<string, unknown>) => {
      adoptCalls.push({ id, visitorId, deviceId, update })
      return options.adoptResult ?? null
    },
  )

  const updateUserDeviceLastActiveAt = vi.fn(async () => undefined)
  const updateDeviceActive = vi.fn(async () => undefined)

  const service = new AppMonitorUserService(
    {} as never,
    { updateUserDeviceLastActiveAt } as never,
    {} as never,
    { updateDeviceActive } as never,
    {} as never,
    { findOneAndUpdate, findFirstByDeviceId, findFirstByVisitorId, adoptPhantomRow } as never,
    {} as never,
    { assertUserInScope: vi.fn(async () => undefined) } as never,
  )

  return {
    service,
    calls,
    adoptCalls,
    findOneAndUpdate,
    findFirstByDeviceId,
    findFirstByVisitorId,
    adoptPhantomRow,
    updateUserDeviceLastActiveAt,
    updateDeviceActive,
  }
}

describe('appMonitorUserService.updateState：行键是服务端 deviceId（B6）+ visitorId 与本设备已存行比（B5 收尾）', () => {
  it('filter 按入参 deviceId（不是 body 的 visitorId）', async () => {
    const { service, calls } = createService()

    await service.updateState(DEVICE_ID, { visitorId: VISITOR_ID, focus: true }, EM)

    expect(calls).toHaveLength(1)
    // 旧实现这里是 { visitorId: VISITOR_ID } —— 直接就是漏洞本身（负对照）
    expect(calls[0]?.filter).toEqual({ deviceId: DEVICE_ID })
  })

  it('首写（本设备还没有行）⇒ 放行，且 body 的 visitorId 随首行登记落库', async () => {
    const { service, calls } = createService()

    await service.updateState(DEVICE_ID, { visitorId: VISITOR_ID, auth: true }, EM)

    expect(calls).toHaveLength(1)
    expect(calls[0]?.update.visitorId).toBe(VISITOR_ID)
  })

  it('已存行的指纹与 body 不一致 ⇒ 不 40099、不回写 visitorId，仍更新状态', async () => {
    // 这台设备第一次心跳登记了 VISITOR_ID；后续指纹漂移 / 多上下文共享指纹不再拒心跳。
    const { service, calls } = createService({ boundVisitorId: VISITOR_ID })

    await expect(
      service.updateState(DEVICE_ID, { visitorId: ATTACKER_VISITOR_ID, focus: true }, EM),
    ).resolves.toBe(true)

    expect(calls).toHaveLength(1)
    expect(calls[0]?.filter).toEqual({ deviceId: DEVICE_ID })
    // 已存 visitorId 保持原值：请求体里的不同指纹不得覆盖（也避免撞唯一约束）
    expect(calls[0]?.update).not.toHaveProperty('visitorId')
    expect(calls[0]?.update).toMatchObject({ focus: true, deviceId: DEVICE_ID })
  })

  it('已存行的指纹与 body 一致 ⇒ 正常 upsert（真实客户端的心跳）', async () => {
    const { service, calls } = createService({ boundVisitorId: VISITOR_ID })

    await service.updateState(DEVICE_ID, { visitorId: VISITOR_ID, focus: true }, EM)

    expect(calls).toHaveLength(1)
    expect(calls[0]?.filter).toEqual({ deviceId: DEVICE_ID })
  })

  it('请求体夹带的 deviceId 被丢弃（写集里的 deviceId 恒等于入参）', async () => {
    const { service, calls } = createService()
    const attackerDeviceId = 'a'.repeat(64)

    await service.updateState(
      DEVICE_ID,
      { visitorId: VISITOR_ID, deviceId: attackerDeviceId, focus: true },
      EM,
    )

    expect(calls[0]?.update.deviceId).toBe(DEVICE_ID)
  })

  it('auth=false 的显式清零仍然生效（P2-31 语义不受影响）', async () => {
    const { service, calls } = createService()

    await service.updateState(DEVICE_ID, { visitorId: VISITOR_ID, auth: false }, EM)

    expect(calls[0]?.update.userId).toBeNull()
  })

  it('行查不到（repo 返回 null）⇒ 返回 false，不抛', async () => {
    const { service } = createService({ rowExists: false })

    await expect(service.updateState(DEVICE_ID, { visitorId: VISITOR_ID }, EM)).resolves.toBe(false)
  })

  it('空 / 纯空白 deviceId（设备注册前的匿名心跳）⇒ 直接返回 false，不做任何 repo 读写', async () => {
    for (const blankDeviceId of ['', '   ', '\t\n']) {
      const h = createService()

      await expect(
        h.service.updateState(blankDeviceId, { visitorId: VISITOR_ID, focus: true }, EM),
      ).resolves.toBe(false)

      expect(h.findFirstByDeviceId, JSON.stringify(blankDeviceId)).not.toHaveBeenCalled()
      expect(h.findFirstByVisitorId, JSON.stringify(blankDeviceId)).not.toHaveBeenCalled()
      expect(h.adoptPhantomRow, JSON.stringify(blankDeviceId)).not.toHaveBeenCalled()
      expect(h.findOneAndUpdate, JSON.stringify(blankDeviceId)).not.toHaveBeenCalled()
      expect(h.updateUserDeviceLastActiveAt, JSON.stringify(blankDeviceId)).not.toHaveBeenCalled()
      expect(h.updateDeviceActive, JSON.stringify(blankDeviceId)).not.toHaveBeenCalled()
    }
  })

  it('真实 deviceId（无既有行、无幽灵行）⇒ 正常 upsert 建行', async () => {
    const h = createService()

    await expect(
      h.service.updateState(
        DEVICE_ID,
        { visitorId: VISITOR_ID, auth: true, focus: true, currentRouter: '/home' },
        EM,
      ),
    ).resolves.toBe(true)

    expect(h.findFirstByVisitorId).toHaveBeenCalledWith(VISITOR_ID, EM)
    expect(h.adoptPhantomRow).not.toHaveBeenCalled()
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]?.filter).toEqual({ deviceId: DEVICE_ID })
    expect(h.calls[0]?.update).toMatchObject({
      deviceId: DEVICE_ID,
      visitorId: VISITOR_ID,
      auth: true,
      focus: true,
      currentRouter: '/home',
    })
    expect(h.calls[0]?.options).toEqual({ upsert: true })
  })

  it('历史幽灵行（deviceId 空 + 同 visitorId）⇒ 收养/更新为真实 deviceId，不再 insert', async () => {
    for (const blankDeviceId of ['', null, '   ']) {
      const h = createService({
        visitorRow: { id: 'phantom-row', visitorId: VISITOR_ID, deviceId: blankDeviceId },
        adoptResult: { id: 'phantom-row', userId: null, left: false },
      })

      await expect(
        h.service.updateState(
          DEVICE_ID,
          { visitorId: VISITOR_ID, auth: true, focus: true, currentRouter: '/home' },
          EM,
        ),
      ).resolves.toBe(true)

      expect(h.findFirstByVisitorId).toHaveBeenCalledWith(VISITOR_ID, EM)
      expect(h.adoptPhantomRow).toHaveBeenCalledOnce()
      expect(h.adoptPhantomRow).toHaveBeenCalledWith(
        'phantom-row',
        VISITOR_ID,
        DEVICE_ID,
        expect.objectContaining({
          visitorId: VISITOR_ID,
          auth: true,
          focus: true,
          currentRouter: '/home',
        }),
        EM,
      )
      expect(h.adoptCalls[0]?.update).not.toHaveProperty('deviceId')
      expect(h.findOneAndUpdate).not.toHaveBeenCalled()
      expect(h.updateUserDeviceLastActiveAt).toHaveBeenCalledWith(DEVICE_ID, undefined, EM)
      expect(h.updateDeviceActive).toHaveBeenCalledWith(DEVICE_ID, true, EM)
    }
  })

  it('visitorId 已绑定另一台真实设备 ⇒ 不接管旧行，用占位值建本设备行（不 40099）', async () => {
    const h = createService({
      visitorRow: { id: 'other-row', visitorId: VISITOR_ID, deviceId: OTHER_DEVICE_ID },
    })

    await expect(
      h.service.updateState(DEVICE_ID, { visitorId: VISITOR_ID, focus: true }, EM),
    ).resolves.toBe(true)

    expect(h.adoptPhantomRow).not.toHaveBeenCalled()
    expect(h.findOneAndUpdate).toHaveBeenCalledOnce()
    expect(h.calls[0]?.filter).toEqual({ deviceId: DEVICE_ID })
    expect(h.calls[0]?.update).toMatchObject({
      deviceId: DEVICE_ID,
      visitorId: monitorUnboundVisitorId(DEVICE_ID),
      focus: true,
    })
    // 心跳后续的手腿照常执行（last_active_at / 设备 active 不再因指纹停更）
    expect(h.updateUserDeviceLastActiveAt).toHaveBeenCalledWith(DEVICE_ID, undefined, EM)
    expect(h.updateDeviceActive).toHaveBeenCalledWith(DEVICE_ID, true, EM)
  })

  it('并发收养失败但本设备已被并发请求落地 ⇒ 交给普通 upsert 更新，不重复 insert', async () => {
    const h = createService({
      visitorRow: { id: 'phantom-row', visitorId: VISITOR_ID, deviceId: '' },
      adoptResult: null,
    })
    h.findFirstByDeviceId
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ visitorId: VISITOR_ID })

    await expect(
      h.service.updateState(DEVICE_ID, { visitorId: VISITOR_ID, focus: true }, EM),
    ).resolves.toBe(true)

    expect(h.adoptPhantomRow).toHaveBeenCalledOnce()
    expect(h.findOneAndUpdate).toHaveBeenCalledOnce()
    expect(h.calls[0]?.filter).toEqual({ deviceId: DEVICE_ID })
    // 并发落地的那一行保留它自己的 visitorId；本次请求不回写
    expect(h.calls[0]?.update).not.toHaveProperty('visitorId')
  })

  it('并发收养失败且幽灵行被别的设备抢先收养 ⇒ 用占位值建行，不 40099、不撞唯一键', async () => {
    const h = createService({
      visitorRow: { id: 'phantom-row', visitorId: VISITOR_ID, deviceId: '' },
      adoptResult: null,
    })
    h.findFirstByVisitorId
      .mockResolvedValueOnce({ id: 'phantom-row', visitorId: VISITOR_ID, deviceId: '' })
      .mockResolvedValueOnce({
        id: 'phantom-row',
        visitorId: VISITOR_ID,
        deviceId: OTHER_DEVICE_ID,
      })

    await expect(
      h.service.updateState(DEVICE_ID, { visitorId: VISITOR_ID, focus: true }, EM),
    ).resolves.toBe(true)

    expect(h.adoptPhantomRow).toHaveBeenCalledOnce()
    expect(h.findOneAndUpdate).toHaveBeenCalledOnce()
    expect(h.calls[0]?.update).toMatchObject({
      deviceId: DEVICE_ID,
      visitorId: monitorUnboundVisitorId(DEVICE_ID),
    })
  })

  it('并发首写撞 uq_monitor_visitor（23505）⇒ 占位值重试一次，心跳不失败', async () => {
    const h = createService()
    h.findOneAndUpdate
      .mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: '23505' }))
      .mockResolvedValueOnce({ id: 'spec-row', userId: null, left: false })

    await expect(
      h.service.updateState(DEVICE_ID, { visitorId: VISITOR_ID, focus: true }, EM),
    ).resolves.toBe(true)

    expect(h.findOneAndUpdate).toHaveBeenCalledTimes(2)
    // 第一次带真实指纹（撞唯一键被拒）；重试改用本设备占位值。
    expect(h.findOneAndUpdate.mock.calls[0]?.[1]).toMatchObject({ visitorId: VISITOR_ID })
    expect(h.findOneAndUpdate.mock.calls[1]?.[1]).toMatchObject({
      visitorId: monitorUnboundVisitorId(DEVICE_ID),
      focus: true,
    })
    expect(h.updateUserDeviceLastActiveAt).toHaveBeenCalledWith(DEVICE_ID, undefined, EM)
  })

  it('非唯一键错误（23505 之外）原样抛出，不吞异常', async () => {
    const h = createService()
    h.findOneAndUpdate.mockRejectedValueOnce(Object.assign(new Error('db down'), { code: '57P01' }))

    await expect(
      h.service.updateState(DEVICE_ID, { visitorId: VISITOR_ID, focus: true }, EM),
    ).rejects.toThrow('db down')
    expect(h.findOneAndUpdate).toHaveBeenCalledOnce()
  })

  it('visitorId 缺失 ⇒ 写设备占位值，不因 NOT NULL 失败', async () => {
    const h = createService()

    await expect(h.service.updateState(DEVICE_ID, { focus: true }, EM)).resolves.toBe(true)

    expect(h.calls[0]?.update).toMatchObject({
      deviceId: DEVICE_ID,
      visitorId: monitorUnboundVisitorId(DEVICE_ID),
      focus: true,
    })
  })
})

/**
 * force-quit（admin kick）的**数据权限 + actorId**：
 * 1. 目标行有 userId 时先按目标 userId 走 `assertUserInScope` —— 受限管理员踢部门外 /
 *    高角色目标必须 40105，且不触达 doSignout；
 * 2. 匿名设备行（userId=null）没有「按用户操作用户」的语义，不套数据权限，但操作者
 *    仍必须由调用方显式传入（fail-closed，不能出现「忘传 actorId = 全局放行」）；
 * 3. actorId 继续随 admin-kick 载荷进入认证审计。
 */
describe('appMonitorUserService.forceQuitByMonitorId：数据权限 + 操作者透传', () => {
  function createForceQuitService(options: {
    userId?: string | null
    assertUserInScope?: ReturnType<typeof vi.fn>
  }) {
    const doSignout = vi.fn(async () => undefined)
    const assertUserInScope = options.assertUserInScope ?? vi.fn(async () => undefined)
    const service = new AppMonitorUserService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        findByMonitorId: vi.fn(async () => ({
          userId: options.userId === undefined ? 'target-user' : options.userId,
          deviceId: DEVICE_ID,
          visitorId: VISITOR_ID,
          left: false,
        })),
      } as never,
      { doSignout } as never,
      { assertUserInScope } as never,
    )

    return { service, doSignout, assertUserInScope }
  }

  it('把操作者 userId 写进 admin-kick 载荷', async () => {
    const { service, doSignout } = createForceQuitService({})

    await expect(service.forceQuitByMonitorId('monitor-1', EM, 'actor-user')).resolves.toBe(true)

    expect(doSignout).toHaveBeenCalledWith(
      'target-user',
      expect.objectContaining({
        trigger: 'admin-kick',
        actorId: 'actor-user',
        deviceId: DEVICE_ID,
      }),
      EM,
    )
  })

  it('按目标 userId 校验数据权限（actor / target / em 原样传给 assertUserInScope）', async () => {
    const { service, assertUserInScope } = createForceQuitService({})

    await service.forceQuitByMonitorId('monitor-1', EM, 'actor-user')

    expect(assertUserInScope).toHaveBeenCalledWith('actor-user', 'target-user', EM)
  })

  it('受限管理员踢部门外 / root 目标 → 40105，且不触达 doSignout', async () => {
    const assertUserInScope = vi.fn(async () => {
      throw new WalnutAdminExceptionNoAccessPermission()
    })
    const { service, doSignout } = createForceQuitService({ assertUserInScope })

    await expect(
      service.forceQuitByMonitorId('monitor-1', EM, 'actor-user'),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessPermission)

    expect(doSignout).not.toHaveBeenCalled()
  })

  it('匿名设备行（userId=null）没有用户会话可撤：不校验、不 doSignout、返回 false', async () => {
    const { service, assertUserInScope, doSignout } = createForceQuitService({ userId: null })

    await expect(service.forceQuitByMonitorId('monitor-1', EM, 'actor-user')).resolves.toBe(false)

    expect(assertUserInScope).not.toHaveBeenCalled()
    expect(doSignout).not.toHaveBeenCalled()
  })
})
