import type { EntityManager } from 'typeorm'
import { Logger } from '@nestjs/common'
import { withAfterCommitHooks } from '@walnut-server/db'
import { WalnutAdminExceptionInvalidCredential } from '@walnut-server/exceptions/business/auth'
import { generate } from 'otplib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SysUserMfaTotpService, TOTP_REPLAY_TTL_SECONDS } from '../totp.service'

/**
 * TOTP 时间步防重放（W-11）与备用码重新生成（AU-09）的服务层判据。
 * 覆盖：接受 → 同时间步重放拒绝；Redis 故障 fail-closed 50302；再认证票据失败 /
 * 错因子不消费票据；成功原子替换整组备用码（旧码立即失效）；备用码证明可重新生成。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SESSION_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
const EM = { marker: 'entity-manager' } as unknown as EntityManager

function errorInfo(error: unknown): { errCode?: number; errMsg?: string } {
  return (
    (error as { getResponse?: () => { errCode?: number; errMsg?: string } })?.getResponse?.() ?? {}
  )
}

function wrongTotp(token: string): string {
  return String((Number(token) + 1) % 1_000_000).padStart(6, '0')
}

const helper = {
  formatBackupCode: (code: string) =>
    (
      code
        .replace(/[^A-Z0-9]/gi, '')
        .toUpperCase()
        .match(/.{1,4}/g) ?? []
    ).join('-'),
  validateBackupCodeFormat: (code: string) => code.replace(/[^A-Z0-9]/gi, '').length === 12,
  verifyBackupCodeHash: (userId: string, formatted: string, stored: string) =>
    stored === `hash:${userId}:${formatted}`,
  hashBackupCode: (userId: string, formatted: string) => `hash:${userId}:${formatted}`,
  generateBackupCodes: vi.fn((count: number = 10): string[] =>
    Array.from({ length: count }, (_, index) => `NEW-CODE-${String(index).padStart(4, '0')}`),
  ),
}

const crypto = {
  decrypt: (value: string) => value.replace(/^enc:/, ''),
  encrypt: (value: string) => `enc:${value}`,
}

function makeRow(backupCodes: string[] = []) {
  return {
    id: 'mfa-row-1',
    userId: USER_ID,
    type: 'totp' as const,
    deviceId: DEVICE_ID,
    name: 'spec',
    status: true,
    totpSecretCiphertext: `enc:${SECRET}`,
    backupCodesCiphertext: backupCodes.map((code) =>
      crypto.encrypt(helper.hashBackupCode(USER_ID, code)),
    ),
    lastUsedAt: null as Date | null,
  }
}

function setup(
  options: {
    row?: ReturnType<typeof makeRow> | null
    claim?: () => Promise<boolean>
    assertTicket?: () => Promise<void>
    consumeTicket?: () => Promise<void>
    postVerification?: unknown
  } = {},
) {
  const row = options.row === undefined ? makeRow() : options.row
  const repo = {
    findTotpWithSecretAndBackupCodesByUserId: vi.fn(async () => row),
    saveMfa: vi.fn(async (target: unknown) => target),
    countEnabledMfaTypesByUserId: vi.fn(async () => 1),
  }
  const cacheMfaService = {
    claimTotpTimeStep: vi.fn(options.claim ?? (async () => true)),
  }
  const enrollProof = {
    assertEnrollTicket: vi.fn(options.assertTicket ?? (async () => undefined)),
    consumeEnrollTicket: vi.fn(options.consumeTicket ?? (async () => undefined)),
  }
  const userRepo = { findUserByIdAndUpdate: vi.fn(async () => ({ id: USER_ID })) }
  const service = new SysUserMfaTotpService(
    repo as never,
    { get: () => 'spec-app' } as never,
    cacheMfaService as never,
    helper,
    crypto as never,
    (options.postVerification ?? {}) as never,
    userRepo as never,
    { assertCanManageFactors: async () => ({ firstSetup: false }) } as never,
    enrollProof,
  )

  return {
    service,
    // 使用 `row: null` 的用例不读取该字段；其余用例都基于真实行断言
    row: row as ReturnType<typeof makeRow>,
    repo,
    cacheMfaService,
    enrollProof,
    userRepo,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('tOTP 时间步防重放', () => {
  it('首次接受：CAS 认领 timeStep 并保存 lastUsedAt', async () => {
    const rig = setup()
    const code = await generate({ strategy: 'totp', secret: SECRET })

    await rig.service.verifyTotpOrBackupCode(USER_ID, code, EM)

    expect(rig.cacheMfaService.claimTotpTimeStep).toHaveBeenCalledOnce()
    expect(rig.cacheMfaService.claimTotpTimeStep).toHaveBeenCalledWith(
      USER_ID,
      'mfa-row-1',
      expect.any(Number),
      TOTP_REPLAY_TTL_SECONDS,
    )
    expect(rig.repo.saveMfa).toHaveBeenCalledOnce()
    expect(rig.row.lastUsedAt).toBeInstanceOf(Date)
  })

  it('同时间步重放（CAS 返回 false）⇒ 40000 verifyCodeError 且不保存行', async () => {
    const rig = setup({ claim: async () => false })
    const code = await generate({ strategy: 'totp', secret: SECRET })

    const error = await rig.service
      .verifyTotpOrBackupCode(USER_ID, code, EM)
      .catch((caught: unknown) => caught)

    expect(errorInfo(error).errCode).toBe(40000)
    expect(errorInfo(error).errMsg).toBe('business.auth.verifyCodeError')
    expect(rig.repo.saveMfa).not.toHaveBeenCalled()
    expect(rig.row.lastUsedAt).toBeNull()
  })

  it('redis 故障 ⇒ fail-closed 50302（不放行），日志不含验证码 / secret', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const rig = setup({
      claim: async () => {
        throw new Error('redis unavailable')
      },
    })
    const code = await generate({ strategy: 'totp', secret: SECRET })

    const error = await rig.service
      .verifyTotpOrBackupCode(USER_ID, code, EM)
      .catch((caught: unknown) => caught)

    expect(errorInfo(error).errCode).toBe(50302)
    expect(rig.repo.saveMfa).not.toHaveBeenCalled()
    const logged = JSON.stringify(warn.mock.calls)
    expect(logged).toContain(USER_ID)
    expect(logged).not.toContain(code)
    expect(logged).not.toContain(SECRET)
  })

  it('备用码路径不触发 TOTP 时间步 CAS，命中即消费（单次）', async () => {
    const oldCode = 'ABCD-EFGH-JKLM'
    const rig = setup({ row: makeRow([oldCode]) })

    await rig.service.verifyTotpOrBackupCode(USER_ID, oldCode.toLowerCase(), EM)

    expect(rig.cacheMfaService.claimTotpTimeStep).not.toHaveBeenCalled()
    expect(rig.row.backupCodesCiphertext).toEqual([])
    expect(rig.row.status).toBe(false)
    expect(rig.repo.saveMfa).toHaveBeenCalledOnce()
  })
})

describe('重新生成备用码', () => {
  const ticket = 'reauth-ticket-token'

  it('再认证票据无效 ⇒ 40103，且不读 / 不写因子', async () => {
    const rig = setup({
      assertTicket: async () => {
        throw new WalnutAdminExceptionInvalidCredential()
      },
    })

    const error = await rig.service
      .regenerateBackupCodes(
        USER_ID,
        DEVICE_ID,
        SESSION_ID,
        { reauthToken: ticket, code: '123456' },
        EM,
      )
      .catch((caught: unknown) => caught)

    expect(errorInfo(error).errCode).toBe(40103)
    expect(rig.repo.findTotpWithSecretAndBackupCodesByUserId).not.toHaveBeenCalled()
    expect(rig.enrollProof.consumeEnrollTicket).not.toHaveBeenCalled()
    expect(rig.repo.saveMfa).not.toHaveBeenCalled()
  })

  it('因子证明错误 ⇒ 40000，且不消费票据 / 不替换备用码', async () => {
    const oldCode = 'ABCD-EFGH-JKLM'
    const rig = setup({ row: makeRow([oldCode]) })
    const code = wrongTotp(await generate({ strategy: 'totp', secret: SECRET }))

    const error = await rig.service
      .regenerateBackupCodes(USER_ID, DEVICE_ID, SESSION_ID, { reauthToken: ticket, code }, EM)
      .catch((caught: unknown) => caught)

    expect(errorInfo(error).errCode).toBe(40000)
    expect(rig.enrollProof.assertEnrollTicket).toHaveBeenCalledWith(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      ticket,
    )
    expect(rig.enrollProof.consumeEnrollTicket).not.toHaveBeenCalled()
    expect(rig.repo.saveMfa).not.toHaveBeenCalled()
    expect(rig.row.backupCodesCiphertext).toHaveLength(1)
  })

  it('成功：消费票据 + 原子替换为 10 枚新码（旧码射失）', async () => {
    const oldCode = 'ABCD-EFGH-JKLM'
    const rig = setup({ row: makeRow([oldCode]) })
    const code = await generate({ strategy: 'totp', secret: SECRET })

    const result = await rig.service.regenerateBackupCodes(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      { reauthToken: ticket, code },
      EM,
    )

    expect(result.backupCodes).toHaveLength(10)
    expect(new Set(result.backupCodes).size).toBe(10)
    expect(rig.enrollProof.consumeEnrollTicket).toHaveBeenCalledWith(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      ticket,
    )
    expect(rig.row.backupCodesCiphertext).toHaveLength(10)
    const storedPlain = rig.row.backupCodesCiphertext.map((item) => crypto.decrypt(item))
    expect(storedPlain).not.toContain(helper.hashBackupCode(USER_ID, oldCode))
    expect(storedPlain).toContain(helper.hashBackupCode(USER_ID, result.backupCodes[0] ?? ''))
    expect(rig.repo.saveMfa).toHaveBeenCalledOnce()
  })

  it('允许用一枚旧备用码作因子证明：成功替换整组码', async () => {
    const oldCode = 'ABCD-EFGH-JKLM'
    const rig = setup({ row: makeRow([oldCode]) })

    const result = await rig.service.regenerateBackupCodes(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      { reauthToken: ticket, code: oldCode.toLowerCase() },
      EM,
    )

    expect(result.backupCodes).toHaveLength(10)
    expect(rig.cacheMfaService.claimTotpTimeStep).not.toHaveBeenCalled()
    expect(rig.row.backupCodesCiphertext).toHaveLength(10)
    expect(rig.enrollProof.consumeEnrollTicket).toHaveBeenCalledOnce()
  })

  it('tOTP 时间步重放 ⇒ 40000 且不消费票据 / 不替换备用码', async () => {
    const oldCode = 'ABCD-EFGH-JKLM'
    const rig = setup({ row: makeRow([oldCode]), claim: async () => false })
    const code = await generate({ strategy: 'totp', secret: SECRET })

    const error = await rig.service
      .regenerateBackupCodes(USER_ID, DEVICE_ID, SESSION_ID, { reauthToken: ticket, code }, EM)
      .catch((caught: unknown) => caught)

    expect(errorInfo(error).errCode).toBe(40000)
    expect(rig.enrollProof.consumeEnrollTicket).not.toHaveBeenCalled()
    expect(rig.repo.saveMfa).not.toHaveBeenCalled()
    expect(rig.row.backupCodesCiphertext).toHaveLength(1)
  })

  it('没有启用中的 TOTP 行 ⇒ 40401（不能用别的因子证明）', async () => {
    const rig = setup({ row: null })

    const error = await rig.service
      .regenerateBackupCodes(
        USER_ID,
        DEVICE_ID,
        SESSION_ID,
        { reauthToken: ticket, code: '123456' },
        EM,
      )
      .catch((caught: unknown) => caught)

    expect(errorInfo(error).errCode).toBe(40401)
    expect(rig.enrollProof.consumeEnrollTicket).not.toHaveBeenCalled()
    expect(rig.repo.saveMfa).not.toHaveBeenCalled()
  })
})

describe('tOTP 绑定时间步防重放（bind 与 verify 共用 factorId）', () => {
  const TICKET = 'enroll-reauth-ticket'

  function createBindRig(
    options: {
      claim?: () => Promise<boolean>
      existing?: boolean
      createError?: unknown
    } = {},
  ) {
    const created: Array<Record<string, unknown>> = []
    const claimSpy = vi.fn(options.claim ?? (async () => true))
    const consumeSpy = vi.fn(async () => undefined)
    const createMfa = vi.fn(async (payload: Record<string, unknown>) => {
      if (options.createError !== undefined) throw options.createError
      created.push(payload)
      return payload
    })
    const findTotpByUserIdAndDeviceId = vi.fn(async () =>
      options.existing === true ? { id: 'existing-totp-row' } : null,
    )
    const cacheMfaService = {
      getTotpCache: vi.fn(async () => `enc:${SECRET}`),
      claimTotpTimeStep: claimSpy,
      delTotpCache: vi.fn(async () => undefined),
      setVerificationTicket: vi.fn(async () => undefined),
    }
    const policy = {
      assertCanEnrollFactors: vi.fn(async (...args: unknown[]) => {
        if (args[4] === 'consume') {
          await consumeSpy()
          return { firstSetup: true }
        }
        return { firstSetup: true }
      }),
    }
    const repo = {
      findTotpByUserIdAndDeviceId,
      createMfa,
    }
    const service = new SysUserMfaTotpService(
      repo as never,
      { get: () => 'spec-app' } as never,
      cacheMfaService as never,
      helper,
      crypto as never,
      {} as never,
      {} as never,
      policy as never,
      {
        assertEnrollTicket: async () => undefined,
        consumeEnrollTicket: async () => undefined,
      },
    )
    return {
      service,
      created,
      claimSpy,
      consumeSpy,
      cacheMfaService,
      repo: { findTotpByUserIdAndDeviceId, createMfa },
    }
  }

  async function bindWith(
    rig: ReturnType<typeof createBindRig>,
    code: string,
    em: EntityManager = EM,
  ) {
    return withAfterCommitHooks(async () =>
      rig.service.bindTotp(
        USER_ID,
        DEVICE_ID,
        { name: 'spec', code, tempTotpId: `${USER_ID},${DEVICE_ID}` },
        { reauthToken: TICKET, sessionId: SESSION_ID },
        em,
      ),
    )
  }

  it('成功绑定：先原子认领时间步（factorId=预生成行 id），再消费票据并落库同 id', async () => {
    const rig = createBindRig()
    const code = await generate({ strategy: 'totp', secret: SECRET })

    const result = await bindWith(rig, code)

    expect(result.backupCodes).toHaveLength(10)
    expect(rig.created).toHaveLength(1)
    const payload = rig.created[0]!
    expect(typeof payload.id).toBe('string')
    expect(rig.claimSpy).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      payload.id,
      expect.any(Number),
      TOTP_REPLAY_TTL_SECONDS,
    )
    expect(rig.consumeSpy).toHaveBeenCalledOnce()
    expect(rig.cacheMfaService.delTotpCache).toHaveBeenCalledOnce()
  })

  it('绑定用过的码不能作为登录 verify 重放（同一 factorId 时间步已认领）', async () => {
    let claimed = false
    const claim = async () => {
      if (claimed) return false
      claimed = true
      return true
    }
    const bindRig = createBindRig({ claim })
    const code = await generate({ strategy: 'totp', secret: SECRET })
    await bindWith(bindRig, code)
    const payload = bindRig.created[0]!

    const verifyRig = setup({
      row: {
        id: payload.id as string,
        userId: USER_ID,
        type: 'totp',
        deviceId: DEVICE_ID,
        name: 'spec',
        status: true,
        totpSecretCiphertext: `enc:${SECRET}`,
        backupCodesCiphertext: payload.backupCodesCiphertext as string[],
        lastUsedAt: null,
      },
      claim,
    })
    const error = await verifyRig.service
      .verifyTotpOrBackupCode(USER_ID, code, EM)
      .catch((caught: unknown) => caught)
    expect(errorInfo(error).errCode).toBe(40000)
  })

  it('并发绑定同一时间步：仅单胜者落库 / 消费票据，另一路 40000', async () => {
    let claimed = false
    const claim = async () => {
      if (claimed) return false
      claimed = true
      return true
    }
    const rig = createBindRig({ claim })
    const code = await generate({ strategy: 'totp', secret: SECRET })

    const results = await Promise.allSettled([bindWith(rig, code), bindWith(rig, code)])

    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter(
      (item): item is PromiseRejectedResult => item.status === 'rejected',
    )
    expect(rejected).toHaveLength(1)
    expect(errorInfo(rejected[0]?.reason).errCode).toBe(40000)
    expect(rig.consumeSpy).toHaveBeenCalledOnce()
    expect(rig.created).toHaveLength(1)
  })

  it('重放（CAS 拒绝）⇒ 40000，不消费票据 / 不落库', async () => {
    const rig = createBindRig({ claim: async () => false })
    const code = await generate({ strategy: 'totp', secret: SECRET })

    const error = await bindWith(rig, code).catch((caught: unknown) => caught)

    expect(errorInfo(error).errCode).toBe(40000)
    expect(rig.consumeSpy).not.toHaveBeenCalled()
    expect(rig.created).toEqual([])
  })

  it('redis 故障 ⇒ fail-closed 50302，不消费票据 / 不落库', async () => {
    const rig = createBindRig({
      claim: async () => {
        throw new Error('redis unavailable')
      },
    })
    const code = await generate({ strategy: 'totp', secret: SECRET })

    const error = await bindWith(rig, code).catch((caught: unknown) => caught)

    expect(errorInfo(error).errCode).toBe(50302)
    expect(rig.consumeSpy).not.toHaveBeenCalled()
    expect(rig.created).toEqual([])
  })

  it('active 事务中先取 user+device advisory lock 再查重；锁后已存在 ⇒ 40000 alreadyBound，不烧票 / 不认领 / 不落库', async () => {
    const lockQuery = vi.fn(async () => undefined)
    const lockEm = {
      queryRunner: { isTransactionActive: true },
      query: lockQuery,
    } as unknown as EntityManager
    const rig = createBindRig({ existing: true })
    const code = await generate({ strategy: 'totp', secret: SECRET })

    const error = await bindWith(rig, code, lockEm).catch((caught: unknown) => caught)

    expect(errorInfo(error).errCode).toBe(40000)
    expect(errorInfo(error).errMsg).toBe('business.auth.mfa.totp.alreadyBound')
    expect(lockQuery).toHaveBeenCalledExactlyOnceWith(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`mfa.totp.bind:${USER_ID}:${DEVICE_ID}`],
    )
    expect(rig.repo.findTotpByUserIdAndDeviceId).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      DEVICE_ID,
      lockEm,
    )
    const lockOrder = lockQuery.mock.invocationCallOrder[0] ?? 0
    const checkOrder = rig.repo.findTotpByUserIdAndDeviceId.mock.invocationCallOrder[0] ?? 0
    expect(lockOrder).toBeLessThan(checkOrder)
    expect(rig.claimSpy).not.toHaveBeenCalled()
    expect(rig.consumeSpy).not.toHaveBeenCalled()
    expect(rig.created).toEqual([])
  })

  it('落库撞部分唯一索引 23505 ⇒ 受控 40000 alreadyBound（事务回滚不留重复行）', async () => {
    const duplicate = Object.assign(new Error('duplicate key value violates unique constraint'), {
      code: '23505',
      constraint: 'uq_user_mfa_totp_device',
    })
    const rig = createBindRig({ createError: duplicate })
    const code = await generate({ strategy: 'totp', secret: SECRET })

    const error = await bindWith(rig, code).catch((caught: unknown) => caught)

    expect(errorInfo(error).errCode).toBe(40000)
    expect(errorInfo(error).errMsg).toBe('business.auth.mfa.totp.alreadyBound')
    expect(rig.created).toEqual([])
  })
})

describe('verifyTotp trusted gating：备用码不授予设备信任', () => {
  const user = { userId: USER_ID, sid: SESSION_ID }

  it('totp + trusted=true ⇒ post-verification trusted=true', async () => {
    const post = { handlePostVerification: vi.fn(async () => ({ accessToken: 'at', jti: 'jti' })) }
    const rig = setup({ postVerification: post })
    const code = await generate({ strategy: 'totp', secret: SECRET })

    await rig.service.verifyTotp('jti-old', DEVICE_ID, user as never, { code, trusted: true }, EM)

    expect(post.handlePostVerification).toHaveBeenCalledExactlyOnceWith(
      true,
      'jti-old',
      SESSION_ID,
      USER_ID,
      DEVICE_ID,
      EM,
      'totp',
    )
  })

  it('备用码 + trusted=true ⇒ 忽略 trusted（传 false），但仍完成本次验证', async () => {
    const post = { handlePostVerification: vi.fn(async () => ({ accessToken: 'at', jti: 'jti' })) }
    const rig = setup({
      row: makeRow(['ABCD-EFGH-JKLM']),
      postVerification: post,
    })

    await rig.service.verifyTotp(
      'jti-old',
      DEVICE_ID,
      user as never,
      { code: 'ABCD-EFGH-JKLM', trusted: true },
      EM,
    )

    expect(post.handlePostVerification).toHaveBeenCalledExactlyOnceWith(
      false,
      'jti-old',
      SESSION_ID,
      USER_ID,
      DEVICE_ID,
      EM,
      'backup_code',
    )
  })
})
