import { In } from 'typeorm'
import { describe, expect, it, vi } from 'vitest'
import { AppMonitorUserRepositoryService } from '../user.repo.service'

/**
 * `findFirstByDeviceIds` 的语句装配（用户设备列表的批量读腿）。
 *
 * 判据：
 * 1) 空集不发查询、返回空 Map（`IN ()` 在 PG 是语法错误）；
 * 2) 4 个 id 固定 1 条 `IN` 查询，只取列表出参要用的窄列，按 deviceId 建 Map；
 * 3) 同一 deviceId 多行先到先得（对齐 `findOne` 不带 order 的任取语义）；
 * 4) deviceId 为 null 的行跳过（松引用列，IN 过滤后本不该出现，防御）。
 *
 * 不连库：`withWalnutSystemManager` 在 `em !== undefined` 时直接执行回调，
 * 假 EntityManager 即可断言真实的 `find({ where, select })` 装配。
 */
describe('findFirstByDeviceIds：一条 IN 读 + Map 索引', () => {
  function createHarness(rows: Array<Record<string, unknown>> = []) {
    const find = vi.fn(async (_options: unknown) => rows)
    const em = { getRepository: () => ({ find }) }
    const service = new AppMonitorUserRepositoryService({} as never)

    return { service, find, em }
  }

  it('空集：不发查询，返回空 Map', async () => {
    const h = createHarness()

    const res = await h.service.findFirstByDeviceIds([])

    expect(res.size).toBe(0)
    expect(h.find).not.toHaveBeenCalled()
  })

  it('4 个 id（含 1 个缺行）：一条 IN 查询 + 窄列 select', async () => {
    const rows = [
      { deviceId: 'd1', visitorId: 'v1', auth: true, left: false, lastActiveAt: new Date(1) },
      { deviceId: 'd2', visitorId: 'v2', auth: false, left: true, lastActiveAt: new Date(2) },
      { deviceId: 'd3', visitorId: 'v3', auth: true, left: false, lastActiveAt: new Date(3) },
      { deviceId: 'd4', visitorId: 'v4', auth: false, left: false, lastActiveAt: new Date(4) },
    ]
    const h = createHarness(rows)

    const res = await h.service.findFirstByDeviceIds(
      ['d1', 'd2', 'd3', 'd4', 'missing'],
      h.em as never,
    )

    expect(h.find).toHaveBeenCalledExactlyOnceWith({
      where: { deviceId: In(['d1', 'd2', 'd3', 'd4', 'missing']) },
      select: { deviceId: true, visitorId: true, auth: true, left: true, lastActiveAt: true },
    })
    expect([...res.keys()]).toEqual(['d1', 'd2', 'd3', 'd4'])
    expect(res.get('d2')).toBe(rows[1])
    expect(res.has('missing')).toBe(false)
  })

  it('同一 deviceId 多行：先到先得（与 findOne 任取一行等价）', async () => {
    const rows = [
      { deviceId: 'd1', visitorId: 'first', auth: true, left: false, lastActiveAt: new Date(1) },
      { deviceId: 'd1', visitorId: 'second', auth: false, left: true, lastActiveAt: new Date(2) },
    ]
    const h = createHarness(rows)

    const res = await h.service.findFirstByDeviceIds(['d1'], h.em as never)

    expect(res.size).toBe(1)
    expect(res.get('d1')).toBe(rows[0])
  })

  it('deviceId 为 null 的行跳过（IN 过滤后本不该出现，防御）', async () => {
    const rows = [
      { deviceId: null, visitorId: 'v0', auth: true, left: false, lastActiveAt: new Date(0) },
      { deviceId: 'd1', visitorId: 'v1', auth: true, left: false, lastActiveAt: new Date(1) },
    ]
    const h = createHarness(rows)

    const res = await h.service.findFirstByDeviceIds(['d1'], h.em as never)

    expect([...res.keys()]).toEqual(['d1'])
  })
})
