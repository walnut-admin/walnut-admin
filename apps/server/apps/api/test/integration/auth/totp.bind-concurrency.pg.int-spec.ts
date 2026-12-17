import type { INestApplication } from '@nestjs/common'
import type { AuthPasswordService } from '@walnut-server/auth'
import type { DataSource } from 'typeorm'
import { randomUUID } from 'node:crypto'
import { AppTechCacheMfaService } from '@walnut-server/cache'
import { AppTechCryptoService } from '@walnut-server/crypto'
import { withQueryRunnerTransaction } from '@walnut-server/db'
import {
  SysUserMfaTotpService,
  WALNUT_ADMIN_IDENTITY_MFA_ENROLL_PROOF,
} from '@walnut-server/identity'
import { generate, generateSecret } from 'otplib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  createIntegrationApp,
  getWalnutPgAdminDataSource,
  getWalnutPgDataSource,
} from '../helpers/create-integration-app'

/**
 * TOTP 并发绑定（真实 PG + Redis）：
 * - 两个不同且有效的 MFA_ENROLL ticket 并发 bind 同一 user/device：advisory lock 串行化 +
 *   部分唯一索引兜底 ⇒ 恰一成功、另一受控 40000 alreadyBound；只落一行；败者票据未消费；
 * - 错码 / Redis 故障路径：事务回滚无行，且票据未消费；
 * - 同一绑定时同码的登录 verify 防重放仍由 factorId=行 id 时间步认领守护（既有单测覆盖）。
 */

const SESSION_ID = 'a'.repeat(32)

function errInfo(error: unknown): { errCode?: number; errMsg?: string } {
  return (
    (error as { getResponse?: () => { errCode?: number; errMsg?: string } })?.getResponse?.() ?? {}
  )
}

function wrongTotp(token: string): string {
  return String((Number(token) + 1) % 1_000_000).padStart(6, '0')
}

describe('TOTP 并发绑定（真实 PG + Redis）', () => {
  let app: INestApplication
  let adminPg: DataSource
  let appPg: DataSource
  let totpService: SysUserMfaTotpService
  let cacheMfaService: AppTechCacheMfaService
  let cryptoService: AppTechCryptoService
  let passwordService: AuthPasswordService
  const createdUserIds: string[] = []

  async function seedUser(): Promise<string> {
    const rows: Array<{ id: string }> = await adminPg.query(
      `INSERT INTO sys_user (user_name) VALUES ($1) RETURNING id`,
      [`totp-conc-${randomUUID().slice(0, 12)}`],
    )
    const id = rows[0]!.id
    createdUserIds.push(id)
    return id
  }

  async function seedSecret(
    userId: string,
    deviceId: string,
  ): Promise<{ secret: string; code: string }> {
    const secret = generateSecret()
    const encrypted = cryptoService.encrypt(secret, 'crypto.mfaKey')
    await cacheMfaService.setTotpCache(userId, deviceId, encrypted)
    const code = await generate({ strategy: 'totp', secret })
    return { secret, code }
  }

  async function issueEnrollTicket(userId: string, deviceId: string): Promise<string> {
    const { reauthToken } = await passwordService.issueReauthTicket(
      userId,
      deviceId,
      SESSION_ID,
      'mfa-enroll',
    )
    return reauthToken
  }

  async function bindInTransaction(
    userId: string,
    deviceId: string,
    ticket: string,
    code: string,
    name: string,
  ) {
    return withQueryRunnerTransaction(
      appPg,
      async (manager) =>
        totpService.bindTotp(
          userId,
          deviceId,
          { name, code, tempTotpId: `${userId},${deviceId}` },
          { reauthToken: ticket, sessionId: SESSION_ID },
          manager,
        ),
      { afterCommitHooks: true },
    )
  }

  async function countTotp(userId: string): Promise<number> {
    const rows: Array<{ c: number }> = await adminPg.query(
      `SELECT count(*)::int AS c FROM sys_user_mfa WHERE user_id = $1 AND type = 'totp'`,
      [userId],
    )
    return rows[0]?.c ?? 0
  }

  async function ticketState(userId: string, deviceId: string, ticket: string) {
    try {
      await passwordService.assertEnrollTicket(userId, deviceId, SESSION_ID, ticket)
      return 'valid'
    } catch (error) {
      return errInfo(error).errCode === 40103 ? 'consumed' : `error:${String(error)}`
    }
  }

  beforeAll(async () => {
    app = await createIntegrationApp()
    adminPg = getWalnutPgAdminDataSource(app)
    appPg = getWalnutPgDataSource(app)
    totpService = app.get(SysUserMfaTotpService)
    cacheMfaService = app.get(AppTechCacheMfaService)
    cryptoService = app.get(AppTechCryptoService)
    passwordService = app.get<AuthPasswordService>(WALNUT_ADMIN_IDENTITY_MFA_ENROLL_PROOF)
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    if (adminPg !== undefined && createdUserIds.length > 0) {
      await adminPg.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [createdUserIds])
    }
    if (app !== undefined) {
      await app.close()
    }
  })

  it('两个不同有效 ticket 并发 bind：恰一成功、一受控 40000 alreadyBound，只落一行，败者票未消费', async () => {
    const userId = await seedUser()
    const deviceId = `d1_${randomUUID().replaceAll('-', '')}`
    const { code } = await seedSecret(userId, deviceId)
    const ticketA = await issueEnrollTicket(userId, deviceId)
    const ticketB = await issueEnrollTicket(userId, deviceId)

    const results = await Promise.allSettled([
      bindInTransaction(userId, deviceId, ticketA, code, 'conc-a'),
      bindInTransaction(userId, deviceId, ticketB, code, 'conc-b'),
    ])

    const fulfilled = results.filter((item) => item.status === 'fulfilled')
    const rejected = results.filter(
      (item): item is PromiseRejectedResult => item.status === 'rejected',
    )
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(errInfo(rejected[0]?.reason).errCode).toBe(40000)
    expect(errInfo(rejected[0]?.reason).errMsg).toBe('business.auth.mfa.totp.alreadyBound')

    expect(await countTotp(userId)).toBe(1)
    const states = await Promise.all([
      ticketState(userId, deviceId, ticketA),
      ticketState(userId, deviceId, ticketB),
    ])
    // 胜者票已原子消费；败者票仍在（受控冲突不烧票）
    expect(states.sort()).toEqual(['consumed', 'valid'])
  })

  it('错码 ⇒ 40000 verifyCodeError：不落行、不消费票据', async () => {
    const userId = await seedUser()
    const deviceId = `d1_${randomUUID().replaceAll('-', '')}`
    const { code } = await seedSecret(userId, deviceId)
    const ticket = await issueEnrollTicket(userId, deviceId)

    const error = await bindInTransaction(
      userId,
      deviceId,
      ticket,
      wrongTotp(code),
      'wrong-code',
    ).catch((caught: unknown) => caught)

    expect(errInfo(error).errCode).toBe(40000)
    expect(errInfo(error).errMsg).toBe('business.auth.verifyCodeError')
    expect(await countTotp(userId)).toBe(0)
    expect(await ticketState(userId, deviceId, ticket)).toBe('valid')
  })

  it('Redis 时间步认领故障 ⇒ fail-closed 50302：事务回滚不落行、不消费票据', async () => {
    const userId = await seedUser()
    const deviceId = `d1_${randomUUID().replaceAll('-', '')}`
    const { code } = await seedSecret(userId, deviceId)
    const ticket = await issueEnrollTicket(userId, deviceId)
    vi.spyOn(cacheMfaService, 'claimTotpTimeStep').mockRejectedValueOnce(
      new Error('redis unavailable'),
    )

    const error = await bindInTransaction(userId, deviceId, ticket, code, 'redis-down').catch(
      (caught: unknown) => caught,
    )

    expect(errInfo(error).errCode).toBe(50302)
    expect(await countTotp(userId)).toBe(0)
    expect(await ticketState(userId, deviceId, ticket)).toBe('valid')
  })
})
