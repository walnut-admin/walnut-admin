import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { AuthAuditService, AuthClientPolicyService } from '@walnut-server/auth'
import { AppTechRedisService } from '@walnut-server/cache'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import {
  generateSensitiveTicket,
  sensitiveTicketKey,
  sensitiveTicketUsedKey,
} from '@walnut-server/security'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract/response-code'
import { generate } from 'otplib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { AuthPolicyFixture } from '../helpers/auth-policy-fixtures'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  obtainOpaqueReauthTicket,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { createAuthPolicyFixture } from '../helpers/auth-policy-fixtures'
import { createApiApp } from '../helpers/create-api-app'
import { issueSensitiveTicketFromChallenge } from '../helpers/sensitive-ticket'

/**
 * 一次性高风险 step-up ticket 的绑定与原子消费专项（真实 HTTP + Redis）。
 * 覆盖：换 body/资源/端点/跨用户/跨设备(sid) → ticket_binding_mismatch；重放/过期/未知/缺票；
 * 并发抢同一票（1 成功 + ticket_replayed）；challenge 跨用户；消费即焚（业务失败也算用过）；
 * 旧 sensitive_op 不放行；审计事件不含 ticket 原文 / 验证码。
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

interface VerifyTicket {
  ticket: string
  expiresAt: number
}

type ApiResponse = Awaited<ReturnType<WalnutApiClient['root']>>

const VERIFY_PATH = '/security/sensitive/verify'
const STATUS_BASE = '/system/user/identity/status'

describe('Round7：一次性 step-up ticket 绑定 / 原子消费 / 重放 / 过期 / 跨用户', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let apiSecondDevice: WalnutApiClient
  let apiB: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  let fixtureA: WalnutRootUserFixture | null = null
  let fixtureB: WalnutRootUserFixture | null = null
  let totpSecret = ''
  let identityShared: SysUserIdentitySharedService
  let redis: ReturnType<AppTechRedisService['getClient']>
  let policyFixture: AuthPolicyFixture

  const emailA = `ticket-a-${seed8}@walnut.local`
  const emailB = `ticket-b-${seed8}@walnut.local`

  async function clearTotpReplayGuard(): Promise<void> {
    await api.cleanupWalnutCacheKeys(`AUTH:MFA:TOTP_STEP:${fixtureA!.userId}`)
  }

  async function currentTotp(): Promise<string> {
    return generate({ strategy: 'totp', secret: totpSecret })
  }

  function statusPath(type: 'emailAddress' | 'phoneNumber' = 'emailAddress'): string {
    return `${STATUS_BASE}/${type}/security`
  }

  async function requestStatus(
    client: WalnutApiClient = api,
    options: { type?: 'emailAddress' | 'phoneNumber'; body?: unknown; ticket?: string } = {},
  ): Promise<ApiResponse> {
    return client.root(
      'PUT',
      client.apiPath(statusPath(options.type ?? 'emailAddress')),
      options.body ?? { status: false },
      options.ticket === undefined ? {} : { 'X-Sign-Ticket': options.ticket },
    )
  }

  async function challengeFrom(
    client: WalnutApiClient = api,
    type: 'emailAddress' | 'phoneNumber' = 'emailAddress',
    body: unknown = { status: false },
  ): Promise<ChallengeMeta> {
    const res = await requestStatus(client, { type, body })
    const payload = bodyOf<null>(res)
    expect(payload.code).toBe(Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED)
    return payload.meta as unknown as ChallengeMeta
  }

  async function verifyWithTotp(
    challengeId: string,
    options: { operationType?: string; credential?: string } = {},
  ): Promise<ApiResponse> {
    await clearTotpReplayGuard()
    return api.root('POST', api.apiPath(VERIFY_PATH), {
      level: 'account_critical',
      operationType: options.operationType ?? 'email_status_toggle',
      method: 'mfa',
      credential: options.credential ?? (await currentTotp()),
      challengeId,
    })
  }

  /** 目标请求 → 40119 challenge → TOTP verify → 一次性 ticket。 */
  async function issueTicketForStatus(
    type: 'emailAddress' | 'phoneNumber' = 'emailAddress',
  ): Promise<{ ticket: string; challenge: ChallengeMeta }> {
    const challenge = await challengeFrom(api, type)
    const verifyRes = await verifyWithTotp(challenge.challengeId)
    expectOk(verifyRes, 'verify TOTP to issue ticket')
    const issued = bodyOf<VerifyTicket>(verifyRes).data
    return { ticket: issued.ticket, challenge }
  }

  async function createSecurityEmail(userId: string, email: string): Promise<void> {
    await identityShared.createIdentity(userId, 'emailAddress', 'security', email)
    await identityShared.verifyIdentity(userId, 'emailAddress', 'security')
  }

  beforeAll(async () => {
    app = await createApiApp()
    identityShared = app.get(SysUserIdentitySharedService)
    redis = app.get(AppTechRedisService).getClient()
    api = await WalnutApiClient.create(app)
    api.enableSensitiveAutoStepUp(false)

    // 默认策略 `onNewLogin=replace`（同端新登录替换旧会话）：跨设备用例需要两个并存会话，
    // 本 spec 临时改为 allow，afterAll reset 回基线；不影响其它 spec（fileParallelism=false）。
    policyFixture = await createAuthPolicyFixture({
      pg: api.pgDataSource,
      invalidate: (realm, clientType) =>
        app.get(AuthClientPolicyService).invalidate(realm, clientType),
    })

    await policyFixture.setColumns('admin', 'admin-web', { on_new_login: 'allow' })
    fixtureA = await registerRootUserFixture(app, api.pgDataSource, `ticket-a-${seed8}`, {
      seedSecurityEmail: false,
    })
    await createSecurityEmail(fixtureA.userId, emailA)
    const tokensA = await performHttpOpaqueLogin(api, app, fixtureA)
    api.setAuth(tokensA)
    await api.seedMfaVerifiedCache(fixtureA.userId)

    // 同一用户第二个设备 / 会话（用于跨 deviceId / sid 绑定校验）
    apiSecondDevice = await WalnutApiClient.create(app)
    apiSecondDevice.enableSensitiveAutoStepUp(false)
    const tokensA2 = await performHttpOpaqueLogin(apiSecondDevice, app, fixtureA)
    apiSecondDevice.setAuth(tokensA2)
    await apiSecondDevice.seedMfaVerifiedCache(fixtureA.userId)

    // 第二个用户（用于跨 userId / sid 绑定与 challenge 跨用户校验）
    apiB = await WalnutApiClient.create(app)
    apiB.enableSensitiveAutoStepUp(false)
    fixtureB = await registerRootUserFixture(app, apiB.pgDataSource, `ticket-b-${seed8}`, {
      seedSecurityEmail: false,
    })
    await createSecurityEmail(fixtureB.userId, emailB)
    const tokensB = await performHttpOpaqueLogin(apiB, app, fixtureB)
    apiB.setAuth(tokensB)
    await apiB.seedMfaVerifiedCache(fixtureB.userId)

    // A 绑定 TOTP（绑定链本身复用已有 reauth + TOTP 页面；不在这里重复测绑定语义）
    const enrollTicket = await obtainOpaqueReauthTicket(api, app, fixtureA)
    const gen = await api.root('POST', api.apiPath('/system/user/mfa/totp/generate'), {
      reauthToken: enrollTicket,
    })
    expectOk(gen, 'totp generate')
    const generated = bodyOf<{ secret: string; totpId: string }>(gen).data
    totpSecret = generated.secret
    const bind = await api.root('POST', api.apiPath('/system/user/mfa/totp/bind'), {
      name: 'ticket-binding-spec',
      code: await currentTotp(),
      tempTotpId: generated.totpId,
      reauthToken: enrollTicket,
    })
    expectOk(bind, 'totp bind')
  })

  afterAll(async () => {
    if (api !== undefined && fixtureA !== null && fixtureB !== null) {
      await policyFixture?.reset()
      await api.pgDataSource.query('DELETE FROM sys_user_mfa WHERE user_id = $1', [fixtureA.userId])
      await api.pgDataSource.query(
        'DELETE FROM sys_user_identity WHERE user_id = ANY($1::uuid[])',
        [[fixtureA.userId, fixtureB.userId]],
      )
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [
        [fixtureA.userId, fixtureB.userId],
      ])
      await cleanupRootUserFixture(api.pgDataSource, fixtureA)
      await cleanupRootUserFixture(api.pgDataSource, fixtureB)
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        [api.deviceId, apiSecondDevice.deviceId, apiB.deviceId],
      ])
      await api.cleanupWalnutCacheKeys(
        seed8,
        api.deviceId,
        apiSecondDevice.deviceId,
        apiB.deviceId,
        fixtureA.userId,
        fixtureB.userId,
      )
    }
    await app.close()
  })

  it('换 body：ticket 绑定初始 body；换 body → ticket_binding_mismatch 且票焚；再打原 body → ticket_replayed', async () => {
    const challenge = await challengeFrom(api, 'emailAddress', { status: false })
    const verifyRes = await verifyWithTotp(challenge.challengeId)
    expectOk(verifyRes, 'verify for body-binding test')
    const { ticket } = bodyOf<VerifyTicket>(verifyRes).data

    // 换 body（同样的端点 / 参数 / 用户 / 设备，只有 body 不同）
    const tampered = await requestStatus(api, {
      body: { status: true },
      ticket,
    })
    const tamperedBody = bodyOf<null>(tampered)
    expect(tamperedBody.code).toBe(Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED)
    expect((tamperedBody.meta as { reason?: string }).reason).toBe('ticket_binding_mismatch')

    // 票已焚：原 body 再带同一 ticket 也不能用
    const replay = await requestStatus(api, { body: { status: false }, ticket })
    expect(bodyOf(replay).code).toBe(Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED)
    expect((bodyOf<null>(replay).meta as { reason?: string }).reason).toBe('ticket_replayed')
  })

  it('换资源：同一 action（status/:type/:purpose）换 type → ticket_binding_mismatch', async () => {
    // 给 A 一个 security phone（不影响可用方式；只为让 phoneNumber 资源合法存在）
    await identityShared.createIdentity(
      fixtureA!.userId,
      'phoneNumber',
      'security',
      `139${seed8.replaceAll('-', '').slice(0, 8)}`,
    )
    await identityShared.verifyIdentity(fixtureA!.userId, 'phoneNumber', 'security')

    const { ticket } = await issueTicketForStatus('emailAddress')

    const otherResource = await requestStatus(api, {
      type: 'phoneNumber',
      body: { status: false },
      ticket,
    })
    const body = bodyOf<null>(otherResource)
    expect(body.code).toBe(Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED)
    expect((body.meta as { reason?: string }).reason).toBe('ticket_binding_mismatch')
  })

  it('换端点：status 的 ticket 打 unbind（action / operationType 不同）→ ticket_binding_mismatch', async () => {
    const { ticket } = await issueTicketForStatus('emailAddress')

    const otherEndpoint = await api.root(
      'DELETE',
      api.apiPath('/system/user/identity/unbind/phoneNumber/security'),
      undefined,
      { 'X-Sign-Ticket': ticket },
    )
    const body = bodyOf<null>(otherEndpoint)
    expect(body.code).toBe(Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED)
    expect((body.meta as { reason?: string }).reason).toBe('ticket_binding_mismatch')
  })

  it('跨用户：A 的 ticket 被 B 使用 → ticket_binding_mismatch（B 有自己的会话也无效）', async () => {
    const { ticket } = await issueTicketForStatus('emailAddress')

    const crossUser = await requestStatus(apiB, { body: { status: false }, ticket })
    const body = bodyOf<null>(crossUser)
    expect(body.code).toBe(Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED)
    expect((body.meta as { reason?: string }).reason).toBe('ticket_binding_mismatch')
  })

  it('跨设备 / 跨会话：A 在设备 1 的 ticket 被 A 在设备 2（不同 deviceId / sid）使用 → ticket_binding_mismatch', async () => {
    const { ticket } = await issueTicketForStatus('emailAddress')

    expect(apiSecondDevice.deviceId).not.toBe(api.deviceId)
    const crossDevice = await requestStatus(apiSecondDevice, {
      body: { status: false },
      ticket,
    })
    const body = bodyOf<null>(crossDevice)
    expect(body.code).toBe(Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED)
    expect((body.meta as { reason?: string }).reason).toBe('ticket_binding_mismatch')
  })

  it('过期：ticket 记录 expiresAt 已过 → ticket_expired；不存在（未来有效期随机票）→ ticket_unknown', async () => {
    const challenge = await challengeFrom(api)
    const expiredTicket = await issueSensitiveTicketFromChallenge(app, challenge.challengeId, {
      expiresAt: Date.now() - 1_000,
    })
    expect(expiredTicket).not.toBeNull()

    const expired = await requestStatus(api, { ticket: expiredTicket! })
    const expiredBody = bodyOf<null>(expired)
    expect(expiredBody.code).toBe(Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED)
    expect((expiredBody.meta as { reason?: string }).reason).toBe('ticket_expired')

    const unknownTicket = generateSensitiveTicket(Date.now() + 45_000)
    const unknown = await requestStatus(api, { ticket: unknownTicket })
    const unknownBody = bodyOf<null>(unknown)
    expect(unknownBody.code).toBe(Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED)
    expect((unknownBody.meta as { reason?: string }).reason).toBe('ticket_unknown')
  })

  it('并发抢同一张票：恰好一个成功、另一个 ticket_replayed；ticket key 删除 + 墓碑写入', async () => {
    const { ticket } = await issueTicketForStatus('emailAddress')
    expect(await redis.exists(sensitiveTicketKey(ticket))).toBe(1)

    // 两个并发重放（同一 ticket / 同一 body / 同一会话）—— Redis Lua 单线程串行化：
    // 第一个 GET→DEL→SET 墓碑，第二个只看到墓碑 → replayed。
    const [first, second] = await Promise.all([
      requestStatus(api, { body: { status: false }, ticket }),
      requestStatus(api, { body: { status: false }, ticket }),
    ])
    const bodies = [bodyOf<null>(first), bodyOf<null>(second)]
    const codes = bodies.map((b) => b.code).sort((a, b) => a - b)
    expect(codes).toEqual([Code.SUCCESS, Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED])

    const rejected = bodies.find(
      (b) => b.code === Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )
    expect((rejected?.meta as { reason?: string } | undefined)?.reason).toBe('ticket_replayed')

    expect(await redis.exists(sensitiveTicketKey(ticket))).toBe(0)
    expect(await redis.exists(sensitiveTicketUsedKey(ticket))).toBe(1)
  })

  it('challenge 跨用户：B 拿 A 的 challengeId verify → 40000 challengeMismatch；A 仍可原 challenge 成功', async () => {
    const challenge = await challengeFrom(api)
    const cross = await apiB.root('POST', apiB.apiPath(VERIFY_PATH), {
      level: 'account_critical',
      operationType: 'email_status_toggle',
      method: 'email',
      credential: '000000',
      challengeId: challenge.challengeId,
    })
    const crossBody = bodyOf<null>(cross)
    expect(crossBody.code).toBe(Code.BAD_REQUEST)
    expect((crossBody as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.sensitiveChallengeMismatch',
    )

    // 跨用户失败不消费 challenge；A 仍可完成验证
    const okRes = await verifyWithTotp(challenge.challengeId)
    expectOk(okRes, 'A verifies own challenge after B mismatch attempt')
    expect(bodyOf<VerifyTicket>(okRes).data.ticket).toMatch(/^st_/)
  })

  it('消费即焚（业务失败也算用过）：keep-one 40000 后同一 ticket 不能再用 → ticket_replayed', async () => {
    // A 只有 password 登录方式 → 解绑 password 必被 keep-one 拒绝（业务 40000）。
    const denied = await api.root(
      'DELETE',
      api.apiPath('/system/user/identity/unbind/password/login'),
    )
    const meta = bodyOf<null>(denied).meta as unknown as ChallengeMeta
    expect(meta.operationType).toBe('identity_manage')

    const verifyRes = await verifyWithTotp(meta.challengeId, { operationType: 'identity_manage' })
    expectOk(verifyRes, 'verify for identity_manage')
    const { ticket } = bodyOf<VerifyTicket>(verifyRes).data

    const businessFail = await api.root(
      'DELETE',
      api.apiPath('/system/user/identity/unbind/password/login'),
      undefined,
      { 'X-Sign-Ticket': ticket },
    )
    const failBody = bodyOf<null>(businessFail)
    expect(failBody.code).toBe(Code.BAD_REQUEST)
    expect((failBody as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.unbindAtLeastOneLoginMethodRequired',
    )

    // ticket 已在业务 handler 之前被消费：同请求再带同 ticket → replayed，而不是再次 40000
    const again = await api.root(
      'DELETE',
      api.apiPath('/system/user/identity/unbind/password/login'),
      undefined,
      { 'X-Sign-Ticket': ticket },
    )
    const againBody = bodyOf<null>(again)
    expect(againBody.code).toBe(Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED)
    expect((againBody.meta as { reason?: string }).reason).toBe('ticket_replayed')
  })

  it('旧 15 分钟设备级授权键不再放行：手工种 sensitive_op 后仍 40119 ticket_missing', async () => {
    const legacyKey = `sensitive_op:${fixtureA!.userId}:${api.deviceId}:account_critical`
    await redis.setEx(
      legacyKey,
      900,
      JSON.stringify({
        operationType: 'email_status_toggle',
        verifyMethod: 'mfa',
        grantedAt: Date.now(),
        expiresAt: Date.now() + 900_000,
      }),
    )
    try {
      const challenge = await challengeFrom(api)
      expect(challenge.reason).toBe('ticket_missing')
      expect(
        await redis.exists(`sensitive_op:${fixtureA!.userId}:${api.deviceId}:account_critical`),
      ).toBe(1)
    } finally {
      await redis.del(legacyKey)
    }
  })

  it('审计：sensitive_ticket 事件覆盖 challenge/issue/consume/失败原因，且不记录 ticket 原文 / 验证码', async () => {
    const spy = vi.spyOn(AuthAuditService.prototype, 'emit')
    try {
      const { ticket } = await issueTicketForStatus('emailAddress')

      // 第一次带票重放 → 成功（并写入 ticket_consumed 审计）
      const consumed = await requestStatus(api, { body: { status: false }, ticket })
      expectOk(consumed, 'first ticket replay consumes the ticket')

      // 重放（已消费）→ failure reason ticket_replayed
      const replay = await requestStatus(api, { body: { status: false }, ticket })
      expect(bodyOf(replay).code).toBe(Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED)

      const events = spy.mock.calls
        .map(([event]) => event as unknown as Record<string, unknown>)
        .filter((event) => event.type === 'sensitive_ticket')
      expect(events.length).toBeGreaterThan(0)
      expect(events).toContainEqual(
        expect.objectContaining({ outcome: 'success', reason: 'challenge_issued' }),
      )
      expect(events).toContainEqual(
        expect.objectContaining({ outcome: 'success', reason: 'ticket_issued' }),
      )
      expect(events).toContainEqual(
        expect.objectContaining({ outcome: 'success', reason: 'ticket_consumed' }),
      )
      expect(events).toContainEqual(
        expect.objectContaining({ outcome: 'failure', reason: 'ticket_replayed' }),
      )

      const serialized = JSON.stringify(events)
      expect(serialized).not.toContain(ticket)
      expect(serialized).not.toContain('sensitive_op:')
      // 审计里不出现 TOTP 验证码值：meta 仅含哈希 / 枚举 / action
      expect(serialized).not.toMatch(/credential/i)
    } finally {
      spy.mockRestore()
    }
  })
})
