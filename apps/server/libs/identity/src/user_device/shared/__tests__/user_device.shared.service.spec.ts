import { describe, expect, it, vi } from 'vitest'
import { SysUserDeviceSharedService } from '../user_device.shared.service'

/**
 * 设备活性 cron（`updateDeviceActiveStatusForCronJob`）的批量读写装配。
 *
 * 判据（2026-11-29 cron N+1 批）：
 * 1) 查询次数与设备数无关 —— 旧实现逐设备 `findActiveByDeviceId`（每条自带一层
 *    system 事务）+ 逐设备写，N 台设备 = 3N 条左右；现在固定为「1 批量读 + 至多
 *    1 批量停用 + 1 批量 stale + 1 批量删 monitor 行」；
 * 2) 分组判定不变：有活跃 monitor 行且 lastActiveAt 早于阈值 ⇒ 停用；无行或
 *    lastActiveAt 为空 ⇒ 标 stale + 清 monitor 行；其余不动；
 * 3) 空集/单元素/重复 deviceId 的边界与原实现一致。
 */
function minutesAgo(minutes: number) {
  return new Date(Date.now() - minutes * 60 * 1000)
}

interface IMonitorRow {
  deviceId: string
  lastActiveAt: Date | null
}

function createHarness(options: {
  devices: Array<{ deviceId: string }>
  monitorRows?: IMonitorRow[]
  /** 模拟「批量更新时行已被并发删掉」：让 stale 实际落库行数小于组内数量 */
  markedStaleRows?: number
}) {
  const getAllActiveDevices = vi.fn(async () => options.devices)
  const updateDeviceActiveByIds = vi.fn(async (_ids: string[], _active: boolean) => 0)
  const markDeviceStaleByIds = vi.fn(async (ids: string[]) => options.markedStaleRows ?? ids.length)
  const findActiveByDeviceIds = vi.fn(async (_ids: string[]) => options.monitorRows ?? [])
  const deleteByDeviceIds = vi.fn(async (_ids: string[]) => 0)
  const findAllUserInCurrentDevice = vi.fn(async () => [])

  const service = new SysUserDeviceSharedService(
    { findAllUserInCurrentDevice } as never,
    { findActiveByDeviceIds, deleteByDeviceIds } as never,
    { getAllActiveDevices, updateDeviceActiveByIds, markDeviceStaleByIds } as never,
  )

  return {
    service,
    getAllActiveDevices,
    findActiveByDeviceIds,
    updateDeviceActiveByIds,
    markDeviceStaleByIds,
    deleteByDeviceIds,
    findAllUserInCurrentDevice,
  }
}

describe('updateDeviceActiveStatusForCronJob：批量分组装配', () => {
  it('4 台设备：固定 1 次批量读 + 2 次批量写 + 1 次批量删（不是 3N 次点查）', async () => {
    const h = createHarness({
      devices: [{ deviceId: 'd1' }, { deviceId: 'd2' }, { deviceId: 'd3' }, { deviceId: 'd4' }],
      monitorRows: [
        { deviceId: 'd1', lastActiveAt: minutesAgo(10) }, // 超 5 分钟 ⇒ 停用
        { deviceId: 'd2', lastActiveAt: minutesAgo(1) }, // 仍活跃 ⇒ 不动
        { deviceId: 'd3', lastActiveAt: null }, // 没有活跃时间 ⇒ stale
        // d4 没有 monitor 行 ⇒ stale
      ],
    })

    const res = await h.service.updateDeviceActiveStatusForCronJob()

    // 设备活性只读一条语句：全部 deviceId 一次传进去
    expect(h.findActiveByDeviceIds).toHaveBeenCalledExactlyOnceWith(['d1', 'd2', 'd3', 'd4'])

    expect(h.updateDeviceActiveByIds).toHaveBeenCalledExactlyOnceWith(['d1'], false)
    expect(h.markDeviceStaleByIds).toHaveBeenCalledExactlyOnceWith(['d3', 'd4'])
    expect(h.deleteByDeviceIds).toHaveBeenCalledExactlyOnceWith(['d3', 'd4'])

    expect(res).toEqual({ matchedCount: 4, modifiedCount: 1, staleCount: 2 })
  })

  it('全部仍活跃 ⇒ 两个批量写与批删都不发', async () => {
    const h = createHarness({
      devices: [{ deviceId: 'd1' }, { deviceId: 'd2' }],
      monitorRows: [
        { deviceId: 'd1', lastActiveAt: minutesAgo(1) },
        { deviceId: 'd2', lastActiveAt: minutesAgo(4) },
      ],
    })

    const res = await h.service.updateDeviceActiveStatusForCronJob()

    expect(h.findActiveByDeviceIds).toHaveBeenCalledTimes(1)
    expect(h.updateDeviceActiveByIds).not.toHaveBeenCalled()
    expect(h.markDeviceStaleByIds).not.toHaveBeenCalled()
    expect(h.deleteByDeviceIds).not.toHaveBeenCalled()
    expect(res).toEqual({ matchedCount: 2, modifiedCount: 0, staleCount: 0 })
  })

  it('空集边界：没有活跃设备 ⇒ 不发明细查询（IN () 在 PG 是语法错误）', async () => {
    const h = createHarness({ devices: [] })

    const res = await h.service.updateDeviceActiveStatusForCronJob()

    expect(h.getAllActiveDevices).toHaveBeenCalledTimes(1)
    expect(h.findActiveByDeviceIds).not.toHaveBeenCalled()
    expect(h.updateDeviceActiveByIds).not.toHaveBeenCalled()
    expect(h.markDeviceStaleByIds).not.toHaveBeenCalled()
    expect(h.deleteByDeviceIds).not.toHaveBeenCalled()
    expect(res).toEqual({ matchedCount: 0, modifiedCount: 0, staleCount: 0 })
  })

  it('阈值边界：6 分钟前停用、4 分钟前不动（严格早于 now-5min）', async () => {
    const h = createHarness({
      devices: [{ deviceId: 'old' }, { deviceId: 'fresh' }],
      monitorRows: [
        { deviceId: 'old', lastActiveAt: minutesAgo(6) },
        { deviceId: 'fresh', lastActiveAt: minutesAgo(4) },
      ],
    })

    const res = await h.service.updateDeviceActiveStatusForCronJob()

    expect(h.updateDeviceActiveByIds).toHaveBeenCalledExactlyOnceWith(['old'], false)
    expect(res).toEqual({ matchedCount: 2, modifiedCount: 1, staleCount: 0 })
  })

  it('重复 deviceId（脏数据）：同一设备多行 monitor 时按首行收敛', async () => {
    const h = createHarness({
      devices: [{ deviceId: 'd1' }],
      monitorRows: [
        { deviceId: 'd1', lastActiveAt: minutesAgo(10) }, // 首行：超时
        { deviceId: 'd1', lastActiveAt: minutesAgo(1) }, // 后行被忽略（对齐 findOne 任取）
      ],
    })

    const res = await h.service.updateDeviceActiveStatusForCronJob()

    expect(h.updateDeviceActiveByIds).toHaveBeenCalledExactlyOnceWith(['d1'], false)
    expect(h.markDeviceStaleByIds).not.toHaveBeenCalled()
    expect(res).toEqual({ matchedCount: 1, modifiedCount: 1, staleCount: 0 })
  })

  it('单元素 + 标记行被并发删：staleCount 按实际落库行，monitor 行仍清', async () => {
    const h = createHarness({
      devices: [{ deviceId: 'ghost' }],
      monitorRows: [],
      markedStaleRows: 0,
    })

    const res = await h.service.updateDeviceActiveStatusForCronJob()

    expect(h.markDeviceStaleByIds).toHaveBeenCalledExactlyOnceWith(['ghost'])
    // 旧实现：delMonitor 在「有没有标到行」判断之前无条件执行
    expect(h.deleteByDeviceIds).toHaveBeenCalledExactlyOnceWith(['ghost'])
    expect(res).toEqual({ matchedCount: 1, modifiedCount: 0, staleCount: 0 })
  })

  it('modifiedCount 口径与旧实现一致：按进入停用分支的设备数计数', async () => {
    const h = createHarness({
      devices: [{ deviceId: 'd1' }, { deviceId: 'd2' }],
      monitorRows: [
        { deviceId: 'd1', lastActiveAt: minutesAgo(30) },
        { deviceId: 'd2', lastActiveAt: minutesAgo(30) },
      ],
    })
    // 批量 UPDATE 返回 0（行被并发删）也不影响计数口径
    h.updateDeviceActiveByIds.mockResolvedValue(0)

    const res = await h.service.updateDeviceActiveStatusForCronJob()

    expect(res.modifiedCount).toBe(2)
  })
})

describe('getAllUsersByDeviceId：出参形状', () => {
  it('过滤 user 缺失的行，并把设备行的 lastActiveAt 覆盖到用户对象上', async () => {
    const lastActiveAt = minutesAgo(3)
    const h = createHarness({ devices: [] })
    h.findAllUserInCurrentDevice.mockResolvedValue([
      {
        userId: 'u1',
        lastActiveAt,
        user: { id: 'u1', userName: 'alice', nickName: 'A' },
      },
      { userId: 'u2', lastActiveAt: minutesAgo(1), user: null },
    ] as never)

    await expect(h.service.getAllUsersByDeviceId('d1')).resolves.toEqual([
      { id: 'u1', userName: 'alice', nickName: 'A', lastActiveAt },
    ])
  })
})
