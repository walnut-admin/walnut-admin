import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { AppTechRedisService } from '@walnut-server/cache'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { sensitiveTicketKey } from '@walnut-server/security'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { generate } from 'otplib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  obtainOpaqueReauthTicket,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * C10-1 + Round7：敏感操作 TOTP 全链（真实 HTTP）。
 *
 * Round7 起 40119 后不再写 15 分钟 `sensitive_op:*` 设备级授权：守卫在 40119 meta 里给出
 * **绑定本次请求的 challengeId** → `POST /security/sensitive/verify`（带 challengeId）校验 TOTP /
 * 备用码 → 返回一次性 `{ ticket, expiresAt }`（TTL 45s，Redis 只存 hash）→ 目标请求带
 * `X-Sign-Ticket` 重放**一次**（原子消费、消费即焚）。重放同一 ticket → 40119
 * `meta.reason=ticket_replayed`，不循环。
 */

interface ChallengeMeta {
  needsVerification: boolean
  availableMethods: string[]
  preferredMethod: string
  level: string
  operationType: string
  challengeId: string
  challengeExpiresAt: number
  reason: string
}

type ApiResponse = Awaited<ReturnType<WalnutApiClient['root']>>

interface VerifyTicket {
  ticket: string
  expiresAt: number
}

describe('C10-1 + Round7：敏感操作 TOTP 一次性 ticket 全链（40119 → verify → ticket → 原子消费）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  let fixture: WalnutRootUserFixture | null = null
  let identityShared: SysUserIdentitySharedService

  let totpSecret = ''
  let backupCodes: string[] = []

  const securityEmail = `sens-totp-${seed8}@walnut.local`
  const securityPhone = `138${seed8.replaceAll('-', '').slice(0, 8)}`

  async function activeLegacyGrant(): Promise<boolean> {
    const redis = app.get(AppTechRedisService).getClient()
    return (
      (await redis.exists(`sensitive_op:${fixture!.userId}:${api.deviceId}:account_critical`)) === 1
    )
  }

  /** 绑定码已认领当前时间步（不可重放）；独立用例复用同时间步时先清本用户防重放键 */
  async function clearTotpReplayGuard(): Promise<void> {
    await api.cleanupWalnutCacheKeys(`AUTH:MFA:TOTP_STEP:${fixture!.userId}`)
  }

  /** 生成一枚当前有效的 TOTP（与服务端 otplib 同库同版本） */
  async function currentTotp(): Promise<string> {
    return generate({ strategy: 'totp', secret: totpSecret })
  }

  /** 保证「错码」必定错：当前正确码 +1（回绕） */
  async function wrongTotp(): Promise<string> {
    const token = await currentTotp()
    return String((Number(token) + 1) % 1_000_000).padStart(6, '0')
  }

  async function createSecurityIdentity(
    type: 'emailAddress' | 'phoneNumber',
    identifier: string,
  ): Promise<void> {
    await identityShared.createIdentity(fixture!.userId, type, 'security', identifier)
    await identityShared.verifyIdentity(fixture!.userId, type, 'security')
  }

  function ticketHeader(ticket?: string): Record<string, string> {
    return ticket === undefined ? {} : { 'X-Sign-Ticket': ticket }
  }

  async function unbindSecurityEmail(ticket?: string): Promise<ApiResponse> {
    return api.root(
      'DELETE',
      api.apiPath('/system/user/identity/unbind/emailAddress/security'),
      undefined,
      ticketHeader(ticket),
    )
  }

  async function unbindSecurityPhone(ticket?: string): Promise<ApiResponse> {
    return api.root(
      'DELETE',
      api.apiPath('/system/user/identity/unbind/phoneNumber/security'),
      undefined,
      ticketHeader(ticket),
    )
  }

  async function verifySensitive(
    challengeId: string,
    credential: string,
    method: 'mfa' | 'email' = 'mfa',
    operationType = 'identity_manage',
  ): Promise<ApiResponse> {
    return api.root('POST', api.apiPath('/security/sensitive/verify'), {
      level: 'account_critical',
      operationType,
      method,
      credential,
      challengeId,
    })
  }

  function challengeOf(res: ApiResponse): ChallengeMeta {
    const body = bodyOf<null>(res)
    expect(body.code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )
    return body.meta as unknown as ChallengeMeta
  }

  async function securityIdentityRows(type: 'emailAddress' | 'phoneNumber'): Promise<number> {
    const rows: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
      [fixture!.userId, type, 'security'],
    )
    return rows[0]?.c ?? 0
  }

  async function remainingBackupCodes(): Promise<number> {
    const rows: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT cardinality(backup_codes_ciphertext)::int AS c FROM sys_user_mfa WHERE user_id = $1 AND type = $2',
      [fixture!.userId, 'totp'],
    )
    return rows[0]?.c ?? 0
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    api.enableSensitiveAutoStepUp(false)
    identityShared = app.get(SysUserIdentitySharedService)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `sens-totp-${seed8}`, {
      seedSecurityEmail: false,
    })

    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)
  })

  afterAll(async () => {
    if (api !== undefined && fixture !== null) {
      await app
        .get(AppTechRedisService)
        .getClient()
        .del(`sensitive_op:${fixture.userId}:${api.deviceId}:account_critical`)
      await api.pgDataSource.query('DELETE FROM sys_user_mfa WHERE user_id = $1', [fixture.userId])
      await api.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [
        fixture.userId,
      ])
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(api.pgDataSource, fixture)
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(seed8, api.deviceId, fixture.userId)
    }
    await app.close()
  })

  it('绑定 TOTP：generate 拿真 secret → otplib 现算码 → bind 返回 10 枚备用码', async () => {
    const enrollTicket = await obtainOpaqueReauthTicket(api, app, fixture!)

    const gen = await api.root('POST', api.apiPath('/system/user/mfa/totp/generate'), {
      reauthToken: enrollTicket,
    })
    expectOk(gen, 'totp generate')

    const generated = bodyOf<{ secret: string; totpId: string }>(gen).data
    totpSecret = generated.secret
    expect(totpSecret).toMatch(/^[A-Z2-7]+$/i)

    const bind = await api.root('POST', api.apiPath('/system/user/mfa/totp/bind'), {
      name: 'sens-totp-spec',
      code: await currentTotp(),
      tempTotpId: generated.totpId,
      reauthToken: enrollTicket,
    })
    expectOk(bind, 'totp bind')

    backupCodes = bodyOf<{ backupCodes: string[] }>(bind).data.backupCodes
    expect(backupCodes).toHaveLength(10)
  })

  it('发起敏感操作（无 ticket）→ 40119：challengeId + 绑定元数据（mfa 可在可用方式中）', async () => {
    await createSecurityIdentity('emailAddress', securityEmail)

    const denied = await unbindSecurityEmail()
    const challenge = challengeOf(denied)
    expect(challenge.needsVerification).toBe(true)
    expect(challenge.level).toBe('account_critical')
    expect(challenge.operationType).toBe('identity_manage')
    // 无 ticket 首腿：reason=ticket_missing，且返回新的 challengeId（绑定本次请求）
    expect(challenge.reason).toBe('ticket_missing')
    expect(challenge.challengeId).toMatch(/^sc_[\w-]{22}$/)
    expect(challenge.challengeExpiresAt).toBeGreaterThan(Date.now())
    // C10-1：已绑定 TOTP ⇒ mfa 进入可用方式；sms/email 原逻辑并存
    expect(challenge.availableMethods).toContain('email')
    expect(challenge.availableMethods).toContain('mfa')
    expect(challenge.availableMethods.indexOf('mfa')).toBeGreaterThan(
      challenge.availableMethods.indexOf('email'),
    )
    expect(challenge.preferredMethod).toBe('email')

    // 旧 15 分钟设备级授权不再存在
    expect(await activeLegacyGrant()).toBe(false)
    expect(await securityIdentityRows('emailAddress')).toBe(1)
  })

  it('P2-1：邮箱开关（EMAIL_STATUS_TOGGLE）→ 40119 的 availableMethods 含 mfa、不含 sms', async () => {
    const denied = await api.root(
      'PUT',
      api.apiPath('/system/user/identity/status/emailAddress/security'),
      { status: false },
    )
    const challenge = challengeOf(denied)
    expect(challenge.needsVerification).toBe(true)
    expect(challenge.level).toBe('account_critical')
    expect(challenge.operationType).toBe('email_status_toggle')
    expect(challenge.availableMethods).toContain('email')
    expect(challenge.availableMethods).toContain('mfa')
    expect(challenge.availableMethods).not.toContain('sms')
    expect(challenge.challengeId).toMatch(/^sc_/)
    expect(await activeLegacyGrant()).toBe(false)
    expect(await securityIdentityRows('emailAddress')).toBe(1)
  })

  it('verify 错码（带 challengeId）→ 40000 verificationFailed、不发 ticket、challenge 可原地重试', async () => {
    const denied = await unbindSecurityEmail()
    const challenge = challengeOf(denied)

    const res = await verifySensitive(challenge.challengeId, await wrongTotp())
    const body = bodyOf<null>(res)
    expect(body.code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    expect((body as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.verificationFailed',
    )
    expect(await activeLegacyGrant()).toBe(false)

    const redis = app.get(AppTechRedisService).getClient()
    expect(await redis.exists(`SECURITY:SENSITIVE:CHALLENGE:${challenge.challengeId}`)).toBe(1)

    // 同一 challenge 仍可用正确码完成验证（错码不消费 challenge）
    await clearTotpReplayGuard()
    const okRes = await verifySensitive(challenge.challengeId, await currentTotp())
    expectOk(okRes, 'sensitive verify retry on same challenge')
    const issued = bodyOf<VerifyTicket>(okRes).data
    expect(issued.ticket).toMatch(/^st_/)
    expect(issued.expiresAt).toBeGreaterThan(Date.now())
    expect(await redis.exists(sensitiveTicketKey(issued.ticket))).toBe(1)
    // 旧 15 分钟设备级授权键不写
    expect(await activeLegacyGrant()).toBe(false)
    // challenge 已消费（同 challenge 不能再次领票）
    expect(await redis.exists(`SECURITY:SENSITIVE:CHALLENGE:${challenge.challengeId}`)).toBe(0)

    // 拿这张票重放目标请求 → 成功（业务腿真实执行）
    const ok = await unbindSecurityEmail(issued.ticket)
    expectOk(ok, 'unbind security email with one-time ticket')
    expect(await securityIdentityRows('emailAddress')).toBe(0)

    // 同一 ticket 再重放 → 40119 reason=ticket_replayed（票据已焚；客户端不再自动循环）
    const replay = await unbindSecurityEmail(issued.ticket)
    const replayChallenge = challengeOf(replay)
    expect(replayChallenge.reason).toBe('ticket_replayed')
    expect(replayChallenge.challengeId).toMatch(/^sc_/)
    expect(await securityIdentityRows('emailAddress')).toBe(0)
  })

  it('备用码脏格式（小写 / 空格分段）→ 归一化后通过；命中即消费（列表递减、二次同码 40000）', async () => {
    await createSecurityIdentity('phoneNumber', securityPhone)

    const denied = await unbindSecurityPhone()
    const challenge = challengeOf(denied)
    expect(challenge.reason).toBe('ticket_missing')

    const usedCode = backupCodes[0]!
    // 归一化语义与登录链同源：大小写 / 分隔符都不敏感
    const dirtyCode = usedCode.replaceAll('-', ' ').toLowerCase()

    const verifyRes = await verifySensitive(challenge.challengeId, dirtyCode, 'mfa')
    expectOk(verifyRes, 'sensitive verify with backup code')
    const issued = bodyOf<VerifyTicket>(verifyRes).data
    expect(issued.ticket).toMatch(/^st_/)

    const replay = await unbindSecurityPhone(issued.ticket)
    expectOk(replay, 'unbind security phone with backup-code ticket')
    expect(await securityIdentityRows('phoneNumber')).toBe(0)
    expect(await remainingBackupCodes()).toBe(9)

    // 一次性：同一枚备用码再次提交（新 challenge）⇒ 40000，不发票
    const reuseChallenge = challengeOf(await unbindSecurityPhone())
    const reuse = await verifySensitive(reuseChallenge.challengeId, usedCode, 'mfa')
    expect(bodyOf(reuse).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    expect((bodyOf(reuse) as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.verificationFailed',
    )
    expect(await remainingBackupCodes()).toBe(9)
  })

  it('TOTP-only 用户（安全身份已解绑）check level=financial → 仅 mfa（不因缺 sms 而 noVerifyMethodAvailable）', async () => {
    const res = await api.root('GET', api.apiPath('/security/sensitive/check?level=financial'))
    expectOk(res, 'sensitive check financial totp-only')

    const data = bodyOf<{
      needsVerification: boolean
      availableMethods?: string[]
      preferredMethod?: string
    }>(res).data
    // ticket 语义：check 恒为需要验证（不存在设备级持久授权），只供能力探测
    expect(data.needsVerification).toBe(true)
    expect(data.availableMethods).toEqual(['mfa'])
    expect(data.preferredMethod).toBe('mfa')
  })

  it('P2-2：TOTP 停用（status=false）⇒ 40119 不含 mfa；直接提交 mfa 40000 且不发 ticket', async () => {
    await createSecurityIdentity('emailAddress', `sens-totp-off-${seed8}@walnut.local`)
    await api.pgDataSource.query(
      `UPDATE sys_user_mfa SET status = false WHERE user_id = $1 AND type = 'totp'`,
      [fixture!.userId],
    )

    const denied = await api.root(
      'PUT',
      api.apiPath('/system/user/identity/status/emailAddress/security'),
      { status: false },
    )
    const challenge = challengeOf(denied)
    expect(challenge.operationType).toBe('email_status_toggle')
    expect(challenge.availableMethods).toEqual(['email'])
    expect(challenge.availableMethods).not.toContain('mfa')
    expect(challenge.preferredMethod).toBe('email')

    // 直接提交 mfa（即使 credential 是当前有效 TOTP）⇒ 40000，且不发 ticket
    const direct = await api.root('POST', api.apiPath('/security/sensitive/verify'), {
      level: 'account_critical',
      operationType: 'email_status_toggle',
      method: 'mfa',
      credential: await currentTotp(),
      challengeId: challenge.challengeId,
    })
    const directBody = bodyOf<null>(direct)

    expect(directBody.code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    expect((directBody as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.verifyMethodNotAllowed',
    )
    expect(await activeLegacyGrant()).toBe(false)
  })
})
