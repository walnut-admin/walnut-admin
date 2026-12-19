import type { AuthSessionItem } from '@/api/auth/session'
import { describe, expect, it, vi } from 'vitest'
import {
  canRevokeAllSessions,
  formatSessionTime,
  isSessionRevocable,
  listSessionRows,
  runRevokeAllAction,
  runRevokeSessionAction,
  toSessionRow,
} from '../session-model'

function session(overrides: Partial<AuthSessionItem> = {}): AuthSessionItem {
  return {
    sid: 'sid-1',
    deviceId: 'd1_device',
    deviceName: 'My Laptop',
    clientType: 'admin-web',
    realm: 'admin',
    createdAt: '2026-12-16T00:00:00.000Z',
    lastActiveAt: '2026-12-16T00:05:00.000Z',
    expiresAt: '2026-12-17T00:00:00.000Z',
    absoluteExpiresAt: '2026-12-23T00:00:00.000Z',
    revokeReason: null,
    current: false,
    ...overrides,
  }
}

describe('会话视图模型', () => {
  it('legacy 行（sid=null）不可按 sid 撤销；visitor-only 一律不可撤销', () => {
    expect(isSessionRevocable(session())).toBe(true)
    expect(isSessionRevocable(session({ sid: null }))).toBe(false)
    expect(isSessionRevocable(session({ sid: '   ' }))).toBe(false)
    expect(isSessionRevocable(session(), true)).toBe(false)
  })

  it('revoke-all 仅在非 visitor 且存在会话时允许', () => {
    expect(canRevokeAllSessions(2)).toBe(true)
    expect(canRevokeAllSessions(0)).toBe(false)
    expect(canRevokeAllSessions(2, true)).toBe(false)
  })

  it('时间格式化：空值 / 非法值回退为 -，合法 ISO 不抛错', () => {
    expect(formatSessionTime(null)).toBe('-')
    expect(formatSessionTime(undefined)).toBe('-')
    expect(formatSessionTime('')).toBe('-')
    expect(formatSessionTime('not-a-date')).toBe('-')
    expect(formatSessionTime('2026-12-16T00:00:00.000Z')).not.toBe('-')
  })

  it('列表映射保留 realm / clientType / 设备 / 当前 / 时间信息与可撤销态', () => {
    const rows = listSessionRows([
      session({ current: true }),
      session({ sid: null, deviceId: 'legacy-device', clientType: 'miniapp' }),
    ])

    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      deviceId: 'd1_device',
      deviceName: 'My Laptop',
      realm: 'admin',
      clientType: 'admin-web',
      current: true,
      canRevoke: true,
    })
    expect(rows[0]?.createdAtText).not.toBe('-')
    expect(rows[0]?.lastActiveAtText).not.toBe('-')
    expect(rows[0]?.expiresAtText).not.toBe('-')
    expect(rows[0]?.absoluteExpiresAtText).not.toBe('-')
    expect(rows[1]).toMatchObject({ sid: null, current: false, canRevoke: false })
  })

  it('设备名 / 最后活跃为空时回 null 与 -（旧数据兼容）', () => {
    const row = toSessionRow(session({ deviceName: null, lastActiveAt: null }))
    expect(row.deviceName).toBeNull()
    expect(row.lastActiveAtText).toBe('-')
  })

  it('visitor-only 的行 canRevoke 恒 false', () => {
    expect(toSessionRow(session(), { visitorOnly: true }).canRevoke).toBe(false)
  })
})

describe('单会话撤销动作', () => {
  it('不可撤销行直接 skipped，不弹确认也不调 API', async () => {
    const confirm = vi.fn(async () => true)
    const revoke = vi.fn(async () => true)
    const onRevoked = vi.fn()

    const res = await runRevokeSessionAction({
      row: session({ sid: null }),
      visitorOnly: false,
      confirm,
      revoke,
      onRevoked,
    })

    expect(res).toBe('skipped')
    expect(confirm).not.toHaveBeenCalled()
    expect(revoke).not.toHaveBeenCalled()
    expect(onRevoked).not.toHaveBeenCalled()
  })

  it('取消确认时不调用撤销 API', async () => {
    const revoke = vi.fn(async () => true)
    const onRevoked = vi.fn()

    const res = await runRevokeSessionAction({
      row: session(),
      visitorOnly: false,
      confirm: vi.fn(async () => false),
      revoke,
      onRevoked,
    })

    expect(res).toBe('cancelled')
    expect(revoke).not.toHaveBeenCalled()
    expect(onRevoked).not.toHaveBeenCalled()
  })

  it('确认后按 sid 撤销并触发刷新回调', async () => {
    const revoke = vi.fn(async () => true)
    const onRevoked = vi.fn()

    const res = await runRevokeSessionAction({
      row: session({ sid: 'sid-2', current: true }),
      visitorOnly: false,
      confirm: vi.fn(async () => true),
      revoke,
      onRevoked,
    })

    expect(res).toBe('revoked')
    expect(revoke).toHaveBeenCalledExactlyOnceWith('sid-2')
    expect(onRevoked).toHaveBeenCalledWith(expect.objectContaining({ sid: 'sid-2', current: true }))
  })

  it('visitor-only 跳过单会话撤销', async () => {
    const revoke = vi.fn(async () => true)
    const res = await runRevokeSessionAction({
      row: session(),
      visitorOnly: true,
      confirm: vi.fn(async () => true),
      revoke,
      onRevoked: vi.fn(),
    })

    expect(res).toBe('skipped')
    expect(revoke).not.toHaveBeenCalled()
  })
})

describe('全端登出动作', () => {
  it('会话为空 / visitor-only 时 skipped', async () => {
    const revokeAll = vi.fn(async () => ({ revoked: 1 }))
    const deps = {
      sessionCount: 0,
      visitorOnly: false,
      keepCurrent: true,
      confirm: vi.fn(async () => true),
      revokeAll,
      onRevoked: vi.fn(),
    }

    await expect(runRevokeAllAction(deps)).resolves.toEqual({ status: 'skipped' })
    await expect(
      runRevokeAllAction({ ...deps, sessionCount: 2, visitorOnly: true }),
    ).resolves.toEqual({ status: 'skipped' })
    expect(revokeAll).not.toHaveBeenCalled()
  })

  it('取消确认时不调用 API', async () => {
    const revokeAll = vi.fn(async () => ({ revoked: 1 }))
    const res = await runRevokeAllAction({
      sessionCount: 2,
      visitorOnly: false,
      keepCurrent: true,
      confirm: vi.fn(async () => false),
      revokeAll,
      onRevoked: vi.fn(),
    })

    expect(res).toEqual({ status: 'cancelled' })
    expect(revokeAll).not.toHaveBeenCalled()
  })

  it('保留当前会话：传 keepCurrent=true 并回调结果', async () => {
    const result = { revoked: 3 }
    const revokeAll = vi.fn(async () => result)
    const onRevoked = vi.fn()

    const res = await runRevokeAllAction({
      sessionCount: 4,
      visitorOnly: false,
      keepCurrent: true,
      confirm: vi.fn(async () => true),
      revokeAll,
      onRevoked,
    })

    expect(res).toEqual({ status: 'revoked', result, keepCurrent: true })
    expect(revokeAll).toHaveBeenCalledExactlyOnceWith(true)
    expect(onRevoked).toHaveBeenCalledExactlyOnceWith(result, { keepCurrent: true })
  })

  it('不保留当前会话：keepCurrent=false 透传给 API 并交给回调清理本地态', async () => {
    const result = { revoked: 4 }
    const revokeAll = vi.fn(async () => result)
    const onRevoked = vi.fn()

    const res = await runRevokeAllAction({
      sessionCount: 4,
      visitorOnly: false,
      keepCurrent: false,
      confirm: vi.fn(async () => true),
      revokeAll,
      onRevoked,
    })

    expect(res).toEqual({ status: 'revoked', result, keepCurrent: false })
    expect(revokeAll).toHaveBeenCalledExactlyOnceWith(false)
    expect(onRevoked).toHaveBeenCalledExactlyOnceWith(result, { keepCurrent: false })
  })
})
