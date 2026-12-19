import { In } from 'typeorm'
import { describe, expect, it, vi } from 'vitest'
import { AppMonitorUserRepositoryService } from '../user.repo.service'

/**
 * `findFirstByDeviceIds` 的语句装配（用户设备列表的批量读腿）。
 * 判据：1) 空集不发查询、返回空 Map（`IN ()` 在 PG 是语法错误）；
 * 2) 4 个 id 固定 1 条 `IN` 查询，只取列表出参要用的窄列，按 deviceId 建 Map；
 * 3) 同一 deviceId 多行先到先得（对齐 `findOne` 不带 order 的任取语义）；
 * 4) deviceId 为 null 的行跳过（松引用列，IN 过滤后本不该出现，防御）。
 * 不连库：`withWalnutSystemManager` 在 `em !== undefined` 时直接执行回调，假 EntityManager 即可断言真实的 `find({ where, select })` 装配。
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

/**
 * 行键不变量（空 deviceId 不落库）与历史幽灵行收养的条件更新。
 * 不连库：`em` 传入时 `withWalnutSystemManager` 直接执行回调，假 repository 即可断言语句装配。
 */
describe('findOneAndUpdate / adoptPhantomRow：空 deviceId 不落库 + 幽灵行条件收养', () => {
  it('findOneAndUpdate：空 / 纯空白 deviceId ⇒ 返回 null，不触碰 repository', async () => {
    for (const blankDeviceId of ['', '   ']) {
      const getRepository = vi.fn()
      const em = { getRepository }
      const service = new AppMonitorUserRepositoryService({} as never)

      await expect(
        service.findOneAndUpdate(
          { deviceId: blankDeviceId },
          { visitorId: 'v1', deviceId: blankDeviceId },
          { upsert: true },
          em as never,
        ),
      ).resolves.toBeNull()
      expect(getRepository, JSON.stringify(blankDeviceId)).not.toHaveBeenCalled()
    }
  })

  it('adoptPhantomRow：按 id + visitorId + 空 device_id 条件更新，成功回读该行', async () => {
    const execute = vi.fn(async () => ({ affected: 1 }))
    const qb = {
      update: vi.fn(() => qb),
      set: vi.fn((_value: unknown) => qb),
      where: vi.fn((_sql: string, _params?: unknown) => qb),
      andWhere: vi.fn((_sql: string, _params?: unknown) => qb),
      execute,
    }
    const findOne = vi.fn(async () => ({ id: 'phantom-row' }))
    const createQueryBuilder = vi.fn(() => qb)
    const em = { getRepository: () => ({ createQueryBuilder, findOne }) }
    const service = new AppMonitorUserRepositoryService({} as never)

    const res = await service.adoptPhantomRow(
      'phantom-row',
      'v1',
      ' d-real ',
      { focus: true, auth: true },
      em as never,
    )

    expect(res).toEqual({ id: 'phantom-row' })
    expect(createQueryBuilder).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenCalledOnce()
    const setPayload = (qb.set.mock.calls[0] as unknown[] | undefined)?.[0]
    expect(setPayload).toMatchObject({
      deviceId: 'd-real',
      visitorId: 'v1',
      focus: true,
      auth: true,
    })
    expect(qb.where.mock.calls[0]?.[0]).toBe('id = :id')
    expect(qb.where.mock.calls[0]?.[1]).toEqual({ id: 'phantom-row' })
    expect(qb.andWhere.mock.calls[0]?.[0]).toBe('visitor_id = :visitorId')
    expect(qb.andWhere.mock.calls[0]?.[1]).toEqual({ visitorId: 'v1' })
    expect(qb.andWhere.mock.calls[1]?.[0]).toBe("(device_id IS NULL OR btrim(device_id) = '')")
    expect(findOne).toHaveBeenCalledWith({ where: { id: 'phantom-row' } })
  })

  it('adoptPhantomRow：条件更新未命中（并发已改写）⇒ 返回 null', async () => {
    const qb = {
      update: vi.fn(() => qb),
      set: vi.fn(() => qb),
      where: vi.fn(() => qb),
      andWhere: vi.fn(() => qb),
      execute: vi.fn(async () => ({ affected: 0 })),
    }
    const findOne = vi.fn(async () => ({ id: 'phantom-row' }))
    const em = { getRepository: () => ({ createQueryBuilder: () => qb, findOne }) }
    const service = new AppMonitorUserRepositoryService({} as never)

    await expect(
      service.adoptPhantomRow('phantom-row', 'v1', 'd-real', { focus: true }, em as never),
    ).resolves.toBeNull()
    expect(findOne).not.toHaveBeenCalled()
  })

  it('adoptPhantomRow：空 / 纯空白目标 deviceId ⇒ 返回 null，不写库', async () => {
    for (const blankDeviceId of ['', '   ']) {
      const getRepository = vi.fn()
      const em = { getRepository }
      const service = new AppMonitorUserRepositoryService({} as never)

      await expect(
        service.adoptPhantomRow('phantom-row', 'v1', blankDeviceId, { focus: true }, em as never),
      ).resolves.toBeNull()
      expect(getRepository, JSON.stringify(blankDeviceId)).not.toHaveBeenCalled()
    }
  })
})

/**
 * visitor 去唯一后的两处 repo 不变量：
 * 1) 幽灵行查询只认 device_id 空白行（同指纹的真实设备行不能当「待收养」）；
 * 2) 同一 deviceId 的并发首写用事务级 advisory 锁串行（仅在活跃事务内拿锁）。
 */
describe('findFirstPhantomByVisitorId / lockDeviceStateScope：去唯一后的幽灵行与并发保护', () => {
  it('findFirstPhantomByVisitorId：只按 visitorId + 空 device_id 找幽灵行，按最早访问排序', async () => {
    const qb = {
      where: vi.fn(() => qb),
      andWhere: vi.fn(() => qb),
      orderBy: vi.fn(() => qb),
      addOrderBy: vi.fn(() => qb),
      getOne: vi.fn(async () => ({ id: 'phantom-row' })),
    }
    const createQueryBuilder = vi.fn(() => qb)
    const em = { getRepository: () => ({ createQueryBuilder }) }
    const service = new AppMonitorUserRepositoryService({} as never)

    const res = await service.findFirstPhantomByVisitorId('v1', em as never)

    expect(res).toEqual({ id: 'phantom-row' })
    expect(createQueryBuilder).toHaveBeenCalledWith('monitor')
    expect(qb.where).toHaveBeenCalledWith('monitor.visitor_id = :visitorId', { visitorId: 'v1' })
    expect(qb.andWhere).toHaveBeenCalledWith(
      "(monitor.device_id IS NULL OR btrim(monitor.device_id) = '')",
    )
    expect(qb.orderBy).toHaveBeenCalledWith('monitor.first_visit_at', 'ASC')
    expect(qb.addOrderBy).toHaveBeenCalledWith('monitor.id', 'ASC')
    expect(qb.getOne).toHaveBeenCalledOnce()
  })

  it('lockDeviceStateScope：活跃事务内按 deviceId 拿 pg_advisory_xact_lock', async () => {
    const queries: Array<{ sql: string; params?: unknown[] }> = []
    const em = {
      queryRunner: { isTransactionActive: true },
      query: async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params })
        return []
      },
    }
    const service = new AppMonitorUserRepositoryService({} as never)

    await service.lockDeviceStateScope('d1', em as never)

    expect(queries).toEqual([
      {
        sql: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        params: ['app.monitor.device:d1'],
      },
    ])
  })

  it('lockDeviceStateScope：无 em / 非活跃事务不拿锁（事务级锁无意义）', async () => {
    let queried = false
    const inactiveEm = {
      queryRunner: { isTransactionActive: false },
      query: async () => {
        queried = true
        return []
      },
    }
    const service = new AppMonitorUserRepositoryService({} as never)

    await service.lockDeviceStateScope('d1')
    await service.lockDeviceStateScope('d1', inactiveEm as never)

    expect(queried).toBe(false)
  })
})
