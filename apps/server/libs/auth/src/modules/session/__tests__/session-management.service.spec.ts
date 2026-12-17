import type { AuthRefreshTokenEntity } from '../../refresh/entity/refresh-token.entity'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { AuthSessionManagementService } from '../session-management.service'

/**
 * 会话列表 / 按 sid 踢 / 全端登出。
 * 数据源口径：`auth_refresh_token` 现役行（revoked=false）；sid 在 RT JWT 里是
 * 32 位 hex，在 PG uuid 列里带连字符 —— 两态都要能命中。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'

function row(patch: Partial<AuthRefreshTokenEntity> = {}): AuthRefreshTokenEntity {
  return {
    id: 'rt-1',
    jti: 'jti-1',
    userId: USER_ID,
    deviceId: 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    encryptedToken: 'enc',
    expiredAt: new Date(Date.now() + 60_000),
    revoked: false,
    legacySessionCleanupPending: false,
    revokeReason: null,
    sessionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    clientType: 'admin-web',
    realm: 'admin',
    absoluteExpiresAt: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    ...patch,
  }
}

function makeService(
  rows: AuthRefreshTokenEntity[],
  userDevices: Array<{
    deviceId: string
    deviceName: string | null
    lastActiveAt: Date | null
  }> = [],
) {
  const calls: Array<{ method: string; args: unknown[] }> = []
  const repo = {
    lockUserSessionScope: async (...args: unknown[]) => {
      calls.push({ method: 'lockUserSessionScope', args })
    },
    findActiveByUserId: async (...args: unknown[]) => {
      calls.push({ method: 'findActiveByUserId', args })
      return rows
    },
    updateRevokedAndReason: async (...args: unknown[]) => {
      calls.push({ method: 'updateRevokedAndReason', args })
      return true
    },
  }
  const userDeviceRepo = {
    findAllDevicesForCurrentUser: async (...args: unknown[]) => {
      calls.push({ method: 'findAllDevicesForCurrentUser', args })
      return userDevices
    },
  }
  const sessionRevs: Array<{ userId: string; deviceId?: string; sessionId?: string }> = []
  const sessionClientTypeRevs: Array<{ userId: string; deviceId: string; clientType: string }> = []
  const sessionService = {
    revokeSession: async (userId: string, deviceId?: string, sessionId?: string) => {
      sessionRevs.push({ userId, deviceId, sessionId })
    },
    revokeSessionByClientType: async (userId: string, deviceId: string, clientType: string) => {
      sessionClientTypeRevs.push({ userId, deviceId, clientType })
    },
  }

  return {
    service: new AuthSessionManagementService(
      repo as never,
      sessionService as never,
      { emit: () => undefined } as never,
      userDeviceRepo as never,
    ),
    calls,
    sessionRevs,
    sessionClientTypeRevs,
  }
}

function codeOf(error: unknown): number | undefined {
  return (error as { getResponse?: () => { errCode?: number } })?.getResponse?.()?.errCode
}

describe('authSessionManagementService.listSessions', () => {
  it('按 realm / clientType / deviceId 过滤，并标记 current', async () => {
    const { service } = makeService([
      row({ sessionId: 'aa', clientType: 'admin-web', realm: 'admin', deviceId: 'dev-1' }),
      row({ id: 'rt-2', sessionId: 'bb', clientType: 'miniapp', realm: 'app', deviceId: 'dev-2' }),
    ])

    const appSessions = await service.listSessions(USER_ID, { realm: 'app', currentSid: 'bb' })
    expect(appSessions).toHaveLength(1)
    expect(appSessions[0]).toMatchObject({
      sid: 'bb',
      clientType: 'miniapp',
      realm: 'app',
      deviceId: 'dev-2',
      current: true,
    })

    const byClient = await service.listSessions(USER_ID, { clientType: 'admin-web' })
    expect(byClient).toHaveLength(1)
    expect(byClient[0]?.current).toBe(false)

    const byDevice = await service.listSessions(USER_ID, { deviceId: 'dev-2' })
    expect(byDevice).toHaveLength(1)
    expect(byDevice[0]?.sid).toBe('bb')
  })

  it('墓碑回显：项的 revokeReason 直接透传 RT 行值（现役行恒为 null）', async () => {
    const { service } = makeService([
      row({ sessionId: 'aa', revokeReason: null }),
      row({ id: 'rt-2', sessionId: 'bb', revokeReason: 'userKickOther' }),
    ])

    const items = await service.listSessions(USER_ID, {})
    expect(items[0]).toMatchObject({ revokeReason: null })
    expect(items[1]).toMatchObject({ revokeReason: 'userKickOther' })
  })

  it('设备名 / 最后活跃一次性批量装配（每会话不是一次点查），缺失设备行回 null', async () => {
    const lastActiveAt = new Date('2026-12-16T08:00:00.000Z')
    const { service, calls } = makeService(
      [
        row({ sessionId: 'aa', deviceId: 'dev-1' }),
        row({ id: 'rt-2', sessionId: 'bb', deviceId: 'dev-2', clientType: 'miniapp' }),
      ],
      [
        { deviceId: 'dev-1', deviceName: 'My Laptop', lastActiveAt },
        { deviceId: 'dev-unused', deviceName: 'Other', lastActiveAt: new Date(0) },
      ],
    )

    const items = await service.listSessions(USER_ID, {})

    expect(items[0]).toMatchObject({ deviceName: 'My Laptop', lastActiveAt })
    expect(items[1]).toMatchObject({ deviceName: null, lastActiveAt: null })
    const deviceCalls = calls.filter((call) => call.method === 'findAllDevicesForCurrentUser')
    expect(deviceCalls).toHaveLength(1)
    expect(deviceCalls[0]?.args).toEqual([USER_ID])
  })

  it('空会话集不触发设备批量读', async () => {
    const { service, calls } = makeService([])

    await expect(service.listSessions(USER_ID, {})).resolves.toEqual([])
    expect(calls.some((call) => call.method === 'findAllDevicesForCurrentUser')).toBe(false)
  })
})

describe('authSessionManagementService.revokeSessionBySid', () => {
  it('事务内先取用户级会话锁，再读现役行并撤销', async () => {
    const em = { marker: 'em' } as never
    const { service, calls } = makeService([row({ sessionId: 'aa', deviceId: 'dev-1' })])

    await service.revokeSessionBySid(USER_ID, 'aa', em)

    expect(calls.slice(0, 2).map((call) => ({ method: call.method, args: call.args }))).toEqual([
      { method: 'lockUserSessionScope', args: [USER_ID, em] },
      { method: 'findActiveByUserId', args: [USER_ID, em] },
    ])
    expect(calls.at(-1)?.method).toBe('updateRevokedAndReason')
  })

  it('hex sid 命中 PG uuid 形态的 session_id，撤销该设备 RT + 精确删会话', async () => {
    const { service, calls, sessionRevs } = makeService([
      row({ sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', deviceId: 'dev-1' }),
    ])

    const result = await service.revokeSessionBySid(USER_ID, 'aaaaaaaabbbbccccddddeeeeeeeeeeee')

    expect(result).toEqual({
      deviceId: 'dev-1',
      sid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    })
    expect(calls.find((call) => call.method === 'updateRevokedAndReason')?.args).toEqual([
      USER_ID,
      'dev-1',
      true,
      undefined,
      'userKickOther',
      // 只撤该 sid 所属端
      'admin-web',
    ])
    expect(sessionRevs).toEqual([
      { userId: USER_ID, deviceId: 'dev-1', sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
    ])
  })

  it('不属于当前用户的 sid / 不存在的 sid → 40401', async () => {
    const { service } = makeService([row({ sessionId: 'aa' })])

    try {
      await service.revokeSessionBySid(USER_ID, 'ff')
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionDataNotFound)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)
    }
  })
})

describe('authSessionManagementService.revokeAllSessions', () => {
  it('事务内先取用户级会话锁，再读现役行并批量撤销（与 refresh 轮换串行化）', async () => {
    const em = { marker: 'em' } as never
    const { service, calls } = makeService([
      row({ sessionId: 'aa', deviceId: 'dev-1' }),
      row({ sessionId: 'bb', deviceId: 'dev-2', clientType: 'miniapp', realm: 'app' }),
    ])

    await service.revokeAllSessions(USER_ID, { keepCurrent: false }, em)

    expect(calls[0]).toEqual({ method: 'lockUserSessionScope', args: [USER_ID, em] })
    expect(calls[1]).toEqual({ method: 'findActiveByUserId', args: [USER_ID, em] })
    expect(calls.slice(2).map((call) => call.method)).toEqual([
      'updateRevokedAndReason',
      'updateRevokedAndReason',
    ])
  })

  it('keepCurrent=true 保留当前会话，其余按设备撤销', async () => {
    const { service, calls, sessionRevs } = makeService([
      row({ sessionId: 'aa', deviceId: 'dev-1' }),
      row({ sessionId: 'bb', deviceId: 'dev-2', clientType: 'miniapp', realm: 'app' }),
    ])

    const result = await service.revokeAllSessions(USER_ID, {
      keepCurrent: true,
      currentSid: 'aa',
    })

    expect(result.revoked).toBe(1)
    const revokes = calls.filter((call) => call.method === 'updateRevokedAndReason')
    expect(revokes).toHaveLength(1)
    expect(revokes[0]?.args.slice(0, 2)).toEqual([USER_ID, 'dev-2'])
    expect(sessionRevs).toEqual([{ userId: USER_ID, deviceId: 'dev-2', sessionId: 'bb' }])
  })

  it('keepCurrent=false 撤销全部会话', async () => {
    const { service, calls } = makeService([
      row({ sessionId: 'aa', deviceId: 'dev-1' }),
      row({ sessionId: 'bb', deviceId: 'dev-2' }),
    ])

    const result = await service.revokeAllSessions(USER_ID, { keepCurrent: false })
    expect(result.revoked).toBe(2)
    expect(calls.filter((call) => call.method === 'updateRevokedAndReason')).toHaveLength(2)
  })

  it('keepCurrent + legacy 行（session_id=null）：设备一致时保守保留', async () => {
    const { service, calls } = makeService([
      row({ sessionId: null, deviceId: 'dev-cur' }),
      row({ sessionId: 'bb', deviceId: 'dev-2' }),
    ])

    const result = await service.revokeAllSessions(USER_ID, {
      keepCurrent: true,
      currentSid: 'ffffffffffffffffffffffffffffffff',
      currentDeviceId: 'dev-cur',
    })

    expect(result.revoked).toBe(1)
    const revokes = calls.filter((call) => call.method === 'updateRevokedAndReason')
    expect(revokes).toHaveLength(1)
    expect(revokes[0]?.args.slice(0, 2)).toEqual([USER_ID, 'dev-2'])
  })

  it('keepCurrent + legacy 行（session_id=null）：设备也不一致 → 撤销', async () => {
    const { service } = makeService([row({ sessionId: null, deviceId: 'dev-old' })])

    const result = await service.revokeAllSessions(USER_ID, {
      keepCurrent: true,
      currentSid: 'ff',
      currentDeviceId: 'dev-cur',
    })

    expect(result.revoked).toBe(1)
  })

  it('legacy 行清理按 clientType 精确：不落回整设备 revokeSession（同设备另一端保留）', async () => {
    const { service, sessionRevs, sessionClientTypeRevs } = makeService([
      row({ sessionId: null, deviceId: 'dev-old', clientType: 'admin-web' }),
      row({ sessionId: null, deviceId: 'dev-old', clientType: 'miniapp', realm: 'app' }),
    ])

    const result = await service.revokeAllSessions(USER_ID, { keepCurrent: false })

    expect(result.revoked).toBe(2)
    expect(sessionRevs).toEqual([])
    expect(sessionClientTypeRevs).toEqual([
      { userId: USER_ID, deviceId: 'dev-old', clientType: 'admin-web' },
      { userId: USER_ID, deviceId: 'dev-old', clientType: 'miniapp' },
    ])
  })

  /**
   * legacy 行（`session_id = NULL`）没有 sid，`DELETE /auth/sessions/:sid` 无法定位它。
   * 决议（受控拒绝）：不新增「用户自助按 device 撤销」端点（需要新路由 + 契约 + 端侧入口，
   * 属于产品决策）；按 sid 踢必须稳定返回 40401，且不能因空 sid 通配命中 legacy 行。
   * 可用的降级通道是 `revoke-all`（按 clientType 精确清同设备会话）与管理员设备通道。
   */
  it('legacy 行（session_id=NULL）不可按 sid 寻址：任意 sid → 40401 且不撤任何行', async () => {
    const em = { marker: 'em' } as never
    const { service, calls, sessionRevs, sessionClientTypeRevs } = makeService([
      row({ id: 'rt-legacy', sessionId: null, deviceId: 'dev-legacy' }),
    ])

    await expect(
      service.revokeSessionBySid(USER_ID, 'ffffffffffffffffffffffffffffffff', em),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDataNotFound)

    expect(calls.map((call) => call.method)).toEqual(['lockUserSessionScope', 'findActiveByUserId'])
    expect(sessionRevs).toEqual([])
    expect(sessionClientTypeRevs).toEqual([])
  })

  it('空 / 空白 sid 受控拒绝（不能通配命中 legacy 行并退化成按设备撤销）', async () => {
    const { service, calls, sessionRevs, sessionClientTypeRevs } = makeService([
      row({ id: 'rt-legacy', sessionId: null, deviceId: 'dev-legacy' }),
    ])

    for (const sid of ['', '   ']) {
      await expect(service.revokeSessionBySid(USER_ID, sid)).rejects.toBeInstanceOf(
        WalnutAdminExceptionDataNotFound,
      )
    }

    expect(calls.some((call) => call.method === 'updateRevokedAndReason')).toBe(false)
    expect(sessionRevs).toEqual([])
    expect(sessionClientTypeRevs).toEqual([])
  })
})

describe('authSessionManagementService：legacy 行列表与降级清理语义', () => {
  it('legacy 行列表回显 sid=null、current=false（无法证明是当前会话）', async () => {
    const { service } = makeService([
      row({ id: 'rt-legacy', sessionId: null, deviceId: 'dev-legacy' }),
      row({ id: 'rt-live', sessionId: 'aa', deviceId: 'dev-live' }),
    ])

    const items = await service.listSessions(USER_ID, { currentSid: 'aa' })

    expect(items.find((item) => item.deviceId === 'dev-legacy')).toMatchObject({
      sid: null,
      current: false,
    })
    expect(items.find((item) => item.deviceId === 'dev-live')).toMatchObject({
      sid: 'aa',
      current: true,
    })
  })

  it('revoke-all keepCurrent=false：legacy 行按 clientType 精确清，不整设备误伤同设备另一端', async () => {
    const { service, sessionRevs, sessionClientTypeRevs } = makeService([
      row({ sessionId: null, deviceId: 'dev-shared', clientType: 'admin-web' }),
      row({ sessionId: 'bb', deviceId: 'dev-shared', clientType: 'miniapp', realm: 'app' }),
    ])

    const result = await service.revokeAllSessions(USER_ID, { keepCurrent: false })

    expect(result.revoked).toBe(2)
    // legacy 行没有 sid：按 (device, clientType) 清 Redis 键，而不是 revokeSession(device)
    expect(sessionClientTypeRevs).toEqual([
      { userId: USER_ID, deviceId: 'dev-shared', clientType: 'admin-web' },
    ])
    expect(sessionRevs).toEqual([{ userId: USER_ID, deviceId: 'dev-shared', sessionId: 'bb' }])
  })
})
