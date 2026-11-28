import type { EntityManager } from 'typeorm'
import { In } from 'typeorm'
import { describe, expect, it, vi } from 'vitest'
import { SysUserRepositoryService } from '../user.repo.service'

/**
 * `updateMfaSetupByIds` 的语句装配（MFA 收敛 cron 的批量写腿）。
 *
 * 判据：
 * 1) 空集不发 SQL（`IN ()` 在 PG 是语法错误，提前返回 0）；
 * 2) id 列表按 500 分块 —— 每块一条 UPDATE，`In(...)` 的参数就是该块；
 * 3) 用调用方给的 `em`（system 事务由 withSystemManager 封装，这里传 em 走直通分支）。
 *
 * 这里不连库：`withWalnutSystemManager` 在 `em !== undefined` 时直接执行回调，
 * 所以用假 EntityManager 就能断言真实的 `update(criteria, patch)` 装配结果。
 */
describe('updateMfaSetupByIds：语句装配（分块与 In() 参数）', () => {
  function createHarness(affectedPerChunk = 1) {
    const update = vi.fn(async (_criteria: unknown, _patch: unknown) => ({
      affected: affectedPerChunk,
    }))
    const em = { getRepository: () => ({ update }) } as unknown as EntityManager
    const service = new SysUserRepositoryService({} as never)

    return { service, em, update }
  }

  it('空集：不发语句、返回 0', async () => {
    const h = createHarness()

    await expect(h.service.updateMfaSetupByIds([], true, h.em)).resolves.toBe(0)
    expect(h.update).not.toHaveBeenCalled()
  })

  it('1200 个 id：拆成 500 / 500 / 200 三块，每块一条 UPDATE', async () => {
    const h = createHarness()
    const ids = Array.from({ length: 1200 }, (_, i) => `user-${i}`)

    await expect(h.service.updateMfaSetupByIds(ids, true, h.em)).resolves.toBe(3)

    expect(h.update).toHaveBeenCalledTimes(3)
    expect(h.update.mock.calls[0]?.[0]).toEqual({ id: In(ids.slice(0, 500)) })
    expect(h.update.mock.calls[1]?.[0]).toEqual({ id: In(ids.slice(500, 1000)) })
    expect(h.update.mock.calls[2]?.[0]).toEqual({ id: In(ids.slice(1000)) })
  })

  it('写集只含 mfaSetup 一列，值原样透传（false 不被吞掉）', async () => {
    const h = createHarness()

    await h.service.updateMfaSetupByIds(['u1'], false, h.em)

    expect(h.update).toHaveBeenCalledExactlyOnceWith({ id: In(['u1']) }, { mfaSetup: false })
  })
})
