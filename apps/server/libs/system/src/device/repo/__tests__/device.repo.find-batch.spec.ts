import { In } from 'typeorm'
import { describe, expect, it, vi } from 'vitest'
import { SysDeviceRepositoryService } from '../device.repo.service'

/**
 * `findDeviceByDeviceIds` 的语句装配（用户设备列表的批量读腿）。
 *
 * 判据：
 * 1) 空集不发查询、返回空 Map（`IN ()` 在 PG 是语法错误）；
 * 2) 4 个 id 固定 1 条 `IN` 查询，按 deviceId 建 Map，缺行不进 Map；
 * 3) 重复 id 收敛为一条（与逐条版「每项都拿到同一行」等价）；
 * 4) 传 `em` 时走事务句柄的 repository（不碰连接级 manager）。
 *
 * 不连库：DataSource 只被当作 `manager.getRepository` 的入口，假 repository 记录装配。
 */
describe('findDeviceByDeviceIds：一条 IN 读 + Map 索引', () => {
  function createHarness(rows: Array<{ deviceId: string }> = []) {
    const find = vi.fn(async (_options: unknown) => rows)
    const repository = { find }
    const dataSource = { manager: { getRepository: () => repository } }
    const service = new SysDeviceRepositoryService(dataSource as never, {} as never, {} as never)

    return { service, find }
  }

  it('空集：不发查询，返回空 Map', async () => {
    const h = createHarness()

    const res = await h.service.findDeviceByDeviceIds([])

    expect(res.size).toBe(0)
    expect(h.find).not.toHaveBeenCalled()
  })

  it('4 个 id（含 1 个缺行）：一条 IN 查询，按 deviceId 建 Map', async () => {
    const rows = [
      { deviceId: 'd1', deviceName: 'DEVICE_1' },
      { deviceId: 'd2', deviceName: 'DEVICE_2' },
      { deviceId: 'd3', deviceName: 'DEVICE_3' },
      { deviceId: 'd4', deviceName: 'DEVICE_4' },
    ]
    const h = createHarness(rows)

    const res = await h.service.findDeviceByDeviceIds(['d1', 'd2', 'd3', 'd4', 'missing'])

    expect(h.find).toHaveBeenCalledExactlyOnceWith({
      where: { deviceId: In(['d1', 'd2', 'd3', 'd4', 'missing']) },
    })
    expect([...res.keys()]).toEqual(['d1', 'd2', 'd3', 'd4'])
    expect(res.get('d3')).toBe(rows[2])
    // 缺行不进 Map —— 调用方按 null 收敛，与逐条版 findOne 返回 null 等价
    expect(res.has('missing')).toBe(false)
  })

  it('重复 id：IN 原样透传，Map 收敛成一条（与逐条版等价）', async () => {
    const row = { deviceId: 'd1', deviceName: 'DEVICE_1' }
    const h = createHarness([row])

    const res = await h.service.findDeviceByDeviceIds(['d1', 'd1', 'd1'])

    expect(h.find).toHaveBeenCalledExactlyOnceWith({ where: { deviceId: In(['d1', 'd1', 'd1']) } })
    expect(res.size).toBe(1)
    expect(res.get('d1')).toBe(row)
  })

  it('带 em：用事务句柄的 manager，不碰连接级 manager', async () => {
    const row = { deviceId: 'd1' }
    const find = vi.fn(async (_options: unknown) => [row])
    const em = { getRepository: () => ({ find }) }
    const dataSource = {
      manager: {
        getRepository: () => {
          throw new Error('连接级 manager 不应被使用')
        },
      },
    }
    const service = new SysDeviceRepositoryService(dataSource as never, {} as never, {} as never)

    const res = await service.findDeviceByDeviceIds(['d1'], em as never)

    expect(find).toHaveBeenCalledOnce()
    expect(res.get('d1')).toBe(row)
  })
})
