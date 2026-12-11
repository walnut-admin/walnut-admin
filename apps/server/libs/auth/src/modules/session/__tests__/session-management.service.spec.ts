import type { AuthRefreshTokenEntity } from '../../refresh/entity/refresh-token.entity'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { AuthSessionManagementService } from '../session-management.service'

/**
 * P1-5（2026-12-11）：会话列表 / 按 sid 踢 / 全端登出。
 *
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
    revokeReason: null,
    sessionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    clientType: 'admin-web',
    realm: 'admin',
    absoluteExpiresAt: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    ...patch,
  }
}

function makeService(rows: AuthRefreshTokenEntity[]) {
  const calls: Array<{ method: string; args: unknown[] }> = []
  const repo = {
    findActiveByUserId: async (...args: unknown[]) => {
      calls.push({ method: 'findActiveByUserId', args })
      return rows
    },
    updateRevokedAndReason: async (...args: unknown[]) => {
      calls.push({ method: 'updateRevokedAndReason', args })
      return true
    },
  }
  const sessionRevs: Array<{ userId: string; deviceId?: string; sessionId?: string }> = []
  const sessionService = {
    revokeSession: async (userId: string, deviceId?: string, sessionId?: string) => {
      sessionRevs.push({ userId, deviceId, sessionId })
    },
  }

  return {
    service: new AuthSessionManagementService(
      repo as never,
      sessionService as never,
      { emit: () => undefined } as never,
    ),
    calls,
    sessionRevs,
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
})

describe('authSessionManagementService.revokeSessionBySid', () => {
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
      // P1-5：只撤该 sid 所属端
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
})
