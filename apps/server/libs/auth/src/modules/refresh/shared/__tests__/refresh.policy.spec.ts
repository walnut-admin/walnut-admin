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
    legacySessionCleanupPending: false,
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
    allowedLoginChannels: [],
    requireMfaSetup: true,
    status: true,
    ...patch,
  }
}

function makeService(active: AuthRefreshTokenEntity[], all: AuthRefreshTokenEntity[] = active) {
  const updates: unknown[][] = []
  const calls: Array<{ method: string; args: unknown[] }> = []
  const repo = {
    lockUserSessionScope: async (...args: unknown[]) => {
      calls.push({ method: 'lockUserSessionScope', args })
    },
    // 真实仓储按 clientType 过滤（同设备多端时 policy 只处理本端）
    findActiveByUserIdAndClientType: async (...args: unknown[]) => {
      calls.push({ method: 'findActiveByUserIdAndClientType', args })
      const clientType = args[1] as string
      return active.filter((item) => item.clientType === clientType)
    },
    findAllRTForUser: async (...args: unknown[]) => {
      calls.push({ method: 'findAllRTForUser', args })
      return all
    },
    updateRevokedAndReason: async (...args: unknown[]) => {
      calls.push({ method: 'updateRevokedAndReason', args })
      updates.push(args)
      return true
    },
  }
  const sessionRevs: unknown[][] = []
  const clientTypeSessionRevs: unknown[][] = []
  const excludedSessionRevs: unknown[][] = []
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
    revokeSessionExcluding: async (...args: unknown[]) => {
      excludedSessionRevs.push(args)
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

  return {
    service,
    updates,
    calls,
    sessionRevs,
    clientTypeSessionRevs,
    excludedSessionRevs,
    sessions,
  }
}

describe('applyNewLoginPolicy：reject', () => {
  it('事务内先取用户级会话锁，再读现役行（与 refresh 轮换串行化）', async () => {
    const same = row({ deviceId: 'dev-1', sessionId: 'aa' })
    const { service, calls } = makeService([same])

    await service.applyNewLoginPolicy(USER_ID, 'dev-1', policy(), EM)

    expect(calls.map((call) => call.method)).toEqual([
      'lockUserSessionScope',
      'findActiveByUserIdAndClientType',
    ])
    expect(calls[0]?.args).toEqual([USER_ID, EM])
  })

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

describe('applyNewLoginPolicy：legacy 会话清理按 clientType 精确', () => {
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

  it('allow + maxSessions=2：同设备旧行不占新名额，不误驱逐异设备', async () => {
    const same = row({ deviceId: 'dev-1', sessionId: 'aa' })
    const other = row({ deviceId: 'dev-2', sessionId: 'bb' })
    const { service, updates, sessionRevs } = makeService([same, other])

    await service.applyNewLoginPolicy(
      USER_ID,
      'dev-1',
      policy({ onNewLogin: 'allow', maxSessions: 2 }),
      EM,
    )

    // 新会话占 1 + 异设备 1 = 2 ≤ maxSessions；只应撤本设备旧行
    expect(updates).toEqual([[USER_ID, 'dev-1', true, EM, 'userKickOther', 'admin-web']])
    expect(sessionRevs).toEqual([[USER_ID, 'dev-1', 'aa']])
  })

  it('allow + allowConcurrent=false 且异设备有会话：拒绝且先于同设备撤销副作用', async () => {
    const same = row({ deviceId: 'dev-1', sessionId: 'aa' })
    const other = row({ deviceId: 'dev-2', sessionId: 'bb' })
    const { service, updates, sessionRevs } = makeService([same, other])

    await expect(
      service.applyNewLoginPolicy(
        USER_ID,
        'dev-1',
        policy({ onNewLogin: 'allow', allowConcurrent: false, maxSessions: 5 }),
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDuplicateSignIn)

    // 校验失败必须发生在任何撤销 / 清理副作用之前
    expect(updates).toEqual([])
    expect(sessionRevs).toEqual([])
  })

  it('allow + 非法 maxSessions（0）：拒绝且无任何副作用', async () => {
    const same = row({ deviceId: 'dev-1', sessionId: 'aa' })
    const { service, updates, sessionRevs } = makeService([same])

    await expect(
      service.applyNewLoginPolicy(
        USER_ID,
        'dev-1',
        policy({ onNewLogin: 'allow', maxSessions: 0 }),
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDuplicateSignIn)

    expect(updates).toEqual([])
    expect(sessionRevs).toEqual([])
  })
})

describe('revokeRTForUser：会话清理所有权', () => {
  it('事务内先取用户级会话锁，再读行并撤销（与 refresh 轮换串行化）', async () => {
    const web = row({ deviceId: 'dev-1', sessionId: 'aa' })
    const { service, calls } = makeService([web])

    await service.revokeRTForUser(USER_ID, EM, 'updatePass')

    expect(calls.map((call) => call.method)).toEqual([
      'lockUserSessionScope',
      'findAllRTForUser',
      'updateRevokedAndReason',
    ])
    expect(calls[0]?.args).toEqual([USER_ID, EM])
  })

  it('默认路径：撤销 RT 并在提交后清理一次该用户全部会话', async () => {
    const web = row({ deviceId: 'dev-1', sessionId: 'aa' })
    const { service, updates, sessionRevs } = makeService([web])

    await service.revokeRTForUser(USER_ID, EM, 'updatePass')

    expect(updates).toEqual([[USER_ID, 'dev-1', true, EM, 'updatePass']])
    expect(sessionRevs).toEqual([[USER_ID]])
  })

  it('skipSessionCleanup=true：只撤销 RT，不自行注册会话清理（调用方单一 owner）', async () => {
    const web = row({ deviceId: 'dev-1', sessionId: 'aa' })
    const { service, updates, sessionRevs, excludedSessionRevs } = makeService([web])

    await service.revokeRTForUser(USER_ID, EM, 'updatePhoneNumber', {
      skipSessionCleanup: true,
      preserveSessionIds: new Set(['new-sid']),
    })

    expect(updates).toEqual([[USER_ID, 'dev-1', true, EM, 'updatePhoneNumber']])
    expect(sessionRevs).toEqual([])
    expect(excludedSessionRevs).toEqual([])
  })

  it('默认路径传 preserveSessionIds：提交后按排除集合清理一次', async () => {
    const web = row({ deviceId: 'dev-1', sessionId: 'aa' })
    const { service, sessionRevs, excludedSessionRevs } = makeService([web])
    const preserve = new Set(['new-sid'])

    await service.revokeRTForUser(USER_ID, EM, 'updatePhoneNumber', {
      preserveSessionIds: preserve,
    })

    expect(sessionRevs).toEqual([])
    expect(excludedSessionRevs).toEqual([[USER_ID, preserve]])
  })
})
