import { describe, expect, it, vi } from 'vitest'
import { SysUserMfaSharedService } from '../user_mfa.shared.service'

/**
 * MFA 收敛 cron（`updateMfaSetupStatusForCronJob`）的批量写装配。
 *
 * 判据（2026-11-29 cron N+1 批）：
 * 1) 语句数与用户规模无关 —— 逐用户 `findUserByIdAndUpdate`（2N 条语句）必须消失，
 *    改成「应 true / 应 false / 待重置」至多三组各一次 `updateMfaSetupByIds`；
 * 2) 分组判定仍以「用户维度已启用类型数 >= methodsRequiredCount」为准，返回值/日志计数
 *    与原实现一致；
 * 3) 空集不发批量写；重复（同一 id 同时落在两组）时后写的一组生效，对齐旧循环的覆盖顺序。
 */

interface IStat {
  userId: string
  typeCount: number
}

function createHarness(options: {
  stats: IStat[]
  markedSetupIds?: string[]
  requiredCount?: number
}) {
  const getAuthMfaConfig = vi.fn(async () => ({
    methodsRequiredCount: options.requiredCount ?? 2,
  }))
  const aggregateMfaTypeStats = vi.fn(async () => options.stats)
  const findUserIdsWithMfaSetup = vi.fn(async () => options.markedSetupIds ?? [])
  const updateMfaSetupByIds = vi.fn(async (_ids: string[], _mfaSetup: boolean) => 0)

  const service = new SysUserMfaSharedService(
    { getAuthMfaConfig } as never,
    { findUserIdsWithMfaSetup, updateMfaSetupByIds } as never,
    { aggregateMfaTypeStats } as never,
  )

  return {
    service,
    getAuthMfaConfig,
    aggregateMfaTypeStats,
    findUserIdsWithMfaSetup,
    updateMfaSetupByIds,
  }
}

describe('updateMfaSetupStatusForCronJob：批量写装配', () => {
  it('大用户集：只发 2 次批量写（不是 2N 次），分组与计数正确', async () => {
    // 60 人满足 2 种类型、40 人只满足 1 种
    const stats: IStat[] = []
    for (let i = 0; i < 100; i++) {
      stats.push({ userId: `user-${i}`, typeCount: i < 60 ? 2 : 1 })
    }

    const h = createHarness({ stats, markedSetupIds: [] })

    const res = await h.service.updateMfaSetupStatusForCronJob()

    expect(h.aggregateMfaTypeStats).toHaveBeenCalledTimes(1)
    expect(h.findUserIdsWithMfaSetup).toHaveBeenCalledTimes(1)

    // 判据：语句数固定，与 100 个用户无关
    expect(h.updateMfaSetupByIds).toHaveBeenCalledTimes(2)

    const verifiedCall = h.updateMfaSetupByIds.mock.calls[0]
    if (!verifiedCall) throw new Error('第一次 updateMfaSetupByIds 调用应存在')
    const [verifiedIds, verifiedFlag] = verifiedCall
    expect(verifiedFlag).toBe(true)
    expect(verifiedIds).toHaveLength(60)
    expect(verifiedIds).toEqual(stats.slice(0, 60).map((s) => s.userId))

    const unverifiedCall = h.updateMfaSetupByIds.mock.calls[1]
    if (!unverifiedCall) throw new Error('第二次 updateMfaSetupByIds 调用应存在')
    const [unverifiedIds, unverifiedFlag] = unverifiedCall
    expect(unverifiedFlag).toBe(false)
    expect(unverifiedIds).toEqual(stats.slice(60).map((s) => s.userId))

    expect(res).toMatchObject({
      success: true,
      verifiedCount: 60,
      unverifiedCount: 40,
      totalProcessed: 100,
    })
  })

  it('重置组：只重置「当前 mfa_setup=true 且没有 MFA 行」的用户（乱序候选集不影响结果）', async () => {
    const h = createHarness({
      stats: [
        { userId: 'u1', typeCount: 2 },
        { userId: 'u2', typeCount: 1 },
      ],
      // 候选集乱序，且 u2 在 stats 里（有 MFA 行）⇒ 不能重置
      markedSetupIds: ['u9', 'u2', 'u10'],
    })

    await h.service.updateMfaSetupStatusForCronJob()

    expect(h.updateMfaSetupByIds).toHaveBeenCalledTimes(3)
    // 第 3 次是重置组：保持候选集顺序，只含差集
    expect(h.updateMfaSetupByIds.mock.calls[2]).toEqual([['u9', 'u10'], false])
  })

  it('空集边界：stats 与候选集都为空 ⇒ 一次批量写都不发', async () => {
    const h = createHarness({ stats: [], markedSetupIds: [] })

    const res = await h.service.updateMfaSetupStatusForCronJob()

    expect(h.aggregateMfaTypeStats).toHaveBeenCalledTimes(1)
    expect(h.findUserIdsWithMfaSetup).toHaveBeenCalledTimes(1)
    expect(h.updateMfaSetupByIds).not.toHaveBeenCalled()
    expect(res).toMatchObject({
      success: true,
      verifiedCount: 0,
      unverifiedCount: 0,
      totalProcessed: 0,
    })
  })

  it('空 stats 但有存量 mfa_setup=true ⇒ 只发一次重置', async () => {
    const h = createHarness({ stats: [], markedSetupIds: ['u1', 'u2'] })

    await h.service.updateMfaSetupStatusForCronJob()

    expect(h.updateMfaSetupByIds).toHaveBeenCalledExactlyOnceWith(['u1', 'u2'], false)
  })

  it('单元素边界：不满足类型数 ⇒ 只发 false 组，无 true 组', async () => {
    const h = createHarness({
      stats: [{ userId: 'u1', typeCount: 1 }],
      markedSetupIds: ['u1'],
    })

    const res = await h.service.updateMfaSetupStatusForCronJob()

    expect(h.updateMfaSetupByIds).toHaveBeenCalledExactlyOnceWith(['u1'], false)
    expect(res).toMatchObject({ verifiedCount: 0, unverifiedCount: 1, totalProcessed: 1 })
  })

  it('requiredCount = 0 ⇒ 全部归入 true 组', async () => {
    const h = createHarness({
      stats: [
        { userId: 'u1', typeCount: 1 },
        { userId: 'u2', typeCount: 2 },
      ],
      markedSetupIds: [],
      requiredCount: 0,
    })

    const res = await h.service.updateMfaSetupStatusForCronJob()

    expect(h.updateMfaSetupByIds).toHaveBeenCalledExactlyOnceWith(['u1', 'u2'], true)
    expect(res).toMatchObject({ verifiedCount: 2, unverifiedCount: 0 })
  })
})
