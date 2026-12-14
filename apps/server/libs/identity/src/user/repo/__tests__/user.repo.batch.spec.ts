import type { EntityManager } from 'typeorm'
import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { In } from 'typeorm'
import { describe, expect, it, vi } from 'vitest'
import { SysUserRepositoryService } from '../user.repo.service'

/**
 * `updateMfaSetupByIds` 的语句装配（MFA 收敛 cron 的批量写腿）。
 * 判据：
 * 1) 空集不发 SQL（`IN ` 在 PG 是语法错误，提前返回 0）；
 * 2) id 列表按 500 分块 —— 每块一条 UPDATE，`In(...)` 的参数就是该块；
 * 3) 用调用方给的 `em`（system 事务由 withSystemManager 封装，这里传 em 走直通分支）。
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

/**
 * `createUser` 是 user + junction 的最终赋值点。无论调用方是管理端 create、
 * OTP 还是 OAuth 自动注册，safe role 都不能落进 junction（含大小写变体）。
 */
describe('createUser：safe role 赋值闸', () => {
  it('roles 含 safe role → 40000，且不触发任何 DB 写入', async () => {
    const safeRoleId = WalnutAdminConstSafeRoleId[0]
    if (safeRoleId === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')
    const save = vi.fn()
    const em = { getRepository: () => ({ save }) } as unknown as EntityManager
    const service = new SysUserRepositoryService({} as never)

    await expect(
      service.createUser({ userName: 'probe', roles: [safeRoleId] }, em),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)

    expect(save).not.toHaveBeenCalled()
  })

  it('大写 safe role id 同样拒绝', async () => {
    const safeRoleId = WalnutAdminConstSafeRoleId[0]
    if (safeRoleId === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')
    const service = new SysUserRepositoryService({} as never)
    const em = { getRepository: () => ({ save: vi.fn() }) } as unknown as EntityManager

    await expect(
      service.createUser({ userName: 'probe', roles: [safeRoleId.toUpperCase()] }, em),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
  })
})
