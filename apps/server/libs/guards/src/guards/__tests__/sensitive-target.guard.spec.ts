import type { ExecutionContext } from '@nestjs/common'
import { WalnutAdminAuthAuditEvent } from '@walnut-server/auth'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionSensitiveVerificationFailed,
} from '@walnut-server/exceptions/business/auth'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardSensitiveTarget } from '../sensitive-target.guard'

/**
 * 2B：高角色目标 step-up 条件守卫。
 *
 * 语义（与硬闸并存，不放松）：
 * - 非 root 操作者操作受保护目标 → 本守卫**放行**，由既有
 *   `DataScopeService.assertTargetUserProtected` 抛 40105（step-up 不豁免硬拒绝）。
 * - root 操作者操作受保护目标（且非本人）→ 要求同一 level 下 operationType 匹配的
 *   sensitive 授权；缺失 / 不匹配 → 40119，meta 与现有 sensitive.guard 同形。
 * - 目标不是受保护用户 / 没有目标 id（批量操作）→ 直接放行，不误伤。
 */

const ACTOR = '11111111-1111-4111-8111-111111111111'
const TARGET = '22222222-2222-4222-8222-222222222222'
const DEVICE = 'd1_00000000000000000000000000000000'

const OPTIONS = {
  level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
  type: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
} as const

const DISABLE_OPTIONS = { ...OPTIONS, onlyWhenDisabling: true } as const

interface IGuardMocks {
  hasPermissionForOperation: ReturnType<typeof vi.fn>
  checkVerificationStatus: ReturnType<typeof vi.fn>
  isRootActor: ReturnType<typeof vi.fn>
  isProtectedTargetUser: ReturnType<typeof vi.fn>
  emit: ReturnType<typeof vi.fn>
}

function createGuard(options?: {
  metadata?: typeof OPTIONS | undefined
  hasPermission?: boolean
  rootActor?: boolean
  protectedTarget?: boolean
}) {
  const mocks: IGuardMocks = {
    hasPermissionForOperation: vi.fn(async () => options?.hasPermission ?? false),
    checkVerificationStatus: vi.fn(async () => ({
      needsVerification: true,
      availableMethods: ['email', 'mfa'],
      preferredMethod: 'email',
    })),
    isRootActor: vi.fn(async () => options?.rootActor ?? true),
    isProtectedTargetUser: vi.fn(async () => options?.protectedTarget ?? true),
    emit: vi.fn(),
  }

  const guard = new WalnutAdminGuardSensitiveTarget(
    {
      hasPermissionForOperation: mocks.hasPermissionForOperation,
      checkVerificationStatus: mocks.checkVerificationStatus,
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
    switchToHttp: () => ({ getRequest: () => request }),
  } as never
}

function baseRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    user: { userId: ACTOR },
    params: { userId: TARGET },
    body: {},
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
  })

  it('没有登录用户 → 40101', async () => {
    const { guard } = createGuard()

    await expect(
      guard.canActivate(contextOf(baseRequest({ user: undefined }))),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
  })

  it('没有目标 id（批量 / 列表端点）→ 放行且不查 sensitive', async () => {
    const { guard, mocks } = createGuard()

    await expect(guard.canActivate(contextOf(baseRequest({ params: {}, body: {} })))).resolves.toBe(
      true,
    )
    expect(mocks.hasPermissionForOperation).not.toHaveBeenCalled()
    expect(mocks.emit).not.toHaveBeenCalled()
  })

  it('目标不是受保护用户 → 放行（普通目标保持现状）', async () => {
    const { guard } = createGuard({ protectedTarget: false })

    await expect(guard.canActivate(contextOf(baseRequest()))).resolves.toBe(true)
  })

  it('操作者不是 root → 放行给既有 40105 硬闸（step-up 不豁免）', async () => {
    const { guard, mocks } = createGuard({ rootActor: false })

    await expect(guard.canActivate(contextOf(baseRequest()))).resolves.toBe(true)
    expect(mocks.isProtectedTargetUser).not.toHaveBeenCalled()
    expect(mocks.hasPermissionForOperation).not.toHaveBeenCalled()
  })

  it('actor === target（自操作）→ 放行', async () => {
    const { guard } = createGuard()

    await expect(
      guard.canActivate(contextOf(baseRequest({ params: { userId: ACTOR } }))),
    ).resolves.toBe(true)
  })

  it('onlyWhenDisabling + body.status !== false → 放行（普通更新不触发 step-up）', async () => {
    const { guard, mocks } = createGuard({ metadata: DISABLE_OPTIONS })

    await expect(
      guard.canActivate(contextOf(baseRequest({ params: { id: TARGET }, body: { status: true } }))),
    ).resolves.toBe(true)
    expect(mocks.hasPermissionForOperation).not.toHaveBeenCalled()
  })
})

describe('sensitiveTargetGuard：root + 受保护目标 → step-up', () => {
  it('无敏感授权 → 40119，meta 带 level / operationType / availableMethods', async () => {
    const { guard } = createGuard({ hasPermission: false })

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
    })
  })

  it('有同 level 授权但 operationType 不匹配 → 40119（高角色目标额外收紧）', async () => {
    const { guard, mocks } = createGuard({ hasPermission: false })

    await expect(guard.canActivate(contextOf(baseRequest()))).rejects.toBeInstanceOf(
      WalnutAdminExceptionSensitiveVerificationFailed,
    )
    expect(mocks.checkVerificationStatus).toHaveBeenCalledWith(
      ACTOR,
      DEVICE,
      OPTIONS.level,
      expect.any(Array),
      OPTIONS.type,
    )
  })

  it('有匹配 operationType 的授权 → 放行', async () => {
    const { guard } = createGuard({ hasPermission: true })

    await expect(guard.canActivate(contextOf(baseRequest()))).resolves.toBe(true)
  })

  it('params.id / body.id 与 params.userId 同口径解析目标', async () => {
    for (const request of [
      baseRequest({ params: { id: TARGET } }),
      baseRequest({ params: {}, body: { id: TARGET } }),
      baseRequest({ params: { userId: TARGET } }),
    ]) {
      const { guard, mocks } = createGuard({ hasPermission: false })

      await expect(guard.canActivate(contextOf(request))).rejects.toBeInstanceOf(
        WalnutAdminExceptionSensitiveVerificationFailed,
      )
      expect(mocks.isProtectedTargetUser).toHaveBeenCalledWith(TARGET)
    }
  })

  it('onlyWhenDisabling + body.status === false → 触发 step-up', async () => {
    const { guard } = createGuard({ metadata: DISABLE_OPTIONS, hasPermission: false })

    await expect(
      guard.canActivate(
        contextOf(baseRequest({ params: { id: TARGET }, body: { status: false } })),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSensitiveVerificationFailed)
  })

  it("onlyWhenDisabling + body.status === 'false'（guard 早于 pipe）→ 同样触发 step-up", async () => {
    const { guard } = createGuard({ metadata: DISABLE_OPTIONS, hasPermission: false })

    await expect(
      guard.canActivate(
        contextOf(baseRequest({ params: { id: TARGET }, body: { status: 'false' } })),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSensitiveVerificationFailed)
  })
})

describe('sensitiveTargetGuard：审计（actor / target / reason，不记 secret）', () => {
  it('拒绝 → admin_sensitive failure，字段完整', async () => {
    const { guard, mocks } = createGuard({ hasPermission: false })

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
    const { guard, mocks } = createGuard({ hasPermission: true })

    await expect(guard.canActivate(contextOf(baseRequest()))).resolves.toBe(true)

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
