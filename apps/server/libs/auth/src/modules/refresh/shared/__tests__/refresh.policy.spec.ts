import type { IWalnutAdminClientPolicy } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { AuthRefreshTokenEntity } from '../../entity/refresh-token.entity'
import { WalnutAdminExceptionDuplicateSignIn } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it } from 'vitest'
import { AuthPolicyService } from '../../../admission/auth-policy.service'
import { AuthRefreshSharedService } from '../refresh.shared.service'

/**
 * `applyNewLoginPolicy` 的行为矩阵。
 * 四类策略必须真实落到 RT 行与 session 清理上：
 * - reject：同设备 / 并发关闭的异设备 → 不撤销，交由 generateRefreshToken 抛 40109；
 * - replace(same_client)：只撤同 realm 同端；
 * - replace(all_clients)：撤该用户全部端；
 * - allow：同设备旧会话让位（仍只允许一条现役行），maxSessions 溢出撤最老设备。
 */

const EM = { marker: 'em' } as unknown as EntityManager
const USER_ID = '11111111-1111-4111-8111-111111111111'

function row(patch: Partial<AuthRefreshTokenEntity>): AuthRefreshTokenEntity {
  return {
    id: `rt-${patch.sessionId ?? 'x'}`,
    jti: `jti-${patch.sessionId ?? 'x'}`,
    userId: USER_ID,
    deviceId: 'dev-1',
    encryptedToken: 'enc',
    expiredAt: new Date(Date.now() + 60_000),
    revoked: false,
    revokeReason: null,
    sessionId: '11111111111111111111111111111111',
    clientType: 'admin-web',
    realm: 'admin',
    absoluteExpiresAt: null,
    createdAt: new Date(),
    ...patch,
  }
}

function policy(patch: Partial<IWalnutAdminClientPolicy> = {}): IWalnutAdminClientPolicy {
  return {
    realm: 'admin',
    clientType: 'admin-web',
    allowConcurrent: true,
    shareToken: false,
    maxSessions: 5,
    onNewLogin: 'reject',
    replaceScope: 'same_client',
    absoluteTtlSeconds: null,
    requireDevice: true,
    requireSign: true,
    requireCap: true,
    requireMfa: false,
    status: true,
    ...patch,
  }
}

function makeService(active: AuthRefreshTokenEntity[], all: AuthRefreshTokenEntity[] = active) {
  const updates: unknown[][] = []
  const repo = {
    // 真实仓储按 clientType 过滤（同设备多端时 policy 只处理本端）
    findActiveByUserIdAndClientType: async (_userId: string, clientType: string) =>
      active.filter((item) => item.clientType === clientType),
    findAllRTForUser: async () => all,
    updateRevokedAndReason: async (...args: unknown[]) => {
      updates.push(args)
      return true
    },
  }
  const sessionRevs: unknown[][] = []
  const clientTypeSessionRevs: unknown[][] = []
  // 会话键状态（用于验证「不误删同设备另一端」的行为，而不是只看调用形状）
  const sessions = new Map<string, string>()
  for (const item of all) {
    if (item.sessionId !== null) {
      sessions.set(`${item.deviceId}|${item.sessionId}`, item.clientType)
    }
  }
  const authSessionService = {
    revokeSession: async (...args: unknown[]) => {
      sessionRevs.push(args)
      const [, deviceId, sessionId] = args as [string, string?, string?]
      for (const key of [...sessions.keys()]) {
        const [device, sid] = key.split('|')
        if (deviceId !== undefined && device !== deviceId) continue
        if (sessionId !== undefined && sid !== sessionId) continue
        sessions.delete(key)
      }
    },
    revokeSessionByClientType: async (...args: unknown[]) => {
      clientTypeSessionRevs.push(args)
      const [, deviceId, clientType] = args as [string, string, string]
      for (const [key, type] of [...sessions]) {
        if (key.startsWith(`${deviceId}|`) && type === clientType) {
          sessions.delete(key)
        }
      }
    },
  }
  const clientPolicyService = {
    getReuseGraceSeconds: () => 10,
    isClientEnforced: () => false,
    isShareTokenAllowed: async () => false,
  }

  const service = new AuthRefreshSharedService(
    repo as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    authSessionService as never,
    {} as never,
    {} as never,
    {} as never,
    clientPolicyService as never,
    { emit: () => undefined } as never,
    new AuthPolicyService(),
  )

  return { service, updates, sessionRevs, clientTypeSessionRevs, sessions }
}

describe('applyNewLoginPolicy：reject', () => {
  it('同设备已有现役行 → 不撤销（40109 由 generateRefreshToken 的现役行判定抛出）', async () => {
    const same = row({ deviceId: 'dev-1', sessionId: 'aa' })
    const { service, updates } = makeService([same])

    await service.applyNewLoginPolicy(USER_ID, 'dev-1', policy(), EM)

    expect(updates).toEqual([])
  })

  it('allowConcurrent=false 且异设备有会话 → 40109', async () => {
    const other = row({ deviceId: 'dev-2', sessionId: 'bb' })
    const { service, updates } = makeService([other])

    await expect(
      service.applyNewLoginPolicy(USER_ID, 'dev-1', policy({ allowConcurrent: false }), EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDuplicateSignIn)
    expect(updates).toEqual([])
  })

  it('达到 maxSessions → 40109（不静默驱逐）', async () => {
    const rows = [
      row({ deviceId: 'dev-2', sessionId: 'bb' }),
      row({ deviceId: 'dev-3', sessionId: 'cc' }),
    ]
    const { service } = makeService(rows)

    await expect(
      service.applyNewLoginPolicy(USER_ID, 'dev-1', policy({ maxSessions: 2 }), EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDuplicateSignIn)
  })
})

describe('applyNewLoginPolicy：replace', () => {
  it('same_client 只撤同 realm 同端（含当前设备），不碰另一端', async () => {
    const web1 = row({ deviceId: 'dev-1', sessionId: 'aa', clientType: 'admin-web' })
    const web2 = row({ deviceId: 'dev-2', sessionId: 'bb', clientType: 'admin-web' })
    const mini = row({ deviceId: 'dev-1', sessionId: 'cc', clientType: 'miniapp' })
    const { service, updates, sessionRevs } = makeService([web1, web2, mini])

    await service.applyNewLoginPolicy(
      USER_ID,
      'dev-new',
      policy({ onNewLogin: 'replace', replaceScope: 'same_client' }),
      EM,
    )

    expect(updates).toEqual([
      [USER_ID, 'dev-1', true, EM, 'userKickOther', 'admin-web'],
      [USER_ID, 'dev-2', true, EM, 'userKickOther', 'admin-web'],
      [USER_ID, 'dev-new', true, EM, 'userKickOther', 'admin-web'],
    ])
    // 只清旧 sid；miniapp 的 cc 不在清理列表
    const cleanedSids = sessionRevs.map((args) => args[2])
    expect(cleanedSids).toEqual(expect.arrayContaining(['aa', 'bb']))
    expect(cleanedSids).not.toContain('cc')
  })

  it('all_clients 撤该用户全部端（clientType 不限定）', async () => {
    const web = row({ deviceId: 'dev-1', sessionId: 'aa', clientType: 'admin-web' })
    const mini = row({ deviceId: 'dev-2', sessionId: 'bb', clientType: 'miniapp' })
    const { service, updates } = makeService([web], [web, mini])

    await service.applyNewLoginPolicy(
      USER_ID,
      'dev-1',
      policy({ onNewLogin: 'replace', replaceScope: 'all_clients' }),
      EM,
    )

    expect(updates).toEqual([
      [USER_ID, 'dev-1', true, EM, 'userKickOther', undefined],
      [USER_ID, 'dev-2', true, EM, 'userKickOther', undefined],
    ])
  })
})

describe('applyNewLoginPolicy：legacy 会话清理按 clientType 精确（问题 2）', () => {
  it('legacy admin-web 行清理时同设备现役 miniapp 会话仍存活（不再整设备清）', async () => {
    const legacyWeb = row({ deviceId: 'dev-1', sessionId: null, clientType: 'admin-web' })
    const liveMini = row({ deviceId: 'dev-1', sessionId: 'cc', clientType: 'miniapp' })
    const { service, sessionRevs, clientTypeSessionRevs, sessions } = makeService(
      [legacyWeb],
      [legacyWeb, liveMini],
    )

    await service.applyNewLoginPolicy(
      USER_ID,
      'dev-new',
      policy({ onNewLogin: 'replace', replaceScope: 'same_client' }),
      EM,
    )

    // 不得落回整设备 `revokeSession(userId, deviceId)`
    expect(sessionRevs).toEqual([])
    expect(clientTypeSessionRevs).toEqual([[USER_ID, 'dev-1', 'admin-web']])
    // 行为断言：同设备另一端的会话键仍在
    expect(sessions.has('dev-1|cc')).toBe(true)
  })
})

describe('applyNewLoginPolicy：allow / maxSessions', () => {
  it('allow 同设备：旧会话让位（同设备仍只有一条现役行）', async () => {
    const same = row({ deviceId: 'dev-1', sessionId: 'aa' })
    const { service, updates, sessionRevs } = makeService([same])

    await service.applyNewLoginPolicy(
      USER_ID,
      'dev-1',
      policy({ onNewLogin: 'allow', clientType: 'admin-web' }),
      EM,
    )

    expect(updates).toEqual([[USER_ID, 'dev-1', true, EM, 'userKickOther', 'admin-web']])
    expect(sessionRevs).toEqual([[USER_ID, 'dev-1', 'aa']])
  })

  it('allow + maxSessions 溢出：撤最老的异设备会话', async () => {
    const old = row({ deviceId: 'dev-2', sessionId: 'bb' })
    const newer = row({ deviceId: 'dev-3', sessionId: 'cc' })
    const { service, updates } = makeService([old, newer])

    await service.applyNewLoginPolicy(
      USER_ID,
      'dev-1',
      policy({ onNewLogin: 'allow', maxSessions: 1 }),
      EM,
    )

    // 溢出 2 条：两个异设备都被撤（新的登录占一条）
    expect(updates).toEqual([
      [USER_ID, 'dev-2', true, EM, 'userKickOther', 'admin-web'],
      [USER_ID, 'dev-3', true, EM, 'userKickOther', 'admin-web'],
    ])
  })
})
