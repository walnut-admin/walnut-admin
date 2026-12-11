import type { EntityManager } from 'typeorm'
import type { AuthRefreshTokenEntity } from '../../entity/refresh-token.entity'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionRefreshTokenExpired,
  WalnutAdminExceptionRefreshTokenReuseDetected,
  WalnutAdminExceptionSessionAbsoluteExpired,
} from '@walnut-server/exceptions/business/auth'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { AuthRefreshSharedService } from '../refresh.shared.service'

/**
 * RT 重用检测、绝对上限、跨端混用拒绝。判定口径：
 * - 旧 jti（revoked + reason=rotate）在**宽限期外**重放 = reuse detection：
 * 撤销该设备全部会话 + 40124；宽限期内（并发刷新/多标签竞争）= 40102。
 * - `absolute_expires_at` 到点 → 40123（滑动 TTL 不能再续）。
 * - 请求声明的 clientType 与 RT 行不一致：强制开关开启 → 40121，关闭只观察。
 * MFA verify 链只持 AT —— `getNewAccessToken` /
 * `getTokenByJti` 通过可选的调用者 userId/deviceId 绑定 RT 行归属；不一致 40102 且
 * **不触发任何撤销副作用**；legacy `session_id IS NULL` 行不接受 MFA 轮换。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222'
const DEVICE_ID = 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SESSION_HEX = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SESSION_UUID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'

function codeOf(error: unknown): number | undefined {
  return (error as { getResponse?: () => { errCode?: number } })?.getResponse?.()?.errCode
}

function row(patch: Partial<AuthRefreshTokenEntity> = {}): AuthRefreshTokenEntity {
  return {
    id: 'rt-1',
    jti: 'jti-old',
    userId: USER_ID,
    deviceId: DEVICE_ID,
    encryptedToken: 'enc',
    expiredAt: new Date(Date.now() + 60_000),
    revoked: false,
    revokeReason: null,
    sessionId: SESSION_UUID,
    clientType: 'admin-web',
    realm: 'admin',
    absoluteExpiresAt: null,
    createdAt: new Date(),
    ...patch,
  }
}

function makeService(
  options: {
    record?: AuthRefreshTokenEntity | null
    successor?: AuthRefreshTokenEntity | null
    clientEnforced?: boolean
    realmEnforced?: boolean
    graceSeconds?: number
    shareToken?: boolean
    policyStatus?: boolean
  } = {},
) {
  const updates: unknown[][] = []
  const revocations: unknown[][] = []
  const saves: unknown[][] = []
  const creates: unknown[][] = []
  const emits: unknown[][] = []

  const repo = {
    findByJti: async () => options.record ?? null,
    findActiveByDeviceIdAndUserId: async () => options.successor ?? null,
    updateRevokedAndReason: async (...args: unknown[]) => {
      updates.push(args)
      return true
    },
    saveRefreshTokenDoc: async (document: AuthRefreshTokenEntity, data: object) => {
      saves.push([document, data])
      return Object.assign(document, data)
    },
    create: async (data: object) => {
      creates.push([data])
      return Object.assign(row(), data)
    },
  }
  const authSessionService = {
    revokeSession: async (...args: unknown[]) => {
      revocations.push(args)
    },
    touchAuthSessionTTL: async () => undefined,
  }
  const clientPolicyService = {
    getReuseGraceSeconds: () => options.graceSeconds ?? 10,
    isClientEnforced: () => options.clientEnforced === true,
    isRealmEnforced: () => options.realmEnforced === true,
    isShareTokenAllowed: async () => options.shareToken === true,
    resolve: async () => ({ status: options.policyStatus ?? true }),
    resolveAbsoluteTtlSeconds: async () => 3600,
  }
  const tokenService = {
    generateJTI: async () => 'jti-new',
    generateJwtRefreshToken: async () => 'rt',
    getRefreshTokenExpireSeconds: () => 3600,
    getJwtAccessTokenPayload: async () => ({
      roleIds: [],
      roleNames: [],
      roleMode: 'single',
      currentRole: 'root',
      currentRoleName: 'root',
      mfaSetup: false,
      realm: 'admin',
    }),
    generateJwtAccessToken: async () => 'new-at',
  }
  const sysUserSharedService = {
    getUserWithPopulatedRoles: async (user: unknown) => user,
    checkUserAndRoleStatus: async () => undefined,
  }

  const service = new AuthRefreshSharedService(
    repo as never,
    { getUserDeviceTrusted: async () => true } as never,
    tokenService as never,
    { findUserByUserId: async () => ({ userId: USER_ID }) } as never,
    sysUserSharedService as never,
    { encrypt: () => 'enc', decrypt: (v: string) => v } as never,
    authSessionService as never,
    { getSysDeviceCache: async () => ({ banned: false, locked: false }) } as never,
    {} as never,
    { getVersion: async () => 0, setLiveSnapshot: async () => undefined } as never,
    clientPolicyService as never,
    { emit: (...args: unknown[]) => emits.push(args) } as never,
  )

  return { service, updates, revocations, saves, creates, emits }
}

describe('authRefreshSharedService.getTokenByJti：P1-6 重用检测', () => {
  it('轮换旧 jti 在宽限期外重放 → 撤销该设备全部会话 + 40124 + 指标日志', async () => {
    const { service, updates, revocations } = makeService({
      record: row({
        revoked: true,
        revokeReason: 'rotate',
        createdAt: new Date(Date.now() - 60_000),
      }),
      successor: row({ jti: 'jti-new', createdAt: new Date(Date.now() - 30_000) }),
    })

    try {
      await service.getTokenByJti('jti-old')
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionRefreshTokenReuseDetected)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED)
    }

    expect(updates).toEqual([[USER_ID, DEVICE_ID, true, undefined, 'userKickOther']])
    expect(revocations).toEqual([[USER_ID, DEVICE_ID]])
  })

  it('轮换旧 jti 在宽限期内（并发刷新/多标签竞争）→ 40102，不撤销其他会话', async () => {
    const { service, updates, revocations } = makeService({
      record: row({ revoked: true, revokeReason: 'rotate' }),
      successor: row({ jti: 'jti-new', createdAt: new Date() }),
    })

    await expect(service.getTokenByJti('jti-old')).rejects.toBeInstanceOf(
      WalnutAdminExceptionRefreshTokenExpired,
    )
    expect(updates).toEqual([])
    expect(revocations).toEqual([])
  })

  it('非轮换撤销（登出/踢人）→ 40102', async () => {
    const { service, updates } = makeService({
      record: row({ revoked: true, revokeReason: 'userKickOther' }),
      successor: row({ createdAt: new Date(Date.now() - 60_000) }),
    })

    await expect(service.getTokenByJti('jti-old')).rejects.toBeInstanceOf(
      WalnutAdminExceptionRefreshTokenExpired,
    )
    expect(updates).toEqual([])
  })

  it('查无 jti → 40102', async () => {
    const { service } = makeService({ record: null })
    await expect(service.getTokenByJti('missing')).rejects.toBeInstanceOf(
      WalnutAdminExceptionRefreshTokenExpired,
    )
  })

  it('绝对上限到点 → 撤销该设备 RT + 删会话 + 40123', async () => {
    const { service, updates, revocations } = makeService({
      record: row({ absoluteExpiresAt: new Date(Date.now() - 1_000) }),
    })

    try {
      await service.getTokenByJti('jti-old')
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionSessionAbsoluteExpired)
      expect(codeOf(error)).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
      )
    }

    // 只撤该行所属端，并按 sid 精确删会话（不连带同设备另一端）
    expect(updates).toEqual([[USER_ID, DEVICE_ID, true, undefined, 'versionUpgrade', 'admin-web']])
    expect(revocations).toEqual([[USER_ID, DEVICE_ID, SESSION_UUID]])
  })
})

describe('authRefreshSharedService.getTokenByJti：RT-01 调用者绑定', () => {
  it('a 的 AT 指向 B 的轮换旧 jti → 40102，且不触发 reuse 撤销', async () => {
    const { service, updates, revocations } = makeService({
      record: row({
        userId: OTHER_USER_ID,
        revoked: true,
        revokeReason: 'rotate',
        createdAt: new Date(Date.now() - 60_000),
      }),
      successor: row({
        userId: OTHER_USER_ID,
        jti: 'jti-new',
        createdAt: new Date(Date.now() - 30_000),
      }),
    })

    try {
      await service.getTokenByJti('jti-old', { userId: USER_ID, deviceId: DEVICE_ID })
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionRefreshTokenExpired)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED)
    }

    expect(updates).toEqual([])
    expect(revocations).toEqual([])
  })

  it('a 的 AT 指向 B 的已绝对过期行 → 40102，且不撤销 B 的 RT/会话', async () => {
    const { service, updates, revocations } = makeService({
      record: row({ userId: OTHER_USER_ID, absoluteExpiresAt: new Date(Date.now() - 1_000) }),
    })

    await expect(
      service.getTokenByJti('jti-old', { userId: USER_ID, deviceId: DEVICE_ID }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRefreshTokenExpired)
    expect(updates).toEqual([])
    expect(revocations).toEqual([])
  })

  it('同用户同设备的调用者 → 仍按 reuse 语义处理（回归：绑定不改变正常撤销）', async () => {
    const { service, updates, revocations } = makeService({
      record: row({
        revoked: true,
        revokeReason: 'rotate',
        createdAt: new Date(Date.now() - 60_000),
      }),
      successor: row({ jti: 'jti-new', createdAt: new Date(Date.now() - 30_000) }),
    })

    await expect(
      service.getTokenByJti('jti-old', { userId: USER_ID, deviceId: DEVICE_ID }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRefreshTokenReuseDetected)
    expect(updates).toHaveLength(1)
    expect(revocations).toHaveLength(1)
  })
})

describe('authRefreshSharedService.getNewAccessToken：P1-2 跨端混用 / P1-6 绝对上限', () => {
  it('请求声明 clientType 与 RT 行不一致 + AUTH_CLIENT_ENFORCE → 40121', async () => {
    const { service } = makeService({
      record: row({ clientType: 'admin-web' }),
      clientEnforced: true,
    })

    const em = {} as EntityManager

    try {
      await service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, em, {
        clientType: 'miniapp',
      })
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionClientMismatch)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH)
    }
  })

  it('观察模式（默认）：声明不一致只告警，继续走后续校验', async () => {
    const { service } = makeService({
      record: row({ clientType: 'admin-web', absoluteExpiresAt: new Date(0) }),
      clientEnforced: false,
    })

    // 绝对上限已过 → 走到 40123，证明 client mismatch 没提前拦截
    await expect(
      service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager, {
        clientType: 'miniapp',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionAbsoluteExpired)
  })

  it('事务内遇到已撤销轮换旧行（宽限期内）→ 40102（不由事务内补写撤销）', async () => {
    const { service, updates } = makeService({
      record: row({ revoked: true, revokeReason: 'rotate' }),
      successor: row({ createdAt: new Date() }),
    })

    await expect(
      service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRefreshTokenExpired)
    expect(updates).toEqual([])
  })
})

/**
 * `AUTH_REALM_ENFORCE` 不能只在登录入口生效：观察期可能落下 `realm=admin` +
 * `client_type=miniapp` 的跨域会话；开关打开后这类旧 RT 行必须不能再续 AT。
 */
describe('authRefreshSharedService.getNewAccessToken：AUTH_REALM_ENFORCE', () => {
  const crossRealmRow = row({ realm: 'admin', clientType: 'miniapp' })

  it('强制模式：行 realm 与 client_type 推导 realm 不一致 → 40121，不轮换', async () => {
    const { service, saves, creates } = makeService({
      record: crossRealmRow,
      realmEnforced: true,
    })

    try {
      await service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager)
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionClientMismatch)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH)
    }

    expect(saves).toEqual([])
    expect(creates).toEqual([])
  })

  it('观察模式（默认）：跨域旧行只告警，轮换照常并透出行 client_type', async () => {
    const { service, creates } = makeService({
      record: crossRealmRow,
      realmEnforced: false,
    })

    await expect(
      service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager),
    ).resolves.toEqual({ accessToken: 'new-at', jti: 'jti-new', clientType: 'miniapp' })

    expect(creates[0]?.[0]).toMatchObject({ clientType: 'miniapp', realm: 'admin' })
  })
})

describe('authRefreshSharedService.getNewAccessToken：RT-01 MFA 调用者绑定', () => {
  it('a 的 AT + B 的 jti → 40102，不签发且 B 行/会话不被撤销', async () => {
    const { service, updates, revocations, saves, creates, emits } = makeService({
      record: row({
        userId: OTHER_USER_ID,
        revoked: true,
        revokeReason: 'rotate',
        createdAt: new Date(Date.now() - 60_000),
      }),
      successor: row({
        userId: OTHER_USER_ID,
        jti: 'jti-new',
        createdAt: new Date(Date.now() - 30_000),
      }),
    })

    try {
      await service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager, {
        userId: USER_ID,
      })
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionRefreshTokenExpired)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED)
    }

    // 不能走 reuse 分支（40124）—— 更不能有撤销 / 轮换写腿 / 审计事件
    expect(updates).toEqual([])
    expect(revocations).toEqual([])
    expect(saves).toEqual([])
    expect(creates).toEqual([])
    expect(emits).toEqual([])
  })

  it('a 的 AT + B 的已绝对过期行 → 40102，且不通过预检撤销 B 的 RT/会话', async () => {
    const { service, updates, revocations } = makeService({
      record: row({ userId: OTHER_USER_ID, absoluteExpiresAt: new Date(Date.now() - 1_000) }),
    })

    await expect(
      service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager, {
        userId: USER_ID,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRefreshTokenExpired)
    expect(updates).toEqual([])
    expect(revocations).toEqual([])
  })

  it('legacy session_id NULL 的 RT 行不接受 MFA 轮换 → 40101（先 refresh 回填 sid）', async () => {
    const { service, saves, creates } = makeService({ record: row({ sessionId: null }) })

    try {
      await service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager, {
        userId: USER_ID,
      })
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED)
    }

    expect(saves).toEqual([])
    expect(creates).toEqual([])
  })

  it('同用户同设备的正常 MFA 轮换仍通过（RT-01 回归）', async () => {
    const { service, saves, creates } = makeService({ record: row() })

    await expect(
      service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager, {
        userId: USER_ID,
      }),
    ).resolves.toEqual({ accessToken: 'new-at', jti: 'jti-new', clientType: 'admin-web' })

    expect(saves[0]?.[1]).toMatchObject({
      revoked: true,
      revokeReason: 'rotate',
      sessionId: SESSION_UUID,
    })
    expect(creates[0]?.[0]).toMatchObject({
      jti: 'jti-new',
      userId: USER_ID,
      deviceId: DEVICE_ID,
      sessionId: SESSION_HEX,
    })
  })

  it('refresh 链不传 userId：legacy 行仍可轮换并由 updateRefreshToken 回填 sid（回归）', async () => {
    const { service, saves } = makeService({ record: row({ sessionId: null }) })

    await expect(
      service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager),
    ).resolves.toEqual({ accessToken: 'new-at', jti: 'jti-new', clientType: 'admin-web' })

    expect(saves[0]?.[1]).toMatchObject({ revoked: true, sessionId: SESSION_HEX })
  })
})

describe('authRefreshSharedService.getNewAccessToken：P1 端策略停用', () => {
  it('policy.status=false → 40122（旧 RT 不能刷到绝对上限）', async () => {
    const { service } = makeService({ record: row({ clientType: 'miniapp' }), policyStatus: false })

    try {
      await service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager)
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)
    }
  })
})
