import type { AppTechCryptoService } from '@walnut-server/crypto'
import type {
  SysUserDeviceSharedService,
  SysUserRepositoryService,
  SysUserSharedService,
} from '@walnut-server/identity'
import type { AppTokenService } from '@walnut-server/token'
import type { EntityManager } from 'typeorm'
import type { AuthSessionService } from '../../../session/session.service'
import type { AuthRefreshTokenEntity } from '../../entity/refresh-token.entity'
import { Logger } from '@nestjs/common'
import {
  WalnutAdminExceptionDuplicateSignIn,
  WalnutAdminExceptionRefreshTokenExpired,
} from '@walnut-server/exceptions/business/auth'
import { QueryFailedError } from 'typeorm'
import { describe, expect, it, vi } from 'vitest'
import { AuthPolicyService } from '../../../admission/auth-policy.service'
import { digestLogIdentifier } from '../../../shared/log-privacy'
import { AuthRefreshSharedService } from '../refresh.shared.service'

/**
 * （CQ-010）：登录链 duplicate-signin 判定是 check-then-act ——
 * 「查现役行（无锁）→ 插/复活行」，并发两路各自读到 null 后各插一行，把
 * 「未撤销行恒恰一行」变成两行（后续 duplicate 判定 / 全量撤销 / 轮换都建立在
 * 恰一行上）。修复是两道闸，本用例各钉一遍：
 * 1. 读腿在事务内持悲观锁（repo 收到 `{ lock: true }`）；
 * 2. DB 部分唯一索引 uq_rt_active_device_user 兜住「该维度还没有任何行」的并发首插，
 * 23505 翻译成受控 40109（DuplicateSignIn）—— 且**只认这个索引名**：
 * uq_jti 冲突是真 bug，不能被改写成「重复登录」。
 */

const EM = { marker: 'entity-manager' } as unknown as EntityManager
const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'device-1'
const SESSION_ID = 'session-1'

function activeToken(patch: Partial<AuthRefreshTokenEntity> = {}): AuthRefreshTokenEntity {
  return {
    id: 'rt-1',
    jti: 'jti-old',
    userId: USER_ID,
    deviceId: DEVICE_ID,
    encryptedToken: 'encrypted',
    expiredAt: new Date(Date.now() + 60_000),
    revoked: false,
    legacySessionCleanupPending: false,
    revokeReason: null,
    sessionId: SESSION_ID,
    clientType: 'admin-web',
    realm: 'admin',
    absoluteExpiresAt: null,
    createdAt: new Date(),
    ...patch,
  }
}

function pgUniqueViolation(constraint: string): QueryFailedError {
  const driverError = Object.assign(
    new Error(`duplicate key value violates unique constraint "${constraint}"`),
    { code: '23505', constraint, detail: 'Key already exists.' },
  )

  return new QueryFailedError('INSERT INTO auth_refresh_token ...', [], driverError)
}

/** 记录调用的假仓储（风格对照 employee.service.spec 的 Fake*Repo） */
class FakeRefreshRepo {
  readonly calls: Array<{ method: string; args: unknown[] }> = []

  active: AuthRefreshTokenEntity | null = null
  latest: AuthRefreshTokenEntity | null = null
  target: AuthRefreshTokenEntity | null = null
  createError: unknown = undefined
  saveError: unknown = undefined

  argsOf(method: string): unknown[] | undefined {
    return this.calls.find((call) => call.method === method)?.args
  }

  private record(method: string, args: unknown[]): void {
    this.calls.push({ method, args })
  }

  async lockUserSessionScope(userId: string, em?: EntityManager) {
    this.record('lockUserSessionScope', [userId, em])
  }

  async findActiveByDeviceIdAndUserId(
    deviceId: string,
    userId: string,
    em?: EntityManager,
    options?: unknown,
    clientType?: string,
  ) {
    this.record('findActiveByDeviceIdAndUserId', [deviceId, userId, em, options, clientType])
    return this.active
  }

  async revokeExpiredByDeviceIdAndUserId(
    userId: string,
    deviceId: string,
    em?: EntityManager,
    clientType?: string,
  ) {
    this.record('revokeExpiredByDeviceIdAndUserId', [userId, deviceId, em, clientType])
    return 0
  }

  async findByDeviceIdAndUserId(
    deviceId: string,
    userId: string,
    em?: EntityManager,
    clientType?: string,
  ) {
    this.record('findByDeviceIdAndUserId', [deviceId, userId, em, clientType])
    return this.latest
  }

  async findByJti(jti: string) {
    this.record('findByJti', [jti])
    return this.target
  }

  async saveRefreshTokenDoc(document: AuthRefreshTokenEntity, data: object, em?: EntityManager) {
    this.record('saveRefreshTokenDoc', [document, data, em])
    if (this.saveError !== undefined) {
      throw this.saveError
    }
    return Object.assign(document, data)
  }

  async create(data: object, em?: EntityManager) {
    this.record('create', [data, em])
    if (this.createError !== undefined) {
      throw this.createError
    }
    // activeToken 每次返回新对象，直接把补丁合并进这份新对象（类实例展开会丢原型）
    return Object.assign(activeToken(), data)
  }
}

function createService(repo: FakeRefreshRepo = new FakeRefreshRepo()) {
  const generateJTI = vi.fn(async () => 'jti-new')
  const generateJwtRefreshToken = vi.fn(async (jti: string) => `rt:${jti}`)
  const getRefreshTokenExpireSeconds = vi.fn(() => 3600)

  const tokenService = {
    generateJTI,
    generateJwtRefreshToken,
    getRefreshTokenExpireSeconds,
  } as unknown as AppTokenService

  const encrypt = vi.fn((value: string) => `enc(${value})`)
  const cryptoService = {
    encrypt,
    decrypt: vi.fn((value: string) => value),
  } as unknown as AppTechCryptoService

  const service = new AuthRefreshSharedService(
    repo as never,
    {} as SysUserDeviceSharedService,
    tokenService,
    {} as SysUserRepositoryService,
    {} as SysUserSharedService,
    cryptoService,
    {} as AuthSessionService,
    // refresh 的设备状态闸门（本文件的用例都走 generateRefreshToken 路径，
    // 不触达 getNewAccessToken，故这里用最小空实现即可）
    {} as never,
    {} as never,
    {} as never,
    // 端级策略（本文件不触达 reuse/绝对上限分支）
    {} as never,
    { emit: () => undefined } as never,
    new AuthPolicyService(),
  )

  return { service, repo, generateJTI, generateJwtRefreshToken }
}

describe('refresh generateRefreshToken：duplicate-signin 竞态', () => {
  it('事务内先取用户级会话锁，再读取现役行（与 revoke-all/撤销串行化）', async () => {
    const { service, repo } = createService()

    await expect(service.generateRefreshToken(USER_ID, DEVICE_ID, SESSION_ID, EM)).resolves.toBe(
      'jti-new',
    )

    expect(repo.calls.map((call) => call.method).slice(0, 2)).toEqual([
      'lockUserSessionScope',
      'findActiveByDeviceIdAndUserId',
    ])
    expect(repo.calls[0]?.args).toEqual([USER_ID, EM])
  })

  it('读腿持锁：findActiveByDeviceIdAndUserId 收到 { lock: true } 与事务 em', async () => {
    const { service, repo } = createService()
    repo.active = activeToken()

    await expect(
      service.generateRefreshToken(USER_ID, DEVICE_ID, SESSION_ID, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDuplicateSignIn)

    expect(repo.argsOf('findActiveByDeviceIdAndUserId')).toEqual([
      DEVICE_ID,
      USER_ID,
      EM,
      { lock: true },
      'admin-web',
    ])
  })

  it('并发首插撞部分唯一索引 → 受控 40109（不是裸露的驱动错误 / 笼统 40000）', async () => {
    const { service, repo } = createService()
    repo.createError = pgUniqueViolation('uq_rt_active_device_user')

    await expect(
      service.generateRefreshToken(USER_ID, DEVICE_ID, SESSION_ID, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDuplicateSignIn)
  })

  it('首插撞部分唯一索引 → 受控 40109（不是裸露的驱动错误 / 笼统 40000）', async () => {
    const { service, repo } = createService()
    repo.createError = pgUniqueViolation('uq_rt_active_device_user')

    await expect(
      service.generateRefreshToken(USER_ID, DEVICE_ID, SESSION_ID, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDuplicateSignIn)
  })

  it('uq_jti 的 23505 不被翻译（jti 重复是真 bug，必须原样暴露）', async () => {
    const error = pgUniqueViolation('uq_jti')
    const { service, repo } = createService()
    repo.createError = error

    await expect(service.generateRefreshToken(USER_ID, DEVICE_ID, SESSION_ID, EM)).rejects.toBe(
      error,
    )
  })

  it('非 23505 的写腿失败原样抛出（不吞、不改写语义）', async () => {
    const error = new Error('connect ECONNREFUSED')
    const { service, repo } = createService()
    repo.createError = error

    await expect(service.generateRefreshToken(USER_ID, DEVICE_ID, SESSION_ID, EM)).rejects.toBe(
      error,
    )
  })

  it('正常新建分支：写腿带事务 em，返回新 jti；不再读历史行（登录不 revive）', async () => {
    const { service, repo, generateJwtRefreshToken } = createService()

    await expect(service.generateRefreshToken(USER_ID, DEVICE_ID, SESSION_ID, EM)).resolves.toBe(
      'jti-new',
    )

    // 登录链只判现役行 + INSERT；历史行（含已撤销）不参与签发
    expect(repo.argsOf('findByDeviceIdAndUserId')).toBeUndefined()
    expect(repo.argsOf('create')?.[0]).toMatchObject({
      jti: 'jti-new',
      userId: USER_ID,
      deviceId: DEVICE_ID,
      // 新行必写 session_id（RT JWT 的 sid）
      sessionId: SESSION_ID,
    })
    expect(repo.argsOf('create')?.[1]).toBe(EM)
    // 179346：RT JWT 只签 jti/sid，端与域以 RT 行为准
    expect(generateJwtRefreshToken).toHaveBeenCalledWith('jti-new', SESSION_ID)
  })

  it('已撤销历史行不复活：signout / kick / 改密后同设备重登必须签发新 jti', async () => {
    const { service, repo } = createService()
    // 上一轮会话留下的行（revoked=true，jti 仍可能被旧 cookie 持有）
    repo.target = activeToken({ revoked: true, jti: 'jti-revoked-old' })
    repo.latest = activeToken({ revoked: true, jti: 'jti-revoked-old' })

    await expect(service.generateRefreshToken(USER_ID, DEVICE_ID, SESSION_ID, EM)).resolves.toBe(
      'jti-new',
    )

    // 不复用旧 jti、不改写旧行：只 INSERT 新行
    expect(repo.argsOf('saveRefreshTokenDoc')).toBeUndefined()
    expect(repo.argsOf('create')?.[0]).toMatchObject({ jti: 'jti-new' })
    // 旧 jti 的行原样保留（revoked=true），不会被翻回现役
    expect(repo.latest.jti).toBe('jti-revoked-old')
    expect(repo.latest.revoked).toBe(true)
  })

  it('回归：40102（RefreshTokenExpired）不受影响（本文件未改轮换腿）', async () => {
    const { service } = createService()

    await expect(service.getTokenByJti('missing')).rejects.toBeInstanceOf(
      WalnutAdminExceptionRefreshTokenExpired,
    )
  })
})

/**
 * 过期但未 purge 的行仍是 revoked=false，会同时命中应用层现役判定与 DB 部分唯一索引。
 * 读腿排除过期行后，写腿必须先撤销这些行，否则 INSERT 仍撞 23505 → 40109。
 * fake 同时模拟两件事：读腿只看未过期行；唯一索引只认 revoked=false。
 */
class ExpiredUnpurgedRowRepo extends FakeRefreshRepo {
  readonly rows: AuthRefreshTokenEntity[] = [
    activeToken({ expiredAt: new Date(Date.now() - 60_000) }),
  ]

  readonly revokedExpired: unknown[][] = []

  override async findActiveByDeviceIdAndUserId(
    deviceId: string,
    userId: string,
    _em?: EntityManager,
    _options?: unknown,
    clientType?: string,
  ) {
    return (
      this.rows.find(
        (row) =>
          row.deviceId === deviceId &&
          row.userId === userId &&
          row.clientType === clientType &&
          !row.revoked &&
          row.expiredAt > new Date(),
      ) ?? null
    )
  }

  override async revokeExpiredByDeviceIdAndUserId(
    userId: string,
    deviceId: string,
    em?: EntityManager,
    clientType?: string,
  ) {
    this.revokedExpired.push([userId, deviceId, em, clientType])
    let affected = 0
    for (const row of this.rows) {
      if (
        row.userId === userId &&
        row.deviceId === deviceId &&
        row.clientType === clientType &&
        !row.revoked &&
        row.expiredAt <= new Date()
      ) {
        row.revoked = true
        affected += 1
      }
    }
    return affected
  }

  override async create(data: object, _em?: EntityManager) {
    const patch = data as Partial<AuthRefreshTokenEntity>
    // 部分唯一索引 (user_id, device_id, client_type) WHERE revoked = false：
    // 过期未撤销行同样占位。
    const conflict = this.rows.some(
      (row) =>
        row.userId === patch.userId &&
        row.deviceId === patch.deviceId &&
        row.clientType === patch.clientType &&
        !row.revoked,
    )
    if (conflict) {
      throw pgUniqueViolation('uq_rt_active_device_user')
    }

    const row = activeToken({ ...patch, revoked: false, revokeReason: null })
    this.rows.push(row)
    return row
  }
}

describe('refresh generateRefreshToken：过期未 purge 行不阻断重登', () => {
  it('已过期但未撤销的同设备行：先撤销过期行，再签发新行（不抛 40109）', async () => {
    const repo = new ExpiredUnpurgedRowRepo()
    const { service } = createService(repo)

    await expect(service.generateRefreshToken(USER_ID, DEVICE_ID, SESSION_ID, EM)).resolves.toBe(
      'jti-new',
    )

    expect(repo.revokedExpired).toEqual([[USER_ID, DEVICE_ID, EM, 'admin-web']])
    // 过期行被撤销（让出唯一索引），新会话仍未撤销
    expect(repo.rows.filter((row) => row.revoked)).toHaveLength(1)
    expect(repo.rows.find((row) => row.jti === 'jti-new')?.revoked).toBe(false)
  })

  it('未过期现役行仍触发 40109，且不会为了插入而撤销它', async () => {
    const repo = new ExpiredUnpurgedRowRepo()
    repo.rows.push(activeToken({ jti: 'jti-live', expiredAt: new Date(Date.now() + 60_000) }))
    const { service } = createService(repo)

    await expect(
      service.generateRefreshToken(USER_ID, DEVICE_ID, SESSION_ID, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDuplicateSignIn)
    // 现役行必须原样保留：登录链只清理「已过期」行。
    expect(repo.revokedExpired).toEqual([])
  })
})

/**
 * jti 是刷新凭据、deviceId 是设备会话键 —— warn / info 日志只允许摘要。
 */
describe('refresh 日志隐私：jti / deviceId 不落原文', () => {
  it('日志里的 RT 行归属不匹配只出现 jti 摘要', async () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const RAW_JTI = 'raw-jti-must-not-leak'

    try {
      const { service, repo } = createService()
      repo.target = activeToken({ jti: RAW_JTI })

      await expect(
        service.getTokenByJti(RAW_JTI, {
          userId: '22222222-2222-4222-8222-222222222222',
          deviceId: DEVICE_ID,
        }),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionRefreshTokenExpired)

      const messages = warnSpy.mock.calls.flatMap((call) => call.map(String)).join('\n')
      expect(messages).toContain(digestLogIdentifier(RAW_JTI))
      expect(messages).not.toContain(RAW_JTI)
    } finally {
      warnSpy.mockRestore()
    }
  })
})
