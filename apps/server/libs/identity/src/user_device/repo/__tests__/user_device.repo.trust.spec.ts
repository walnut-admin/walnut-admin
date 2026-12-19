import type { EntityManager } from 'typeorm'
import type { SysUserDeviceEntity } from '../../entity/user-device.entity'
import { describe, expect, it, vi } from 'vitest'
import { SysUserDeviceRepositoryService } from '../user_device.repo.service'

/**
 * device trust 到期天数的配置口径。
 *
 * 旧实现是 `trustedExpiredDays = 30` 的硬编码常量；产品需要能按部署调整「信任设备
 * 保留多久」。默认值必须保持 30 天，脏配置（非数字 / 0 / 负数）回落默认值，
 * 不能因为配置写错就把信任期变成 0 或 NaN。
 */

const BASE = new Date('2026-01-01T00:00:00.000Z')

function createRepo(trustDays: unknown) {
  const configService = {
    get: vi.fn((key: string) => (key === 'auth.device.trustDays' ? trustDays : undefined)),
  }

  return new SysUserDeviceRepositoryService({} as never, configService as never)
}

function daysFromBase(date: Date) {
  return (date.getTime() - BASE.getTime()) / (24 * 60 * 60 * 1000)
}

describe('getTrustedExpiredAt：信任期可配置（默认 30 天）', () => {
  it('未配置 ⇒ 从给定时间起算 30 天', () => {
    const repo = createRepo(undefined)

    expect(daysFromBase(repo.getTrustedExpiredAt(BASE))).toBe(30)
  })

  it('配置 7 ⇒ 从给定时间起算 7 天', () => {
    const repo = createRepo(7)

    expect(daysFromBase(repo.getTrustedExpiredAt(BASE))).toBe(7)
  })

  it('配置 0 / 负数 / 非数字 ⇒ 回落 30 天（不允许信任期归零或 NaN）', () => {
    expect(daysFromBase(createRepo(0).getTrustedExpiredAt(BASE))).toBe(30)
    expect(daysFromBase(createRepo(-1).getTrustedExpiredAt(BASE))).toBe(30)
    expect(daysFromBase(createRepo('abc').getTrustedExpiredAt(BASE))).toBe(30)
  })

  it('不传起点 ⇒ 以当前时间为基准（不改变既有调用约定）', () => {
    const repo = createRepo(2)
    const before = Date.now()

    const expiredAt = repo.getTrustedExpiredAt().getTime()

    expect(expiredAt).toBeGreaterThanOrEqual(before + 2 * 24 * 60 * 60 * 1000)
    expect(expiredAt).toBeLessThan(before + 2.1 * 24 * 60 * 60 * 1000)
  })
})

function createPolicyRepo(mode: 'enforce' | 'observe', value: unknown) {
  const resolveRuntimePolicy = vi.fn(async (_key: string, options: { baseline: unknown }) => ({
    key: 'auth.session.runtime',
    value: mode === 'enforce' ? value : options.baseline,
    candidate: value,
    mode,
    configuredMode: mode,
    expired: false,
    source: 'policy-center',
    version: 1,
    readFailed: false,
    decision: mode === 'enforce' ? 'applied' : 'would_apply',
    reason: mode === 'enforce' ? 'enforce_applied' : 'observe_would_apply',
    changed: true,
    note: null,
  }))
  const runtime = { resolveRuntimePolicy }
  const configService = { get: () => undefined }
  return {
    repo: new SysUserDeviceRepositoryService({} as never, configService as never, runtime as never),
    resolveRuntimePolicy,
  }
}

describe('resolveTrustedExpiredAt：Policy Center auth.session.runtime.deviceTrustDays', () => {
  it('enforce：应用候选信任期（90 天）', async () => {
    const { repo, resolveRuntimePolicy } = createPolicyRepo('enforce', {
      reuseGraceSeconds: 10,
      deviceTrustDays: 90,
    })
    expect(daysFromBase(await repo.resolveTrustedExpiredAt(BASE))).toBe(90)
    expect(resolveRuntimePolicy).toHaveBeenCalledWith(
      'auth.session.runtime',
      expect.objectContaining({ baseline: { reuseGraceSeconds: 10, deviceTrustDays: 30 } }),
    )
  })

  it('observe：候选值不生效，仍用默认 30 天', async () => {
    const { repo } = createPolicyRepo('observe', { reuseGraceSeconds: 10, deviceTrustDays: 90 })
    expect(daysFromBase(await repo.resolveTrustedExpiredAt(BASE))).toBe(30)
  })

  it('enforce 越界 / 非法候选回落默认 30 天；未注入运行时用配置默认 30', async () => {
    for (const value of [
      { reuseGraceSeconds: 10, deviceTrustDays: 0 },
      { reuseGraceSeconds: 10, deviceTrustDays: 366 },
      { reuseGraceSeconds: 10, deviceTrustDays: 1.5 },
    ]) {
      const { repo } = createPolicyRepo('enforce', value)
      expect(daysFromBase(await repo.resolveTrustedExpiredAt(BASE))).toBe(30)
    }
    expect(daysFromBase(await createRepo(undefined).resolveTrustedExpiredAt(BASE))).toBe(30)
  })
})

/**
 * 「受信任设备免 MFA」的根因回归：
 * Web 设备 trusted=true、trusted_expired_at 未到，但 last_active_at=NULL（心跳被拒/未上报），
 * isTrustedAndValid() 要求 lastActiveAt !== null → 永久不可信。
 *
 * 修复判据：授予信任时同步记 lastActiveAt=now；未 trusted / 过期 / 无到期时间 / 旧数据 NULL
 * 仍 false；取消信任不动 lastActiveAt；QR 活跃写腿按 (userId, deviceId) 精确更新且不授予信任。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222'
const DEVICE_ID = 'device-trust-1'
const FUTURE = new Date(Date.now() + 24 * 60 * 60 * 1000)
const PAST = new Date(Date.now() - 1000)

function makeDevice(overrides: Partial<SysUserDeviceEntity> = {}): SysUserDeviceEntity {
  return {
    id: 'row-1',
    deviceName: 'dev',
    userId: USER_ID,
    deviceId: DEVICE_ID,
    link: false,
    locked: false,
    lastActiveAt: null,
    trusted: false,
    trustedExpiredAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  }
}

function createStore(rows: SysUserDeviceEntity[]) {
  const findOne = vi.fn(async (options?: { where?: Partial<SysUserDeviceEntity> }) => {
    const where = options?.where ?? {}

    return (
      rows.find((row) =>
        Object.entries(where).every(
          ([key, value]) => (row as unknown as Record<string, unknown>)[key] === value,
        ),
      ) ?? null
    )
  })
  const save = vi.fn(async (entity: SysUserDeviceEntity) => entity)
  const em = { getRepository: () => ({ findOne, save }) } as unknown as EntityManager
  const repo = new SysUserDeviceRepositoryService({} as never, { get: () => undefined } as never)

  return { repo, em, findOne, save }
}

describe('isTrustedAndValid：trusted=true + 未过期 + 有过活跃记录（缺一不可）', () => {
  const repo = createRepo(undefined)

  it('trusted=true + 未过期 + lastActiveAt 非空 ⇒ true', () => {
    expect(
      repo.isTrustedAndValid(
        makeDevice({
          trusted: true,
          trustedExpiredAt: FUTURE,
          lastActiveAt: new Date('2026-06-01T00:00:00.000Z'),
        }),
      ),
    ).toBe(true)
  })

  it('trusted=true + 未过期 + lastActiveAt=null（旧数据 / Web 心跳缺失）⇒ false（fail-closed）', () => {
    expect(
      repo.isTrustedAndValid(
        makeDevice({ trusted: true, trustedExpiredAt: FUTURE, lastActiveAt: null }),
      ),
    ).toBe(false)
  })

  it('未 trusted / 设备不存在 ⇒ false', () => {
    expect(repo.isTrustedAndValid(null)).toBe(false)
    expect(
      repo.isTrustedAndValid(
        makeDevice({
          trusted: false,
          trustedExpiredAt: FUTURE,
          lastActiveAt: new Date('2026-06-01T00:00:00.000Z'),
        }),
      ),
    ).toBe(false)
  })

  it('已过期 / 无到期时间 / 无效到期时间 ⇒ false（不得被 dayjs 判成未过期）', () => {
    const activeAt = new Date('2026-06-01T00:00:00.000Z')

    expect(
      repo.isTrustedAndValid(
        makeDevice({ trusted: true, trustedExpiredAt: PAST, lastActiveAt: activeAt }),
      ),
    ).toBe(false)
    expect(
      repo.isTrustedAndValid(
        makeDevice({ trusted: true, trustedExpiredAt: null, lastActiveAt: activeAt }),
      ),
    ).toBe(false)
    expect(
      repo.isTrustedAndValid(
        makeDevice({
          trusted: true,
          trustedExpiredAt: new Date('not-a-date'),
          lastActiveAt: activeAt,
        }),
      ),
    ).toBe(false)
  })

  it('活跃检查只要求非空：不按 inactiveDays 失效，信任有效期由 trustedExpiredAt 单独裁决', () => {
    const longAgo = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000)

    expect(
      repo.isTrustedAndValid(
        makeDevice({ trusted: true, trustedExpiredAt: FUTURE, lastActiveAt: longAgo }),
      ),
    ).toBe(true)
  })
})

describe('updateTrustedStatus：授予信任时同步记录活跃时间', () => {
  it('新标记 trusted：lastActiveAt 从 null 回填为此刻，且 isTrustedAndValid 立即可信', async () => {
    const row = makeDevice({ trusted: false, lastActiveAt: null })
    const store = createStore([row])
    const before = Date.now()

    const ok = await store.repo.updateTrustedStatus(USER_ID, DEVICE_ID, true, FUTURE, store.em)

    const after = Date.now()
    expect(ok).toBe(true)
    expect(store.save).toHaveBeenCalledOnce()
    expect(row.trusted).toBe(true)
    expect(row.trustedExpiredAt).toBe(FUTURE)
    expect(row.lastActiveAt).toBeInstanceOf(Date)
    expect(row.lastActiveAt!.getTime()).toBeGreaterThanOrEqual(before)
    expect(row.lastActiveAt!.getTime()).toBeLessThanOrEqual(after)
    expect(store.repo.isTrustedAndValid(row)).toBe(true)
  })

  it('旧行 trusted=true / 未过期 / lastActiveAt=null：重新授予信任（MFA 再次通过）即回填并生效', async () => {
    const row = makeDevice({ trusted: true, trustedExpiredAt: FUTURE, lastActiveAt: null })
    const store = createStore([row])

    expect(store.repo.isTrustedAndValid(row)).toBe(false)
    await store.repo.updateTrustedStatus(USER_ID, DEVICE_ID, true, FUTURE, store.em)
    expect(row.lastActiveAt).not.toBeNull()
    expect(store.repo.isTrustedAndValid(row)).toBe(true)
  })

  it('取消信任：只清 trusted / trustedExpiredAt，不改 lastActiveAt（活跃 ≠ 可信）', async () => {
    const activeAt = new Date('2026-06-01T00:00:00.000Z')
    const row = makeDevice({ trusted: true, trustedExpiredAt: FUTURE, lastActiveAt: activeAt })
    const store = createStore([row])

    await store.repo.updateTrustedStatus(USER_ID, DEVICE_ID, false, null, store.em)

    expect(row.trusted).toBe(false)
    expect(row.trustedExpiredAt).toBeNull()
    expect(row.lastActiveAt).toBe(activeAt)
    expect(store.repo.isTrustedAndValid(row)).toBe(false)
  })

  it('行不存在（未绑定设备）：返回 false，不 save、不造行', async () => {
    const store = createStore([])

    await expect(
      store.repo.updateTrustedStatus(USER_ID, DEVICE_ID, true, FUTURE, store.em),
    ).resolves.toBe(false)
    expect(store.save).not.toHaveBeenCalled()
  })
})

describe('touchUserDeviceLastActiveAt：按 (userId, deviceId) 精确记录活跃', () => {
  it('只更新目标行 lastActiveAt=此刻，不改 trusted / trustedExpiredAt / locked', async () => {
    const target = makeDevice({
      trusted: true,
      trustedExpiredAt: FUTURE,
      lastActiveAt: null,
      locked: false,
    })
    const otherUserSameDevice = makeDevice({
      id: 'row-2',
      userId: OTHER_USER_ID,
      trusted: true,
      trustedExpiredAt: FUTURE,
      lastActiveAt: null,
    })
    const store = createStore([otherUserSameDevice, target])
    const before = Date.now()

    const touched = await store.repo.touchUserDeviceLastActiveAt(USER_ID, DEVICE_ID, store.em)

    const after = Date.now()
    expect(touched).toBe(target)
    expect(touched!.lastActiveAt).toBeInstanceOf(Date)
    expect(touched!.lastActiveAt!.getTime()).toBeGreaterThanOrEqual(before)
    expect(touched!.lastActiveAt!.getTime()).toBeLessThanOrEqual(after)
    expect(touched!.trusted).toBe(true)
    expect(touched!.trustedExpiredAt).toBe(FUTURE)
    expect(touched!.locked).toBe(false)
    // 同一物理设备上的其他用户行不受影响（不能复用「userId 非 nil 仍只按 deviceId 取首行」的旧写腿）
    expect(otherUserSameDevice.lastActiveAt).toBeNull()
    expect(store.findOne).toHaveBeenCalledExactlyOnceWith({
      where: { userId: USER_ID, deviceId: DEVICE_ID },
    })
  })

  it('无该用户设备行（首次设备 / 只有他人行）：返回 null，不 save、不造行', async () => {
    const other = makeDevice({ userId: OTHER_USER_ID, lastActiveAt: null })
    const store = createStore([other])

    await expect(
      store.repo.touchUserDeviceLastActiveAt(USER_ID, DEVICE_ID, store.em),
    ).resolves.toBeNull()
    expect(store.save).not.toHaveBeenCalled()
    expect(other.lastActiveAt).toBeNull()
  })

  it('旧 trusted 行 lastActiveAt=null：QR 交换 touch 后 isTrustedAndValid 变为 true（不触碰 trust/expiry）', async () => {
    const row = makeDevice({ trusted: true, trustedExpiredAt: FUTURE, lastActiveAt: null })
    const store = createStore([row])

    expect(store.repo.isTrustedAndValid(row)).toBe(false)
    await store.repo.touchUserDeviceLastActiveAt(USER_ID, DEVICE_ID, store.em)
    expect(store.repo.isTrustedAndValid(row)).toBe(true)
    expect(row.trusted).toBe(true)
    expect(row.trustedExpiredAt).toBe(FUTURE)
  })

  it('touch 本身不授予信任：untrusted 行即便记录了活跃时间仍不可信', async () => {
    const row = makeDevice({ trusted: false, trustedExpiredAt: null, lastActiveAt: null })
    const store = createStore([row])

    await store.repo.touchUserDeviceLastActiveAt(USER_ID, DEVICE_ID, store.em)

    expect(row.lastActiveAt).not.toBeNull()
    expect(store.repo.isTrustedAndValid(row)).toBe(false)
  })
})
