import type { ExecutionContext } from '@nestjs/common'
import { WalnutAdminAuthAuditEvent } from '@walnut-server/auth'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionSensitiveVerificationFailed,
} from '@walnut-server/exceptions/business/auth'
import { hashSensitiveRequestBody } from '@walnut-server/security/sensitive/sensitive-ticket'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardSensitiveTarget } from '../sensitive-target.guard'

/**
 * 2B：高角色目标 step-up 条件守卫（Round7：一次性 ticket 绑定本次请求）。
 *
 * 语义（与硬闸并存，不放松）：
 * - 非 root 操作者操作受保护目标 → 本守卫**放行**，由既有
 *   `DataScopeService.assertTargetUserProtected` 抛 40105（step-up 不豁免硬拒绝）。
 * - root 操作者操作受保护目标（且非本人）→ 要求绑定本次请求的一次性 `X-Sign-Ticket`；
 *   缺失 / 过期 / 重放 / 绑定不符 → 40119 + 新 challengeId（meta 与 sensitive.guard 同形）。
 * - 目标不是受保护用户 / 没有目标 id（批量操作）→ 直接放行，不误伤。
 */

const ACTOR = '11111111-1111-4111-8111-111111111111'
const TARGET = '22222222-2222-4222-8222-222222222222'
const DEVICE = 'd1_00000000000000000000000000000000'
const SID = 'sid-target-1'
const CHALLENGE_ID = 'sc_aaaaaaaaaaaaaaaaaaaaaa'

const OPTIONS = {
  level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
  type: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
} as const

const DISABLE_OPTIONS = { ...OPTIONS, onlyWhenDisabling: true } as const

function createGuard(options?: {
  metadata?: typeof OPTIONS | undefined
  ticketAllowed?: boolean
  reason?: string
  rootActor?: boolean
  protectedTarget?: boolean
}) {
  const mocks = {
    consumeTicket: vi.fn(async (..._args: unknown[]) =>
      options?.ticketAllowed === true
        ? { ok: true, record: {} }
        : { ok: false, reason: options?.reason ?? 'ticket_missing' },
    ),
    getUserAvailableMethods: vi.fn(async () => ['email', 'mfa']),
    issueChallenge: vi.fn(async () => ({
      challengeId: CHALLENGE_ID,
      expiresAt: Date.now() + 120_000,
      ttlSeconds: 120,
    })),
    isRootActor: vi.fn(async () => options?.rootActor ?? true),
    isProtectedTargetUser: vi.fn(async () => options?.protectedTarget ?? true),
    emit: vi.fn(),
  }

  const guard = new WalnutAdminGuardSensitiveTarget(
    {
      consumeTicket: mocks.consumeTicket,
      getUserAvailableMethods: mocks.getUserAvailableMethods,
      issueChallenge: mocks.issueChallenge,
    } as never,
    {
      isRootActor: mocks.isRootActor,
      isProtectedTargetUser: mocks.isProtectedTargetUser,
    } as never,
    { emit: mocks.emit } as never,
    {
      get: () => (options !== undefined && 'metadata' in options ? options.metadata : OPTIONS),
    } as never,
  )

  return { guard, mocks }
}

function contextOf(request: Record<string, unknown>): ExecutionContext {
  return {
    getHandler: () => function sensitiveTargetSpecHandler() {},
    getClass: () => class SensitiveTargetSpecController {},
    switchToHttp: () => ({ getRequest: () => request }),
  } as never
}

function baseRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    method: 'PUT',
    path: `/api/v1/system/user/${TARGET}`,
    route: { path: '/api/v1/system/user/:id' },
    user: { userId: ACTOR, sid: SID, realm: 'admin', ct: 'admin-web' },
    params: { id: TARGET },
    query: {},
    body: { status: false },
    headers: {},
    signedCookies: { [WalnutAdminConstCookieKeys.DEVICE_ID]: DEVICE },
    ...overrides,
  }
}

function responseMeta(error: unknown): Record<string, unknown> {
  return (error as { getResponse: () => { meta?: Record<string, unknown> } }).getResponse()
    .meta as Record<string, unknown>
}

describe('sensitiveTargetGuard：放行面（不误伤）', () => {
  it('没有装饰器元数据 → 放行', async () => {
    const { guard, mocks } = createGuard({ metadata: undefined })

    await expect(guard.canActivate(contextOf(baseRequest()))).resolves.toBe(true)
    expect(mocks.isProtectedTargetUser).not.toHaveBeenCalled()
    expect(mocks.consumeTicket).not.toHaveBeenCalled()
  })

  it('没有登录用户 → 40101', async () => {
    const { guard } = createGuard()

    await expect(
      guard.canActivate(contextOf(baseRequest({ user: undefined }))),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
  })

  it('没有目标 id（批量 / 列表端点）→ 放行且不消费 ticket', async () => {
    const { guard, mocks } = createGuard()

    await expect(guard.canActivate(contextOf(baseRequest({ params: {}, body: {} })))).resolves.toBe(
      true,
    )
    expect(mocks.consumeTicket).not.toHaveBeenCalled()
    expect(mocks.emit).not.toHaveBeenCalled()
  })

  it('目标不是受保护用户 → 放行（普通目标保持现状）', async () => {
    const { guard, mocks } = createGuard({ protectedTarget: false })

    await expect(guard.canActivate(contextOf(baseRequest()))).resolves.toBe(true)
    expect(mocks.consumeTicket).not.toHaveBeenCalled()
  })

  it('操作者不是 root → 放行给既有 40105 硬闸（step-up 不豁免）', async () => {
    const { guard, mocks } = createGuard({ rootActor: false })

    await expect(guard.canActivate(contextOf(baseRequest()))).resolves.toBe(true)
    expect(mocks.isProtectedTargetUser).not.toHaveBeenCalled()
    expect(mocks.consumeTicket).not.toHaveBeenCalled()
  })

  it('actor === target（自操作）→ 放行', async () => {
    const { guard, mocks } = createGuard()

    await expect(
      guard.canActivate(contextOf(baseRequest({ params: { userId: ACTOR } }))),
    ).resolves.toBe(true)
    expect(mocks.consumeTicket).not.toHaveBeenCalled()
  })

  it('onlyWhenDisabling + body.status !== false → 放行（普通更新不触发 step-up）', async () => {
    const { guard, mocks } = createGuard({ metadata: DISABLE_OPTIONS })

    await expect(
      guard.canActivate(contextOf(baseRequest({ params: { id: TARGET }, body: { status: true } }))),
    ).resolves.toBe(true)
    expect(mocks.consumeTicket).not.toHaveBeenCalled()
  })
})

describe('sensitiveTargetGuard：root + 受保护目标 → 一次性 ticket', () => {
  it('无 ticket → 40119，meta 带新 challengeId / reason / level / operationType / availableMethods', async () => {
    const { guard, mocks } = createGuard({ ticketAllowed: false })

    let error: unknown
    try {
      await guard.canActivate(contextOf(baseRequest()))
    } catch (caught) {
      error = caught
    }

    expect(error).toBeInstanceOf(WalnutAdminExceptionSensitiveVerificationFailed)
    expect(responseMeta(error)).toMatchObject({
      needsVerification: true,
      level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
      operationType: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
      availableMethods: ['email', 'mfa'],
      preferredMethod: 'email',
      challengeId: CHALLENGE_ID,
      reason: 'ticket_missing',
    })
    expect(mocks.issueChallenge).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: ACTOR,
        deviceId: DEVICE,
        sid: SID,
        realm: 'admin',
        level: OPTIONS.level,
        operationType: OPTIONS.type,
        action: 'PUT /api/v1/system/user/:id',
      }),
    )
  })

  it('ticket 绑定本次请求：consumeTicket 收到 user/device/sid/realm/action/resourceHash/bodyHash', async () => {
    const { guard, mocks } = createGuard({ ticketAllowed: false })

    await expect(guard.canActivate(contextOf(baseRequest()))).rejects.toBeInstanceOf(
      WalnutAdminExceptionSensitiveVerificationFailed,
    )

    const calls = mocks.consumeTicket.mock.calls as unknown as Array<
      [
        unknown,
        Record<string, unknown> | undefined,
        { level: string; operationType: string } | undefined,
      ]
    >
    const [ticket, binding, options] = calls[0] ?? []
    expect(ticket).toBeUndefined()
    expect(binding).toMatchObject({
      userId: ACTOR,
      deviceId: DEVICE,
      sid: SID,
      realm: 'admin',
      action: 'PUT /api/v1/system/user/:id',
    })
    expect(binding?.bodyHash).toBe(hashSensitiveRequestBody({ status: false }))
    expect(binding?.resourceHash).toMatch(/^[0-9a-f]{64}$/)
    expect(options).toEqual({ level: OPTIONS.level, operationType: OPTIONS.type })
  })

  it('带 X-Sign-Ticket 且 consume 成功 → 放行（不创建新 challenge）', async () => {
    const { guard, mocks } = createGuard({ ticketAllowed: true })

    await expect(
      guard.canActivate(contextOf(baseRequest({ headers: { 'x-sign-ticket': 'st_test-ticket' } }))),
    ).resolves.toBe(true)
    expect(mocks.consumeTicket).toHaveBeenCalledWith('st_test-ticket', expect.any(Object), {
      level: OPTIONS.level,
      operationType: OPTIONS.type,
    })
    expect(mocks.issueChallenge).not.toHaveBeenCalled()
  })

  it.each(['ticket_replayed', 'ticket_expired', 'ticket_binding_mismatch', 'ticket_unknown'])(
    'ticket 失败原因 %s → 40119 meta.reason 原样透传（供客户端区分提示）',
    async (reason) => {
      const { guard } = createGuard({ ticketAllowed: false, reason })

      let error: unknown
      try {
        await guard.canActivate(
          contextOf(baseRequest({ headers: { 'x-sign-ticket': 'st_some-ticket' } })),
        )
      } catch (caught) {
        error = caught
      }
      expect(error).toBeInstanceOf(WalnutAdminExceptionSensitiveVerificationFailed)
      expect(responseMeta(error)).toMatchObject({ reason })
    },
  )

  it('params.id / body.id 与 params.userId 同口径解析目标', async () => {
    for (const request of [
      baseRequest({ params: { id: TARGET } }),
      baseRequest({ params: {}, body: { id: TARGET } }),
      baseRequest({ params: { userId: TARGET } }),
    ]) {
      const { guard, mocks } = createGuard({ ticketAllowed: false })

      await expect(guard.canActivate(contextOf(request))).rejects.toBeInstanceOf(
        WalnutAdminExceptionSensitiveVerificationFailed,
      )
      expect(mocks.isProtectedTargetUser).toHaveBeenCalledWith(TARGET)
    }
  })

  it('onlyWhenDisabling + body.status === false → 触发 step-up', async () => {
    const { guard, mocks } = createGuard({ metadata: DISABLE_OPTIONS, ticketAllowed: false })

    await expect(
      guard.canActivate(
        contextOf(baseRequest({ params: { id: TARGET }, body: { status: false } })),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSensitiveVerificationFailed)
    expect(mocks.consumeTicket).toHaveBeenCalledTimes(1)
  })

  it("onlyWhenDisabling + body.status === 'false'（guard 早于 pipe）→ 同样触发 step-up", async () => {
    const { guard } = createGuard({ metadata: DISABLE_OPTIONS, ticketAllowed: false })

    await expect(
      guard.canActivate(
        contextOf(baseRequest({ params: { id: TARGET }, body: { status: 'false' } })),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSensitiveVerificationFailed)
  })
})

describe('sensitiveTargetGuard：审计（actor / target / reason，不记 secret）', () => {
  it('拒绝 → admin_sensitive failure，字段完整', async () => {
    const { guard, mocks } = createGuard({ ticketAllowed: false })

    await expect(guard.canActivate(contextOf(baseRequest()))).rejects.toBeInstanceOf(
      WalnutAdminExceptionSensitiveVerificationFailed,
    )

    expect(mocks.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: WalnutAdminAuthAuditEvent.ADMIN_SENSITIVE,
        outcome: 'failure',
        actorId: ACTOR,
        targetUserId: TARGET,
        reason: 'step-up-required',
        meta: {
          operation: OPTIONS.type,
          level: OPTIONS.level,
        },
      }),
    )
  })

  it('通过 → admin_sensitive success，reason=step-up-passed', async () => {
    const { guard, mocks } = createGuard({ ticketAllowed: true })

    await expect(
      guard.canActivate(contextOf(baseRequest({ headers: { 'x-sign-ticket': 'st_test-ticket' } }))),
    ).resolves.toBe(true)

    expect(mocks.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: WalnutAdminAuthAuditEvent.ADMIN_SENSITIVE,
        outcome: 'success',
        actorId: ACTOR,
        targetUserId: TARGET,
        reason: 'step-up-passed',
      }),
    )
  })
})
