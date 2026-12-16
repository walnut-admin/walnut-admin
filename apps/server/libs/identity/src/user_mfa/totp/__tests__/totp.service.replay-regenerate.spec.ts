import type { EntityManager } from 'typeorm'
import { Logger } from '@nestjs/common'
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
    {} as never,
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

describe('tOTP 时间步防重放（W-11）', () => {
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

describe('重新生成备用码（AU-09）', () => {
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
