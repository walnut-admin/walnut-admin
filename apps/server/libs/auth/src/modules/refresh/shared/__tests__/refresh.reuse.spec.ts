import type { EntityManager } from 'typeorm'
import type { AuthRefreshTokenEntity } from '../../entity/refresh-token.entity'
import { Buffer } from 'node:buffer'
import { Logger } from '@nestjs/common'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionRefreshTokenExpired,
  WalnutAdminExceptionRefreshTokenReuseDetected,
  WalnutAdminExceptionSessionAbsoluteExpired,
} from '@walnut-server/exceptions/business/auth'
import { AUTH_METRIC_NAMES, AuthMetricsService, MetricsService } from '@walnut-server/observability'
import { WALNUT_ADMIN_AT_ROLE_FLAGS } from '@walnut-server/token'
import {
  ClientType,
  createDefaultClientPolicy,
  WalnutAdminConstAppResponseCode,
} from '@walnut/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthPolicyService } from '../../../admission/auth-policy.service'
import { digestLogIdentifier } from '../../../shared/log-privacy'
import { AuthRefreshSharedService } from '../refresh.shared.service'

/**
 * RT 重用检测、绝对上限、跨端混用拒绝。判定口径：
 * - 旧 jti（revoked + reason=rotate）在**宽限期外**重放 = reuse detection：
 * 撤销该设备全部会话 + 40124；宽限期内（并发刷新/多标签竞争）= 40102。
 * - `absolute_expires_at` 到点 → 40123（滑动 TTL 不能再续）。
 * - 请求声明的 clientType 与 RT 行不一致：K6 起一律 40121（share_token 是唯一放行腿）。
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
    legacySessionCleanupPending: false,
    revokeReason: null,
    sessionId: SESSION_UUID,
    clientType: 'admin-web',
    absoluteExpiresAt: null,
    createdAt: new Date(),
    ...patch,
  }
}

function makeService(
  options: {
    record?: AuthRefreshTokenEntity | null
    successor?: AuthRefreshTokenEntity | null
    graceSeconds?: number
    shareToken?: boolean
    policyStatus?: boolean
    policyReadFailed?: boolean
    policyRequireCap?: boolean
    policyRequireMfa?: boolean
    policyRequireMfaSetup?: boolean
    /** token payload 携带的角色 require_mfa 事实（缺省 false） */
    roleRequiresMfa?: boolean
    activeRows?: AuthRefreshTokenEntity[]
    metrics?: AuthMetricsService
    /** undefined = 默认与 record 的 clientType 匹配；null = 会话键缺失 */
    sessionRecord?: { clientType?: string } | null
    /** Redis 读失败（探测三态里的 error） */
    sessionReadError?: boolean
  } = {},
) {
  const updates: unknown[][] = []
  const revocations: unknown[][] = []
  const byClientTypeRevocations: unknown[][] = []
  const saves: unknown[][] = []
  const creates: unknown[][] = []
  const emits: unknown[][] = []
  const calls: Array<{ method: string; args: unknown[] }> = []

  const repo = {
    lockUserSessionScope: async (...args: unknown[]) => {
      calls.push({ method: 'lockUserSessionScope', args })
    },
    findByJti: async (...args: unknown[]) => {
      calls.push({ method: 'findByJti', args })
      return options.record ?? null
    },
    findActiveByDeviceIdAndUserId: async (...args: unknown[]) => {
      calls.push({ method: 'findActiveByDeviceIdAndUserId', args })
      return options.successor ?? null
    },
    findActiveByUserIdAndClientType: async (...args: unknown[]) => {
      calls.push({ method: 'findActiveByUserIdAndClientType', args })
      return options.activeRows ?? []
    },
    updateRevokedAndReason: async (...args: unknown[]) => {
      calls.push({ method: 'updateRevokedAndReason', args })
      updates.push(args)
      return true
    },
    saveRefreshTokenDoc: async (
      document: AuthRefreshTokenEntity,
      data: object,
      ...args: unknown[]
    ) => {
      calls.push({ method: 'saveRefreshTokenDoc', args: [document, data, ...args] })
      saves.push([document, data])
      return Object.assign(document, data)
    },
    create: async (data: object, ...args: unknown[]) => {
      calls.push({ method: 'create', args: [data, ...args] })
      creates.push([data])
      return Object.assign(row(), data)
    },
  }
  const authSessionService = {
    revokeSession: async (...args: unknown[]) => {
      revocations.push(args)
    },
    revokeSessionByClientType: async (...args: unknown[]) => {
      byClientTypeRevocations.push(args)
    },
    touchAuthSessionTTL: async () => undefined,
    getAuthSessionRecord: async () => {
      if (options.sessionReadError === true) {
        return null
      }
      if (options.sessionRecord !== undefined) {
        return options.sessionRecord
      }
      return {
        clientType: options.record?.clientType ?? 'admin-web',
        authSessionKeyHash: Buffer.alloc(0),
      }
    },
    getAuthSessionRecordOrError: async () => {
      if (options.sessionReadError === true) {
        return 'error'
      }
      if (options.sessionRecord !== undefined) {
        return options.sessionRecord
      }
      return {
        clientType: options.record?.clientType ?? 'admin-web',
        authSessionKeyHash: Buffer.alloc(0),
      }
    },
  }
  const clientPolicyService = {
    getReuseGraceSeconds: () => options.graceSeconds ?? 10,
    isShareTokenAllowed: async () => {
      calls.push({ method: 'isShareTokenAllowed', args: [] })
      return options.shareToken === true
    },
    resolveWithMeta: async () => ({
      policy: {
        ...createDefaultClientPolicy(options.record?.clientType ?? ClientType.ADMIN_WEB),
        status: options.policyStatus ?? true,
        requireCap: options.policyRequireCap ?? false,
        requireMfa: options.policyRequireMfa ?? false,
        requireMfaSetup: options.policyRequireMfaSetup ?? false,
      },
      readFailed: options.policyReadFailed ?? false,
      source: 'default' as const,
      version: 0,
    }),
    resolveAbsoluteTtlSeconds: async () => 3600,
  }
  const accessTokenPayloads: Array<Record<string, unknown>> = []
  const tokenService = {
    generateJTI: async () => 'jti-new',
    generateJwtRefreshToken: async () => 'rt',
    getRefreshTokenExpireSeconds: () => 3600,
    getJwtAccessTokenPayload: async () => {
      const payload = {
        roleIds: [],
        roleNames: [],
        roleMode: 'single' as const,
        currentRole: 'root',
        currentRoleName: 'root',
        mfaSetup: false,
      }
      Object.defineProperty(payload, WALNUT_ADMIN_AT_ROLE_FLAGS, {
        value: { requiresMfa: options.roleRequiresMfa === true, hasSuper: false },
        enumerable: true,
        configurable: true,
      })
      return payload
    },
    generateJwtAccessToken: async (payload: Record<string, unknown>) => {
      accessTokenPayloads.push(payload)
      return 'new-at'
    },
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
    new AuthPolicyService(undefined, clientPolicyService as never),
    options.metrics,
  )

  return {
    service,
    updates,
    revocations,
    byClientTypeRevocations,
    saves,
    creates,
    emits,
    calls,
    accessTokenPayloads,
  }
}

describe('authRefreshSharedService.getTokenByJti：重用检测', () => {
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

    expect(updates).toEqual([
      [USER_ID, DEVICE_ID, true, undefined, 'userKickOther', 'admin-web', SESSION_UUID],
    ])
    expect(revocations).toEqual([[USER_ID, DEVICE_ID, SESSION_UUID]])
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

describe('authRefreshSharedService.getNewAccessToken：事务内用户级会话锁', () => {
  it('先取用户级会话锁，再锁定读旧行并执行 revoke-and-insert', async () => {
    const em = {} as EntityManager
    const { service, calls } = makeService({ record: row() })

    await expect(
      service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, em),
    ).resolves.toMatchObject({ jti: 'jti-new' })

    expect(calls.map((call) => call.method)).toEqual([
      'findByJti',
      'lockUserSessionScope',
      'findByJti',
      'saveRefreshTokenDoc',
      'create',
    ])
    expect(calls[1]?.args).toEqual([USER_ID, em])
    // 第二次 findByJti 是事务内悲观锁读
    expect(calls[2]?.args).toEqual(['jti-old', em, { lock: true }])
  })
})

describe('authRefreshSharedService.getNewAccessToken：跨端混用 / 绝对上限', () => {
  it('请求声明 clientType 与 RT 行不一致 → 40121（无条件）', async () => {
    const { service } = makeService({
      record: row({ clientType: 'admin-web' }),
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

describe('authRefreshSharedService.getNewAccessToken：mfaSetupRequired 与角色 require_mfa 同口径', () => {
  it('角色 require_mfa=true、端策略 false → 刷新后的 AT 仍 mfaSetupRequired=true', async () => {
    const { service, accessTokenPayloads } = makeService({
      record: row(),
      roleRequiresMfa: true,
      policyRequireMfa: false,
      policyRequireMfaSetup: false,
    })

    await service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager)

    expect(accessTokenPayloads.at(-1)?.mfaSetupRequired).toBe(true)
  })

  it('角色与端策略均不要求 MFA → 刷新后的 AT mfaSetupRequired=false', async () => {
    const { service, accessTokenPayloads } = makeService({
      record: row(),
      roleRequiresMfa: false,
      policyRequireMfa: false,
      policyRequireMfaSetup: false,
    })

    await service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager)

    expect(accessTokenPayloads.at(-1)?.mfaSetupRequired).toBe(false)
  })
})

/**
 * 行 clientType 合法性：非法 / 未知载体一律 40121 且不轮换。
 */
describe('authRefreshSharedService.getNewAccessToken：行 clientType 合法性', () => {
  it('四端合法 clientType → 轮换成功', async () => {
    for (const clientType of ['admin-web', 'admin-desktop', 'miniapp', 'mobile-app'] as const) {
      const { service, saves, creates } = makeService({ record: row({ clientType }) })

      const result = await service.getNewAccessToken(
        'jti-old',
        DEVICE_ID,
        SESSION_HEX,
        {} as EntityManager,
      )

      expect(result).toMatchObject({ jti: 'jti-new', clientType })
      expect(saves).toHaveLength(1)
      expect(creates).toHaveLength(1)
      expect(creates[0]?.[0]).toMatchObject({ clientType })
    }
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

describe('authRefreshSharedService.getNewAccessToken：端策略停用', () => {
  it('policy.status=false → 40122（旧 RT 不能刷到绝对上限）', async () => {
    const { service } = makeService({
      record: row({ clientType: 'miniapp' }),
      policyStatus: false,
    })

    try {
      await service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager)
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)
    }
  })

  it('miniapp 行 require_cap=true（cap-wx 标准 CAP）→ 继续轮换', async () => {
    const { service, saves, creates } = makeService({
      record: row({ clientType: 'miniapp' }),
      policyRequireCap: true,
    })

    await expect(
      service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager),
    ).resolves.toMatchObject({ jti: 'jti-new', clientType: 'miniapp' })

    expect(saves).toHaveLength(1)
    expect(creates).toHaveLength(1)
  })

  it.each(['admin-desktop', 'mobile-app'] as const)(
    '%s 行 require_cap=true（标准 cap.js）→ 继续轮换',
    async (clientType) => {
      const { service, saves, creates } = makeService({
        record: row({ clientType }),
        policyRequireCap: true,
      })

      await expect(
        service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager),
      ).resolves.toMatchObject({ jti: 'jti-new', clientType })

      expect(saves).toHaveLength(1)
      expect(creates).toHaveLength(1)
    },
  )

  it('admin-web 行 require_cap=true → 继续轮换（浏览器有 CAP 通道）', async () => {
    const { service, saves, creates } = makeService({
      record: row({ clientType: 'admin-web' }),
      policyRequireCap: true,
    })

    await expect(
      service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager),
    ).resolves.toEqual({ accessToken: 'new-at', jti: 'jti-new', clientType: 'admin-web' })

    expect(saves).toHaveLength(1)
    expect(creates).toHaveLength(1)
  })
})

describe('authRefreshSharedService.getNewAccessToken：端策略读失败 fail-closed', () => {
  it('readFailed=true → 40122，不回落默认 status=true，不轮换 / 不撤销 / 不建新行', async () => {
    const { service, updates, saves, creates } = makeService({
      record: row(),
      policyReadFailed: true,
      policyStatus: true,
    })

    try {
      await service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager)
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)
    }

    expect(updates).toEqual([])
    expect(saves).toEqual([])
    expect(creates).toEqual([])
  })

  it('请求 clientType 与行不一致 + readFailed=true → 40122（不是 40121），shareToken 读腿不参与', async () => {
    const { service, saves, creates, calls } = makeService({
      record: row({ clientType: 'admin-web' }),
      shareToken: true,
      policyReadFailed: true,
    })

    try {
      await service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager, {
        clientType: 'admin-desktop',
      })
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)
    }

    expect(calls.some((call) => call.method === 'isShareTokenAllowed')).toBe(false)
    expect(saves).toEqual([])
    expect(creates).toEqual([])
  })
})

/**
 * 墓碑语义（6）：撤销原因必须能从 40102 的 `meta.revokeReason` 区分
 * （replace / kick / 设备封禁 / 改密），否则客户端无法区分「过期」与「被顶/被踢」。
 */
describe('authRefreshSharedService：墓碑语义（40102 + meta.revokeReason）', () => {
  function metaOf(error: unknown): unknown {
    return (error as { getResponse?: () => { meta?: unknown } })?.getResponse?.()?.meta
  }

  it('replace / kick 撤销后刷新旧 jti → 40102 且 meta.revokeReason 回显撤销原因', async () => {
    const { service } = makeService({
      record: row({ revoked: true, revokeReason: 'userKickOther' }),
    })

    try {
      await service.getTokenByJti('jti-old')
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionRefreshTokenExpired)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED)
      expect(metaOf(error)).toEqual({ revokeReason: 'userKickOther' })
    }
  })

  it('设备封禁 / 改密等其它原因同样回显（不被统一成 null）', async () => {
    const { service } = makeService({
      record: row({ revoked: true, revokeReason: 'updatePass' }),
    })

    await expect(service.getTokenByJti('jti-old')).rejects.toSatisfy((error: unknown) => {
      expect(metaOf(error)).toEqual({ revokeReason: 'updatePass' })
      return true
    })
  })

  it('宽限期内并发竞争（rotate）→ 40102 且 meta.revokeReason=rotate', async () => {
    const { service } = makeService({
      record: row({ revoked: true, revokeReason: 'rotate' }),
      successor: row({ jti: 'jti-new', createdAt: new Date() }),
    })

    await expect(service.getTokenByJti('jti-old')).rejects.toSatisfy((error: unknown) => {
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED)
      expect(metaOf(error)).toEqual({ revokeReason: 'rotate' })
      return true
    })
  })
})

/**
 * 1：reuse detection 的撤销范围必须是「重放的那一端 + 那个会话」，不能把
 * 同设备另一 clientType 的现役行/会话一起踢掉。用状态化的 fake 仓储验证真实语义
 * （行被置撤销 + 对应会话键被删），同时用精确 args 钉住调用形状。
 */
describe('authRefreshSharedService：reuse detection 撤销范围跨端', () => {
  const OTHER_SESSION_UUID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'

  interface IRigRow {
    jti: string
    userId: string
    deviceId: string
    clientType: 'admin-web' | 'miniapp'
    sessionId: string | null
    revoked: boolean
    revokeReason: string | null
    createdAt: Date
  }

  function statefulRig(rows: IRigRow[], sessions: Map<string, string>) {
    const updateCalls: unknown[][] = []
    const revokeCalls: unknown[][] = []
    const clientTypeRevokeCalls: unknown[][] = []

    const matches = (target: IRigRow, deviceId: string, clientType?: string, sessionId?: string) =>
      target.deviceId === deviceId &&
      (clientType === undefined || target.clientType === clientType) &&
      (sessionId === undefined || target.sessionId === sessionId)

    const repo = {
      lockUserSessionScope: async () => undefined,
      findByJti: async (jti: string) => rows.find((item) => item.jti === jti) ?? null,
      findActiveByDeviceIdAndUserId: async (
        deviceId: string,
        _userId: string,
        _em?: unknown,
        _options?: unknown,
        clientType?: string,
      ) => rows.find((item) => !item.revoked && matches(item, deviceId, clientType)) ?? null,
      updateRevokedAndReason: async (
        _userId: string,
        deviceId: string,
        revoked: boolean,
        _em?: unknown,
        reason?: string,
        clientType?: string,
        sessionId?: string,
      ) => {
        updateCalls.push([_userId, deviceId, revoked, _em, reason, clientType, sessionId])
        for (const item of rows) {
          if (!item.revoked && matches(item, deviceId, clientType, sessionId)) {
            item.revoked = revoked
            item.revokeReason = reason ?? item.revokeReason
          }
        }
        return true
      },
    }
    const authSessionService = {
      revokeSession: async (_userId: string, deviceId?: string, sessionId?: string) => {
        revokeCalls.push([_userId, deviceId, sessionId])
        for (const [key, clientType] of sessions) {
          const [device] = key.split('|')
          if (deviceId !== undefined && device !== deviceId) continue
          if (sessionId !== undefined && !key.endsWith(`|${sessionId}`)) continue
          sessions.delete(key)
          void clientType
        }
      },
      revokeSessionByClientType: async (_userId: string, deviceId: string, clientType: string) => {
        clientTypeRevokeCalls.push([_userId, deviceId, clientType])
        for (const [key, type] of sessions) {
          const [device, sid] = key.split('|')
          if (device !== deviceId || type !== clientType) continue
          sessions.delete(key)
          void sid
        }
      },
      touchAuthSessionTTL: async () => undefined,
    }

    const service = new AuthRefreshSharedService(
      repo as never,
      { getUserDeviceTrusted: async () => true } as never,
      {
        generateJTI: async () => 'jti-new',
        generateJwtRefreshToken: async () => 'rt',
        getRefreshTokenExpireSeconds: () => 3600,
      } as never,
      { findUserByUserId: async () => ({ userId: USER_ID }) } as never,
      {
        getUserWithPopulatedRoles: async (user: unknown) => user,
        checkUserAndRoleStatus: async () => undefined,
      } as never,
      { encrypt: () => 'enc', decrypt: (value: string) => value } as never,
      authSessionService as never,
      { getSysDeviceCache: async () => ({ banned: false, locked: false }) } as never,
      {} as never,
      { getVersion: async () => 0, setLiveSnapshot: async () => undefined } as never,
      {
        getReuseGraceSeconds: () => 10,
        isShareTokenAllowed: async () => false,
        resolveWithMeta: async () => ({
          policy: { status: true },
          readFailed: false,
          source: 'default' as const,
          version: 0,
        }),
        resolveAbsoluteTtlSeconds: async () => 3600,
      } as never,
      { emit: () => undefined } as never,
      new AuthPolicyService(),
    )

    return { service, rows, sessions, updateCalls, revokeCalls, clientTypeRevokeCalls }
  }

  function makeStatefulRig(replaySessionId: string | null = SESSION_UUID) {
    const rows: IRigRow[] = [
      // 同设备并存的 admin-web 现役会话
      {
        jti: 'jti-web-active',
        userId: USER_ID,
        deviceId: DEVICE_ID,
        clientType: 'admin-web',
        sessionId: SESSION_UUID,
        revoked: false,
        revokeReason: null,
        createdAt: new Date(),
      },
      // 被重放的 miniapp 旧轮换行 + 其后继现役行（同一会话）
      {
        jti: 'jti-mini-old',
        userId: USER_ID,
        deviceId: DEVICE_ID,
        clientType: 'miniapp',
        sessionId: replaySessionId,
        revoked: true,
        revokeReason: 'rotate',
        createdAt: new Date(Date.now() - 60_000),
      },
      {
        jti: 'jti-mini-active',
        userId: USER_ID,
        deviceId: DEVICE_ID,
        clientType: 'miniapp',
        sessionId: replaySessionId,
        revoked: false,
        revokeReason: null,
        createdAt: new Date(Date.now() - 30_000),
      },
    ]
    const sessions = new Map<string, string>([
      [`${DEVICE_ID}|${SESSION_UUID}`, 'admin-web'],
      [`${DEVICE_ID}|${OTHER_SESSION_UUID}`, 'miniapp'],
    ])

    return statefulRig(rows, sessions)
  }

  it('重放 miniapp 旧 jti：只撤 miniapp 行/会话，同设备 admin-web 仍现役', async () => {
    const rig = makeStatefulRig(OTHER_SESSION_UUID)

    await expect(rig.service.getTokenByJti('jti-mini-old')).rejects.toBeInstanceOf(
      WalnutAdminExceptionRefreshTokenReuseDetected,
    )

    // 精确 args：行维度带 clientType + sid，会话只删重放会话
    expect(rig.updateCalls).toEqual([
      [USER_ID, DEVICE_ID, true, undefined, 'userKickOther', 'miniapp', OTHER_SESSION_UUID],
    ])
    expect(rig.revokeCalls).toEqual([[USER_ID, DEVICE_ID, OTHER_SESSION_UUID]])

    // 行为断言：admin-web 行与会话仍存活；miniapp 后继行被撤、其会话被删
    expect(rig.rows.find((item) => item.jti === 'jti-web-active')?.revoked).toBe(false)
    expect(rig.sessions.has(`${DEVICE_ID}|${SESSION_UUID}`)).toBe(true)
    expect(rig.rows.find((item) => item.jti === 'jti-mini-active')?.revoked).toBe(true)
    expect(rig.sessions.has(`${DEVICE_ID}|${OTHER_SESSION_UUID}`)).toBe(false)
  })

  it('legacy 重放行（session_id=NULL）：按 clientType 撤会话，不整设备误删另一端', async () => {
    const rig = makeStatefulRig(null)

    await expect(rig.service.getTokenByJti('jti-mini-old')).rejects.toBeInstanceOf(
      WalnutAdminExceptionRefreshTokenReuseDetected,
    )

    expect(rig.updateCalls).toEqual([
      [USER_ID, DEVICE_ID, true, undefined, 'userKickOther', 'miniapp', undefined],
    ])
    // 没有 sid 可用 —— 只能按 clientType 精确清理，不得 `revokeSession(userId, deviceId)` 整设备清
    expect(rig.revokeCalls).toEqual([])
    expect(rig.clientTypeRevokeCalls).toEqual([[USER_ID, DEVICE_ID, 'miniapp']])
    expect(rig.sessions.has(`${DEVICE_ID}|${SESSION_UUID}`)).toBe(true)
  })
})

/**
 * 7：浏览器 RT 行（admin-web/admin-desktop）只能走签名 cookie 通道。
 * `x-refresh-token` / body 通道是给没有 cookie jar 的原生端（miniapp/mobile-app）的；
 * 浏览器行被 header/body 提交时一律 40102（且不触发撤销副作用）。
 */
describe('authRefreshSharedService.getTokenByJti：浏览器 RT 行禁止 header/body 通道', () => {
  it('admin-web 行 + jti 来自 header（无 cookie）→ 40102，不进入撤销分支', async () => {
    const { service, updates, revocations } = makeService({
      record: row({ clientType: 'admin-web', revoked: true, revokeReason: 'rotate' }),
      successor: row({ createdAt: new Date(Date.now() - 60_000) }),
    })

    await expect(
      service.getTokenByJti('jti-old', undefined, {
        jtiSource: 'header',
        deviceSource: 'cookie',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRefreshTokenExpired)
    expect(updates).toEqual([])
    expect(revocations).toEqual([])
  })

  it('admin-desktop 行 + jti 来自 body → 40102', async () => {
    const { service } = makeService({
      record: row({ clientType: 'admin-desktop' }),
    })

    await expect(
      service.getTokenByJti('jti-old', undefined, {
        jtiSource: 'body',
        deviceSource: 'cookie',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRefreshTokenExpired)
  })

  it('浏览器行 + 设备来自 x-device-id header（无签名 cookie）→ 40102（x-device-id 无持有证明）', async () => {
    const { service } = makeService({ record: row({ clientType: 'admin-web' }) })

    await expect(
      service.getTokenByJti('jti-old', undefined, {
        jtiSource: 'cookie',
        deviceSource: 'header',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRefreshTokenExpired)
  })

  it('浏览器行 + cookie/cookie → 正常返回解密令牌', async () => {
    const { service } = makeService({ record: row({ clientType: 'admin-web' }) })

    await expect(
      service.getTokenByJti('jti-old', undefined, {
        jtiSource: 'cookie',
        deviceSource: 'cookie',
      }),
    ).resolves.toBe('enc')
  })

  it('原生端（miniapp）header 通道照常（无 cookie jar）', async () => {
    const { service } = makeService({ record: row({ clientType: 'miniapp' }) })

    await expect(
      service.getTokenByJti('jti-old', undefined, {
        jtiSource: 'header',
        deviceSource: 'header',
      }),
    ).resolves.toBe('enc')
  })

  it('不传 transport（内部/服务级调用）保持旧行为 —— 通道限制只在 HTTP 入口生效', async () => {
    const { service } = makeService({ record: row({ clientType: 'admin-web' }) })

    await expect(service.getTokenByJti('jti-old')).resolves.toBe('enc')
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 日志/审计脱敏：jti 就是刷新凭据，审计事件（`[AuthAudit]` 结构化日志）与
 * 清理日志都不得出现原文。
 */
describe('authRefreshSharedService：RT reuse 审计只留 jti 摘要', () => {
  it('宽限期外重放：RT_REUSE_DETECTED.meta.jti 是摘要而非原文', async () => {
    const { service, emits } = makeService({
      record: row({
        revoked: true,
        revokeReason: 'rotate',
        createdAt: new Date(Date.now() - 60_000),
      }),
      successor: row({ jti: 'jti-new', createdAt: new Date(Date.now() - 30_000) }),
    })

    await expect(service.getTokenByJti('jti-old')).rejects.toBeInstanceOf(
      WalnutAdminExceptionRefreshTokenReuseDetected,
    )

    const event = emits[0]?.[0] as { meta?: { jti?: string } }
    expect(event.meta?.jti).toBe(digestLogIdentifier('jti-old'))
    expect(JSON.stringify(emits)).not.toContain('jti-old')
  })

  it('事务内重放：RT_REUSE_DETECTED.meta.jti 同样只留摘要', async () => {
    const { service, emits } = makeService({
      record: row({
        revoked: true,
        revokeReason: 'rotate',
        createdAt: new Date(Date.now() - 60_000),
      }),
      successor: row({ jti: 'jti-new', createdAt: new Date(Date.now() - 30_000) }),
    })

    await expect(
      service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRefreshTokenReuseDetected)

    const event = emits[0]?.[0] as { meta?: { jti?: string } }
    expect(event.meta?.jti).toBe(digestLogIdentifier('jti-old'))
    expect(JSON.stringify(emits)).not.toContain('jti-old')
  })
})

describe('authRefreshSharedService：legacy 会话清理日志不含 deviceId 原文', () => {
  it('scheduleSessionCleanup 的 debug 日志只打 deviceId 摘要', async () => {
    const debugSpy = vi.spyOn(Logger.prototype, 'debug')
    const { service } = makeService({ activeRows: [row({ sessionId: null })] })
    const policy = {
      ...createDefaultClientPolicy(ClientType.ADMIN_WEB),
      onNewLogin: 'allow' as const,
    }

    await service.applyNewLoginPolicy(USER_ID, DEVICE_ID, policy)

    const logs = debugSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')
    expect(logs).toContain(digestLogIdentifier(DEVICE_ID))
    expect(logs).not.toContain(DEVICE_ID)
  })
})

describe('r3-b0：refresh 链指标（40123 / 40124 / rt reuse）', () => {
  async function readCounter(
    metricsService: MetricsService,
    name: string,
  ): Promise<Array<{ labels: Record<string, string>; value: number }>> {
    const data = (await metricsService.getRegistry().getSingleMetric(name)?.get()) as
      | { values: Array<{ labels: Record<string, string>; value: number }> }
      | undefined
    return data?.values ?? []
  }

  it('宽限期外重放 → rt_reuse_total{client_type} +1，security_errors_total{code=40124} +1', async () => {
    const metricsService = new MetricsService()
    const authMetrics = new AuthMetricsService(metricsService)
    const { service } = makeService({
      record: row({
        revoked: true,
        revokeReason: 'rotate',
        createdAt: new Date(Date.now() - 60_000),
      }),
      successor: row({ jti: 'jti-new', createdAt: new Date(Date.now() - 30_000) }),
      metrics: authMetrics,
    })

    await expect(service.getTokenByJti('jti-old')).rejects.toBeInstanceOf(
      WalnutAdminExceptionRefreshTokenReuseDetected,
    )

    expect(await readCounter(metricsService, AUTH_METRIC_NAMES.rtReuse)).toEqual([
      { labels: { client_type: 'admin-web' }, value: 1 },
    ])
    expect(await readCounter(metricsService, AUTH_METRIC_NAMES.securityErrors)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { code: '40124', scope: 'http' }, value: 1 }),
      ]),
    )
  })

  it('绝对上限到点 → security_errors_total{code=40123} +1', async () => {
    const metricsService = new MetricsService()
    const authMetrics = new AuthMetricsService(metricsService)
    const { service } = makeService({
      record: row({ absoluteExpiresAt: new Date(Date.now() - 1_000) }),
      metrics: authMetrics,
    })

    await expect(service.getTokenByJti('jti-old')).rejects.toBeInstanceOf(
      WalnutAdminExceptionSessionAbsoluteExpired,
    )

    expect(await readCounter(metricsService, AUTH_METRIC_NAMES.securityErrors)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { code: '40123', scope: 'http' }, value: 1 }),
      ]),
    )
  })
})

describe('authRefreshSharedService.getNewAccessToken：Redis 会话必须存在且匹配', () => {
  it('会话键缺失：撤销现役 RT / 会话并 40101，不轮换、不建新行', async () => {
    const { service, updates, revocations, saves, creates } = makeService({
      record: row(),
      sessionRecord: null,
    })

    try {
      await service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager)
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED)
    }

    expect(updates).toEqual([[USER_ID, DEVICE_ID, true, undefined, 'userKickOther', 'admin-web']])
    expect(revocations).toEqual([[USER_ID, DEVICE_ID, SESSION_HEX]])
    expect(saves).toEqual([])
    expect(creates).toEqual([])
  })

  it('会话 clientType 与 RT 行不一致：40121 拒绝且不轮换、不撤销行', async () => {
    const { service, updates, revocations, saves, creates } = makeService({
      record: row({ clientType: 'admin-web' }),
      sessionRecord: { clientType: 'miniapp' },
    })

    await expect(
      service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionClientMismatch)

    expect(updates).toEqual([])
    expect(revocations).toEqual([])
    expect(saves).toEqual([])
    expect(creates).toEqual([])
  })

  it('回归：Redis 会话读取失败 → 受控 40101，不撤销 RT / 不删会话 / 不轮换', async () => {
    const { service, updates, revocations, saves, creates } = makeService({
      record: row(),
      sessionReadError: true,
    })

    try {
      await service.getNewAccessToken('jti-old', DEVICE_ID, SESSION_HEX, {} as EntityManager)
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED)
    }

    // 读失败不能等价于「键缺失」：RT 行保持现役、会话键不删、不轮换
    expect(updates).toEqual([])
    expect(revocations).toEqual([])
    expect(saves).toEqual([])
    expect(creates).toEqual([])
  })
})
