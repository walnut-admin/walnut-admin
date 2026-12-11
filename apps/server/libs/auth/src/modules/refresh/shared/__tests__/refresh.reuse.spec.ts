import type { EntityManager } from 'typeorm'
import type { AuthRefreshTokenEntity } from '../../entity/refresh-token.entity'
import {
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
 * P1-2 / P1-6（2026-12-11）：RT 重用检测、绝对上限、跨端混用拒绝。
 *
 * 判定口径：
 * - 旧 jti（revoked + reason=rotate）在**宽限期外**重放 = reuse detection：
 *   撤销该设备全部会话 + 40124；宽限期内（并发刷新/多标签竞争）= 40102。
 * - `absolute_expires_at` 到点 → 40123（滑动 TTL 不能再续）。
 * - 请求声明的 clientType 与 RT 行不一致：强制开关开启 → 40121，关闭只观察。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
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
    graceSeconds?: number
    shareToken?: boolean
    policyStatus?: boolean
  } = {},
) {
  const updates: unknown[][] = []
  const revocations: unknown[][] = []
  const repo = {
    findByJti: async () => options.record ?? null,
    findActiveByDeviceIdAndUserId: async () => options.successor ?? null,
    updateRevokedAndReason: async (...args: unknown[]) => {
      updates.push(args)
      return true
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
    isShareTokenAllowed: async () => options.shareToken === true,
    resolve: async () => ({ status: options.policyStatus ?? true }),
    resolveAbsoluteTtlSeconds: async () => 3600,
  }

  const service = new AuthRefreshSharedService(
    repo as never,
    {} as never,
    {
      generateJTI: async () => 'jti-new',
      generateJwtRefreshToken: async () => 'rt',
      getRefreshTokenExpireSeconds: () => 3600,
    } as never,
    {} as never,
    {} as never,
    { encrypt: () => 'enc', decrypt: (v: string) => v } as never,
    authSessionService as never,
    {} as never,
    {} as never,
    { getVersion: async () => 0 } as never,
    clientPolicyService as never,
    { emit: () => undefined } as never,
  )

  return { service, updates, revocations }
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

    // P1-5（第三轮复审）：只撤该行所属端，并按 sid 精确删会话（不连带同设备另一端）
    expect(updates).toEqual([[USER_ID, DEVICE_ID, true, undefined, 'versionUpgrade', 'admin-web']])
    expect(revocations).toEqual([[USER_ID, DEVICE_ID, SESSION_UUID]])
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
