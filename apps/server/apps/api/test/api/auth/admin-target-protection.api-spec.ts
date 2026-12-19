import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import type { SeedPermissionChainFixture } from '../helpers/seed-permissions'
import { randomUUID } from 'node:crypto'
import * as opaque from '@serenity-kit/opaque'
import { AuthAuditService } from '@walnut-server/auth'
import { AppTechRedisService } from '@walnut-server/cache'
import { SysUserIdentitySharedService, SysUserSharedService } from '@walnut-server/identity'
import {
  SystemPermissions,
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut/contract'
import { DataScope } from '@walnut/contract/data-scope'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { generate } from 'otplib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  obtainOpaqueReauthTicket,
  performHttpOpaqueLogin,
  registerRootUserFixture,
  WALNUT_DEFAULT_VISITOR_ROLE_UUID,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'
import { cleanupPermissionChainSeed, seedPermissionChainUser } from '../helpers/seed-permissions'

/**
 * 高角色/安全用户目标保护（真实 HTTP 全链）。
 *
 * 攻击面：持 `system:user:pass:update` + 数据权限 ALL 的非 root 管理员，若只按
 * 「描述符覆盖目标」判定，就能改/清 root 口令、重置 root 锁屏。统一判据
 * `DataScopeService.assertTargetUserProtected`：目标含 root/developer 或命中
 * safe user id → 仅 root 操作者可通过；自操作与普通目标不受影响。
 * 覆盖 OPAQUE 管理端改密 start/清密、锁屏重置、`SysUserCrudService.update`。
 */

describe('目标保护：非 root ALL 管理员不能操作 root 目标；root 操作者与普通目标不受影响', () => {
  let app: NestExpressApplication
  let actorClient: WalnutApiClient
  let rootClient: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []

  let actorFixture: SeedPermissionChainFixture
  let rootActorFixture: WalnutRootUserFixture
  let rootTargetFixture: WalnutRootUserFixture
  let normalTargetId = ''
  /** root 操作者的 TOTP secret（真实走 /security/sensitive/verify 完成 step-up） */
  let rootTotpSecret = ''

  /**
   * 2B：审计断言。`restoreMocks: true` 会在每个用例前恢复 spy，所以**每个用例内**
   * 现装现用；`emit` 保留原实现（日志照常），只用来断言字段。
   */
  function captureAudit() {
    return vi.spyOn(AuthAuditService.prototype, 'emit')
  }

  function adminSensitiveEvents(
    spy: ReturnType<typeof captureAudit>,
  ): Array<Record<string, unknown>> {
    const calls = spy.mock.calls as unknown as Array<[Record<string, unknown>]>
    return calls.map((call) => call[0]).filter((event) => event.type === 'admin_sensitive')
  }

  function expectStepUpRequiredAudit(spy: ReturnType<typeof captureAudit>, targetUserId: string) {
    const denials = adminSensitiveEvents(spy).filter((event) => event.outcome === 'failure')

    expect(denials.length).toBeGreaterThanOrEqual(1)
    expect(denials[0]).toMatchObject({
      actorId: rootActorFixture.userId,
      targetUserId,
      reason: 'step-up-required',
      meta: {
        operation: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
        level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
      },
    })
    expect(JSON.stringify(denials[0])).not.toMatch(/password|secret|jti|token/i)
  }

  /**
   * Round7：root 完成一次真实的 step-up —— 目标请求先拿 40119 challengeId，
   * 再用 TOTP + challengeId 调 `/security/sensitive/verify` 换一次性 ticket
   * （不直接写 Redis 授权键 —— 验证链与 challenge 绑定本身也要被覆盖）。
   */
  async function issueTicketForChallenge(
    client: WalnutApiClient,
    challengeId: string,
    operationType: string = WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
  ): Promise<string> {
    // TOTP 时间步重放守卫：多例连续 step-up 会复用同一 30s 时间步，清掉本用户的
    // 防重放键后再现算码（重放拒绝语义由 user-mfa-backup-codes spec 单独覆盖）。
    await client.cleanupWalnutCacheKeys(`AUTH:MFA:TOTP_STEP:${rootActorFixture.userId}`)
    const res = await client.root('POST', client.apiPath('/security/sensitive/verify'), {
      level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
      operationType,
      method: 'mfa',
      credential: await generate({ strategy: 'totp', secret: rootTotpSecret }),
      challengeId,
    })
    expectOk(res, 'root completes step-up via TOTP')
    return bodyOf<{ ticket: string }>(res).data.ticket
  }

  /**
   * 走完整的一次性 ticket 流程：目标请求（无票）→ 读取 40119 meta.challengeId →
   * TOTP verify 换 ticket → 带 `X-Sign-Ticket` 重放一次（一次性，消费即焚）。
   */
  async function rootWithStepUp(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'GET',
    url: string,
    body?: unknown,
  ) {
    const first = await rootClient.root(method, url, body)
    const firstBody = bodyOf(first)
    if (
      firstBody.code !==
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED
    ) {
      return first
    }
    const challengeId = (firstBody.meta as { challengeId?: string }).challengeId
    expect(challengeId).toMatch(/^sc_/)
    const ticket = await issueTicketForChallenge(rootClient, challengeId!)
    return rootClient.root(method, url, body, { 'X-Sign-Ticket': ticket })
  }

  function registrationRequest(): string {
    return opaque.client.startRegistration({ password: `Target-${randomUUID()}#71` })
      .registrationRequest
  }

  async function updatePasswordStart(
    client: WalnutApiClient,
    targetId: string,
  ): Promise<{ code: number }> {
    const res = await client.root(
      'POST',
      client.apiPath('/auth/opaque/admin/password/update/start'),
      { id: targetId, start: registrationRequest() },
    )
    return { code: bodyOf(res).code }
  }

  beforeAll(async () => {
    app = await createApiApp()

    // 非 root 管理员：ALL 数据权限 + 口令管理 / 用户更新 / 锁屏重置权限点
    actorClient = await WalnutApiClient.create(app)
    deviceIds.push(actorClient.deviceId)
    actorFixture = await seedPermissionChainUser(app, actorClient.pgDataSource, {
      userNamePrefix: `p1-2-actor-${seed8}`,
      grantedPermissions: [
        SystemPermissions.USER.PASS.UPDATE,
        SystemPermissions.USER.PASS.CLEAR,
        SystemPermissions.USER.UPDATE,
        SystemPermissions.USER.DELETE,
        SystemPermissions.USER.LOCK.RESET,
      ],
      dataScope: DataScope.ALL,
    })
    actorClient.setAuth(await performHttpOpaqueLogin(actorClient, app, actorFixture))
    await actorClient.seedMfaVerifiedCache(actorFixture.userId)

    // root 操作者 + root 目标（两个独立用户，共用 seed root 角色行）
    rootClient = await WalnutApiClient.create(app)
    // 本 spec 断言未 step-up → 40119 并手工走真实 TOTP 换票；关闭自动补票。
    rootClient.enableSensitiveAutoStepUp(false)
    deviceIds.push(rootClient.deviceId)
    rootActorFixture = await registerRootUserFixture(
      app,
      rootClient.pgDataSource,
      `p1-2-root-actor-${seed8}`,
      { seedSecurityEmail: false },
    )
    rootTargetFixture = await registerRootUserFixture(
      app,
      rootClient.pgDataSource,
      `p1-2-root-target-${seed8}`,
      { seedSecurityEmail: false },
    )
    rootClient.setAuth(await performHttpOpaqueLogin(rootClient, app, rootActorFixture))
    await rootClient.seedMfaVerifiedCache(rootActorFixture.userId)

    // 2B：root 操作者必须有一个可用的 step-up 通道，否则 40119 会被
    // 「noVerifyMethodAvailable」的 40000 前置拦掉（无法进入挑战）。安全邮箱即可。
    const identityShared = app.get(SysUserIdentitySharedService)
    await identityShared.createIdentity(
      rootActorFixture.userId,
      'emailAddress',
      'security',
      `p1-2-root-actor-${seed8}@walnut.local`,
    )
    await identityShared.verifyIdentity(rootActorFixture.userId, 'emailAddress', 'security')

    // 2B：给 root 操作者绑定 TOTP，后续 step-up 走真实 verify 端点（不是直接写授权键）。
    // 首绑要求 MFA_ENROLL 再认证 ticket（旧口令 OPAQUE 交换）。
    const enrollTicket = await obtainOpaqueReauthTicket(rootClient, app, rootActorFixture)

    const totpGenerate = await rootClient.root(
      'POST',
      rootClient.apiPath('/system/user/mfa/totp/generate'),
      { reauthToken: enrollTicket },
    )
    expectOk(totpGenerate, 'root totp generate')
    const generatedTotp = bodyOf<{ secret: string; totpId: string }>(totpGenerate).data
    rootTotpSecret = generatedTotp.secret

    const totpBind = await rootClient.root(
      'POST',
      rootClient.apiPath('/system/user/mfa/totp/bind'),
      {
        name: 'p1-2-root-step-up',
        code: await generate({ strategy: 'totp', secret: rootTotpSecret }),
        tempTotpId: generatedTotp.totpId,
        reauthToken: enrollTicket,
      },
    )
    expectOk(totpBind, 'root totp bind')

    // 普通目标：visitor 兜底角色，不在受保护集合内
    const userShared = app.get(SysUserSharedService)
    await actorClient.pgDataSource.query(
      'INSERT INTO sys_role (id, role_name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
      [WALNUT_DEFAULT_VISITOR_ROLE_UUID, `p1-2-visitor-${seed8}`],
    )
    const normalTarget = await userShared.createForAuthUser(
      { userName: `p1-2-normal-target-${seed8}` },
      actorClient.pgDataSource.manager,
    )
    normalTargetId = normalTarget.id
  })

  afterAll(async () => {
    if (actorClient !== undefined) {
      if (normalTargetId !== '') {
        await actorClient.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [normalTargetId])
      }

      if (rootActorFixture !== undefined && rootTargetFixture !== undefined) {
        await actorClient.pgDataSource.query('DELETE FROM sys_user_mfa WHERE user_id = $1', [
          rootActorFixture.userId,
        ])
        await actorClient.pgDataSource.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [
          [rootActorFixture.userId, rootTargetFixture.userId],
        ])
        await cleanupRootUserFixture(actorClient.pgDataSource, rootActorFixture)

        await cleanupPermissionChainSeed(actorClient, [actorFixture], deviceIds)
        await actorClient.cleanupWalnutCacheKeys(
          seed8,
          ...deviceIds,
          rootActorFixture.userId,
          rootTargetFixture.userId,
          normalTargetId,
        )
      }
    }
    await app?.close()
  })

  it('非 root + ALL：改 root 口令 update/start → 40105', async () => {
    expect((await updatePasswordStart(actorClient, rootTargetFixture.userId)).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
    )
  })

  it('非 root + ALL：清 root 口令 → 40105', async () => {
    const res = await actorClient.root(
      'POST',
      actorClient.apiPath('/auth/opaque/admin/password/clear'),
      { id: rootTargetFixture.userId },
    )
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })

  it('非 root + ALL：重置 root 锁屏 → 40105', async () => {
    const res = await actorClient.root(
      'PUT',
      actorClient.apiPath(`/system/user/lock/reset/${rootTargetFixture.userId}`),
    )
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })

  it('非 root + ALL：update root 账号安全字段（status）→ 40105，且不落库', async () => {
    const res = await actorClient.root(
      'PUT',
      actorClient.apiPath(`/system/user/${rootTargetFixture.userId}`),
      { status: false },
    )
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    const rows: Array<{ status: boolean }> = await actorClient.pgDataSource.query(
      'SELECT status FROM sys_user WHERE id = $1',
      [rootTargetFixture.userId],
    )
    expect(rows[0]?.status).toBe(true)
  })

  it('非 root + ALL：删除 root 账号 → 40105，且目标仍在', async () => {
    const res = await actorClient.root(
      'DELETE',
      actorClient.apiPath(`/system/user/${rootTargetFixture.userId}`),
    )
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    const rows: Array<{ id: string }> = await actorClient.pgDataSource.query(
      'SELECT id FROM sys_user WHERE id = $1',
      [rootTargetFixture.userId],
    )
    expect(rows).toHaveLength(1)
  })

  it('root 操作 root：未 step-up 改密 → 40119，meta 与客户端协议同形，审计留痕', async () => {
    const spy = captureAudit()
    const res = await rootClient.root(
      'POST',
      rootClient.apiPath('/auth/opaque/admin/password/update/start'),
      { id: rootTargetFixture.userId, start: registrationRequest() },
    )
    const body = bodyOf<null>(res)

    expect(body.code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )
    expect(body.meta).toMatchObject({
      needsVerification: true,
      level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
      operationType: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
    })
    expect((body.meta as { availableMethods?: string[] }).availableMethods).toBeInstanceOf(Array)
    expectStepUpRequiredAudit(spy, rootTargetFixture.userId)
  })

  it('root 操作 root：未 step-up 清密 → 40119，审计留痕', async () => {
    const spy = captureAudit()
    const res = await rootClient.root(
      'POST',
      rootClient.apiPath('/auth/opaque/admin/password/clear'),
      { id: rootTargetFixture.userId },
    )

    expect(bodyOf(res).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )
    expectStepUpRequiredAudit(spy, rootTargetFixture.userId)
  })

  it('root 操作 root：未 step-up 重置锁屏 → 40119，审计留痕', async () => {
    const spy = captureAudit()
    const res = await rootClient.root(
      'PUT',
      rootClient.apiPath(`/system/user/lock/reset/${rootTargetFixture.userId}`),
    )

    expect(bodyOf(res).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )
    expectStepUpRequiredAudit(spy, rootTargetFixture.userId)
  })

  it('root 操作 root：未 step-up 禁用 → 40119，审计留痕', async () => {
    const spy = captureAudit()
    const res = await rootClient.root(
      'PUT',
      rootClient.apiPath(`/system/user/${rootTargetFixture.userId}`),
      { status: false },
    )

    expect(bodyOf(res).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )
    expectStepUpRequiredAudit(spy, rootTargetFixture.userId)
  })

  it('旧 15 分钟设备级授权键（sensitive_op:*）不再放行：手工种入后仍 40119（必须 ticket）', async () => {
    const redis = app.get(AppTechRedisService).getClient()
    const legacyKey = `sensitive_op:${rootActorFixture.userId}:${rootClient.deviceId}:admin_critical`
    await redis.setEx(
      legacyKey,
      900,
      JSON.stringify({
        operationType: 'user_admin_manage',
        verifyMethod: 'email',
        grantedAt: Date.now(),
        expiresAt: Date.now() + 900_000,
      }),
    )
    try {
      const res = await rootClient.root(
        'PUT',
        rootClient.apiPath(`/system/user/${rootTargetFixture.userId}`),
        { status: false },
      )
      const body = bodyOf<null>(res)
      expect(body.code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
      )
      expect((body.meta as { reason?: string }).reason).toBe('ticket_missing')
      expect((body.meta as { challengeId?: string }).challengeId).toMatch(/^sc_/)
    } finally {
      await redis.del(legacyKey)
    }
  })

  it('root 操作 root：普通字段更新（status: true）不触发 step-up → 20000，且不产生 admin_sensitive', async () => {
    const spy = captureAudit()
    const res = await rootClient.root(
      'PUT',
      rootClient.apiPath(`/system/user/${rootTargetFixture.userId}`),
      { status: true },
    )
    expectOk(res, 'root updates protected target without disabling')
    expect(adminSensitiveEvents(spy)).toEqual([])
  })

  it('root 操作 root：step-up 后改密 → 20000，且审计记录通过事件', async () => {
    const spy = captureAudit()

    const res = await rootWithStepUp(
      'POST',
      rootClient.apiPath('/auth/opaque/admin/password/update/start'),
      { id: rootTargetFixture.userId, start: registrationRequest() },
    )
    expectOk(res, 'root updates another root password start after step-up')
    expect(typeof bodyOf<string>(res).data).toBe('string')

    expect(adminSensitiveEvents(spy)).toContainEqual(
      expect.objectContaining({
        outcome: 'success',
        actorId: rootActorFixture.userId,
        targetUserId: rootTargetFixture.userId,
        reason: 'step-up-passed',
      }),
    )
  })

  it('root 操作 root：step-up 后清密 → 20000，业务审计带机器原因', async () => {
    const spy = captureAudit()
    const res = await rootWithStepUp(
      'POST',
      rootClient.apiPath('/auth/opaque/admin/password/clear'),
      { id: rootTargetFixture.userId, reason: '工单 SEC-7' },
    )
    expectOk(res, 'root clears protected target password after step-up')

    expect(adminSensitiveEvents(spy)).toContainEqual(
      expect.objectContaining({
        outcome: 'success',
        actorId: rootActorFixture.userId,
        targetUserId: rootTargetFixture.userId,
        reason: '工单 SEC-7',
        meta: { operation: 'password-clear' },
      }),
    )
  })

  it('root 操作 root：step-up 后重置锁屏 → 20000，业务审计带 query reason', async () => {
    const spy = captureAudit()
    const res = await rootWithStepUp(
      'PUT',
      rootClient.apiPath(`/system/user/lock/reset/${rootTargetFixture.userId}?reason=ops-reset`),
    )
    expectOk(res, 'root resets protected target lock after step-up')

    expect(adminSensitiveEvents(spy)).toContainEqual(
      expect.objectContaining({
        outcome: 'success',
        targetUserId: rootTargetFixture.userId,
        reason: 'ops-reset',
        meta: { operation: 'lock-reset' },
      }),
    )
  })

  it('root 操作 root：step-up 后禁用 → 20000，随后恢复启用', async () => {
    const spy = captureAudit()
    const disable = await rootWithStepUp(
      'PUT',
      rootClient.apiPath(`/system/user/${rootTargetFixture.userId}`),
      { status: false },
    )
    expectOk(disable, 'root disables protected target after step-up')

    expect(adminSensitiveEvents(spy)).toContainEqual(
      expect.objectContaining({
        outcome: 'success',
        targetUserId: rootTargetFixture.userId,
        reason: 'admin-user-disable',
        meta: { operation: 'user-disable' },
      }),
    )

    const enable = await rootClient.root(
      'PUT',
      rootClient.apiPath(`/system/user/${rootTargetFixture.userId}`),
      { status: true },
    )
    expectOk(enable, 'root re-enables protected target')
  })

  it('普通目标不受影响：root 改普通用户口令 update/start → 20000（不要求 step-up）', async () => {
    const res = await rootClient.root(
      'POST',
      rootClient.apiPath('/auth/opaque/admin/password/update/start'),
      { id: normalTargetId, start: registrationRequest() },
    )
    expectOk(res, 'root updates normal target password start without step-up')
  })

  it('普通目标不受影响：非 root + ALL 改普通用户口令 update/start → 20000', async () => {
    const res = await actorClient.root(
      'POST',
      actorClient.apiPath('/auth/opaque/admin/password/update/start'),
      { id: normalTargetId, start: registrationRequest() },
    )
    expectOk(res, 'non-root updates normal target password start')
    expect(typeof bodyOf<string>(res).data).toBe('string')
  })

  it('普通目标不受影响：非 root + ALL 重置普通用户锁屏 → 20000', async () => {
    const res = await actorClient.root(
      'PUT',
      actorClient.apiPath(`/system/user/lock/reset/${normalTargetId}`),
    )
    expectOk(res, 'non-root resets normal target lock')
    expect(bodyOf<boolean>(res).data).toBe(true)
  })
})
