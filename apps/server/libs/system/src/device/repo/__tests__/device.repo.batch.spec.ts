import { In } from 'typeorm'
import { describe, expect, it, vi } from 'vitest'
import { SysDeviceRepositoryService } from '../device.repo.service'

/**
 * `updateActiveByIds` / `markDeviceStaleByIds` 的语句装配（设备活性 cron 的批量写腿）。
 *
 * 判据：
 * 1) 空集不发语句；
 * 2) id 列表按 500 分块 —— 每块 `UPDATE ... WHERE device_id IN (...)` 一条 + 回读一条，
 *    语句数与设备数无关（旧实现是每台设备 2 条）；
 * 3) 写集只动目标列（停用只写 active；stale 写 stale + active）。
 *
 * 不连库：DataSource 只被当作 `manager.getRepository` 的入口，假 repository 记录装配。
 */
describe('设备批量状态写：语句装配（分块与写集）', () => {
  function createHarness(rowsPerChunk: Array<Record<string, unknown>> = []) {
    const whereCalls: Array<[string, unknown]> = []
    const setCalls: Array<Record<string, unknown>> = []

    const queryBuilder = {
      update: () => queryBuilder,
      set: (patch: Record<string, unknown>) => {
        setCalls.push(patch)
        return queryBuilder
      },
      where: (sql: string, params: unknown) => {
        whereCalls.push([sql, params])
        return queryBuilder
      },
      execute: async () => ({}),
    }

    const find = vi.fn(async (_options: unknown) => rowsPerChunk)
    const repository = { createQueryBuilder: () => queryBuilder, find }
    const dataSource = { manager: { getRepository: () => repository } }
    const service = new SysDeviceRepositoryService(dataSource as never, {} as never, {} as never)

    return { service, whereCalls, setCalls, find }
  }

  it('空集：不发 UPDATE / 回读，直接返回空数组', async () => {
    const h = createHarness()

    await expect(h.service.updateActiveByIds([], false)).resolves.toEqual([])
    await expect(h.service.markDeviceStaleByIds([])).resolves.toEqual([])

    expect(h.whereCalls).toHaveLength(0)
    expect(h.setCalls).toHaveLength(0)
    expect(h.find).not.toHaveBeenCalled()
  })

  it('1200 个 deviceId：500 / 500 / 200 三块，每块一条 UPDATE + 一条回读', async () => {
    const h = createHarness([{ deviceId: 'x' }])
    const deviceIds = Array.from({ length: 1200 }, (_, i) => `device-${i}`)

    const rows = await h.service.updateActiveByIds(deviceIds, false)

    expect(h.whereCalls).toEqual([
      ['device_id IN (:...deviceIds)', { deviceIds: deviceIds.slice(0, 500) }],
      ['device_id IN (:...deviceIds)', { deviceIds: deviceIds.slice(500, 1000) }],
      ['device_id IN (:...deviceIds)', { deviceIds: deviceIds.slice(1000) }],
    ])
    expect(h.find.mock.calls).toEqual([
      [
        {
          where: { deviceId: In(deviceIds.slice(0, 500)) },
          select: { deviceId: true, locked: true, banned: true, active: true, ip: true },
        },
      ],
      [
        {
          where: { deviceId: In(deviceIds.slice(500, 1000)) },
          select: { deviceId: true, locked: true, banned: true, active: true, ip: true },
        },
      ],
      [
        {
          where: { deviceId: In(deviceIds.slice(1000)) },
          select: { deviceId: true, locked: true, banned: true, active: true, ip: true },
        },
      ],
    ])
    // 每块回读一行 ⇒ 缓存源行按块聚合
    expect(rows).toHaveLength(3)
  })

  it('写集只含目标列：停用 = { active }；stale = { stale, active }', async () => {
    const h = createHarness()

    await h.service.updateActiveByIds(['d1'], false)
    await h.service.markDeviceStaleByIds(['d2'])

    expect(h.setCalls).toEqual([{ active: false }, { stale: true, active: false }])
  })
})
