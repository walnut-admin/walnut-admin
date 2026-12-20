import type { ExecutionContext } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionInvalidCredential,
  WalnutAdminExceptionSensitiveVerificationFailed,
} from '@walnut-server/exceptions/business/auth'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardRequireSensitive, WalnutAdminGuardSensitive } from '../sensitive.guard'

/**
 * Round8：`@WalnutAdminGuardRequireSensitive` 的 `reauthOperation` 声明与 `@Optional()`
 * AuthPasswordService 注入边界。
 * - 声明了 `reauthOperation` 的端点：**仅无可用 step-up 方式时**（`getUserAvailableMethods` 为空，
 *   如 OTP-only）有效 reauth ticket 才可等价 sensitive proof（只验不消费）；有可用方式（email /
 *   手机 / TOTP）仍 40119，不扩大等值范围；
 * - **未声明的端点**（例如 totp unbind）：body 里即使有有效 reauth token 也仍只认
 *   `X-Sign-Ticket`（40119），且不会调用 `assertReauthTicket`；
 * - AuthPasswordService 未装配（`@Optional` 缺失）→ 回落 step-up（fail-closed，不放宽）。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SID = 'sid-sensitive-guard'
const CHALLENGE_ID = 'sc_aaaaaaaaaaaaaaaaaaaaaa'
const REAUTH_TOKEN = 'b'.repeat(64)

const LEVEL = WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL
const TYPE = WalnutAdminConstSecuritySensitiveType.PASSWORD_CHANGE
const OTHER_TYPE = WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE

function contextOf(request: Record<string, unknown>): ExecutionContext {
  return {
    getHandler: () => function sensitiveGuardSpecHandler() {},
    getClass: () => class SensitiveGuardSpecController {},
    switchToHttp: () => ({ getRequest: () => request }),
  } as never
}

function baseRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    method: 'POST',
    path: '/w/v1/auth/opaque/user/change-password/finish',
    route: { path: '/w/v1/auth/opaque/user/change-password/finish' },
    user: { userId: USER_ID, sid: SID, realm: 'app', ct: 'miniapp' },
    auth: { subject: { deviceId: DEVICE_ID, clientType: 'miniapp' } },
    params: {},
    query: {},
    body: { reauthToken: REAUTH_TOKEN, finish: 'opaque-record' },
    headers: {},
    signedCookies: { [WalnutAdminConstCookieKeys.DEVICE_ID]: DEVICE_ID },
    ...overrides,
  }
}

function metaOf(error: unknown): Record<string, unknown> {
  return (error as { getResponse: () => { meta?: Record<string, unknown> } }).getResponse()
    .meta as Record<string, unknown>
}

interface IGuardRigOptions {
  metadata?: { level: string; type: string; reauthOperation?: 'change-password' } | undefined
  reauthValid?: boolean
  ticketAllowed?: boolean
  availableMethods?: string[]
  withAuthPasswordService?: boolean
}

function createGuardRig(options: IGuardRigOptions = {}) {
  const metadata =
    'metadata' in options
      ? options.metadata
      : { level: LEVEL, type: TYPE, reauthOperation: 'change-password' as const }

  const mocks = {
    assertReauthTicket: vi.fn(async () => {
      if (options.reauthValid === true) return
      throw new WalnutAdminExceptionInvalidCredential()
    }),
    consumeTicket: vi.fn(async () =>
      options.ticketAllowed === true
        ? { ok: true, record: {} }
        : { ok: false, reason: 'ticket_missing' },
    ),
    getUserAvailableMethods: vi.fn(async () => options.availableMethods ?? []),
    issueChallenge: vi.fn(async () => ({
      challengeId: CHALLENGE_ID,
      expiresAt: Date.now() + 120_000,
      ttlSeconds: 120,
    })),
  }

  const guard = new WalnutAdminGuardSensitive(
    {
      consumeTicket: mocks.consumeTicket,
      getUserAvailableMethods: mocks.getUserAvailableMethods,
      issueChallenge: mocks.issueChallenge,
    } as never,
    { get: () => metadata } as never,
    options.withAuthPasswordService === false
      ? undefined
      : ({ assertReauthTicket: mocks.assertReauthTicket } as never),
  )

  return { guard, mocks }
}

describe('walnutAdminGuardRequireSensitive：reauthOperation 声明接线', () => {
  it('装饰器把 reauthOperation 写进 sensitive 选项，并挂上 WalnutAdminGuardSensitive', () => {
    class DemoController {
      @WalnutAdminGuardRequireSensitive({
        level: LEVEL,
        type: TYPE,
        allowChoose: true,
        reauthOperation: 'change-password',
      })
      handler() {}
    }

    const descriptor = Object.getOwnPropertyDescriptor(DemoController.prototype, 'handler')
    if (descriptor === undefined) throw new Error('missing demo handler')
    const handler = descriptor.value as () => unknown
    const guards = (Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[] | undefined) ?? []
    expect(guards).toContain(WalnutAdminGuardSensitive)

    const options = Reflect.getMetadataKeys(handler)
      .map((key) => Reflect.getMetadata(key, handler) as unknown)
      .find(
        (value): value is Record<string, unknown> =>
          typeof value === 'object' && value !== null && 'reauthOperation' in value,
      )
    expect(options).toEqual({
      level: LEVEL,
      type: TYPE,
      allowChoose: true,
      reauthOperation: 'change-password',
    })
  })
})

describe('walnutAdminGuardSensitive：reauth 等值只对声明端点生效', () => {
  it('无装饰器元数据 → 放行（不触碰 sensitive / reauth）', async () => {
    const { guard, mocks } = createGuardRig({ metadata: undefined })

    await expect(guard.canActivate(contextOf(baseRequest()))).resolves.toBe(true)
    expect(mocks.assertReauthTicket).not.toHaveBeenCalled()
    expect(mocks.consumeTicket).not.toHaveBeenCalled()
  })

  it('未登录 → 40101（reauth 之前先确认登录态）', async () => {
    const { guard, mocks } = createGuardRig({ reauthValid: true })

    await expect(
      guard.canActivate(contextOf(baseRequest({ user: undefined }))),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
    expect(mocks.assertReauthTicket).not.toHaveBeenCalled()
  })

  it('声明 reauthOperation + OTP-only 无可用方式 + 有效 reauth ticket → 放行；不消费 X-Sign-Ticket、不签发 challenge', async () => {
    const { guard, mocks } = createGuardRig({ reauthValid: true, availableMethods: [] })

    await expect(guard.canActivate(contextOf(baseRequest()))).resolves.toBe(true)

    expect(mocks.assertReauthTicket).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      DEVICE_ID,
      SID,
      'change-password',
      REAUTH_TOKEN,
    )
    expect(mocks.consumeTicket).toHaveBeenCalledOnce()
    expect(mocks.getUserAvailableMethods).toHaveBeenCalledOnce()
    expect(mocks.issueChallenge).not.toHaveBeenCalled()
  })

  it('声明 reauthOperation + 有可用 step-up 方式（如 security email）→ 带有效 reauth ticket 仍 40119，不调用 assertReauthTicket', async () => {
    const { guard, mocks } = createGuardRig({
      reauthValid: true,
      availableMethods: ['email'],
    })

    let error: unknown
    try {
      await guard.canActivate(contextOf(baseRequest()))
    } catch (caught) {
      error = caught
    }

    expect(error).toBeInstanceOf(WalnutAdminExceptionSensitiveVerificationFailed)
    expect(metaOf(error)).toMatchObject({
      needsVerification: true,
      operationType: TYPE,
      availableMethods: ['email'],
      preferredMethod: 'email',
      challengeId: CHALLENGE_ID,
      reason: 'ticket_missing',
    })
    expect(mocks.assertReauthTicket).not.toHaveBeenCalled()
    expect(mocks.consumeTicket).toHaveBeenCalledOnce()
    expect(mocks.issueChallenge).toHaveBeenCalledOnce()
  })

  it('声明 reauthOperation + 有可用方式 + 有效 X-Sign-Ticket + 有效 reauth → 先消费 ticket 通过，不触碰 reauth', async () => {
    const { guard, mocks } = createGuardRig({
      reauthValid: true,
      ticketAllowed: true,
      availableMethods: ['email'],
    })

    await expect(
      guard.canActivate(contextOf(baseRequest({ headers: { 'x-sign-ticket': 'st_test-ticket' } }))),
    ).resolves.toBe(true)
    expect(mocks.assertReauthTicket).not.toHaveBeenCalled()
    expect(mocks.getUserAvailableMethods).not.toHaveBeenCalled()
    expect(mocks.issueChallenge).not.toHaveBeenCalled()
  })

  it('未声明 reauthOperation 的高敏端点 → body 带有效 reauth token 仍要求 X-Sign-Ticket（40119）', async () => {
    const { guard, mocks } = createGuardRig({
      metadata: { level: LEVEL, type: OTHER_TYPE },
      reauthValid: true,
      availableMethods: ['email'],
    })

    let error: unknown
    try {
      await guard.canActivate(contextOf(baseRequest()))
    } catch (caught) {
      error = caught
    }

    expect(error).toBeInstanceOf(WalnutAdminExceptionSensitiveVerificationFailed)
    expect(metaOf(error)).toMatchObject({
      needsVerification: true,
      operationType: OTHER_TYPE,
      availableMethods: ['email'],
      challengeId: CHALLENGE_ID,
      reason: 'ticket_missing',
    })
    expect(mocks.assertReauthTicket).not.toHaveBeenCalled()
    expect(mocks.consumeTicket).toHaveBeenCalledOnce()
    expect(mocks.issueChallenge).toHaveBeenCalledOnce()
  })

  it('声明 reauthOperation 但 AuthPasswordService 未装配（@Optional 缺失）→ 回落 step-up，不放宽', async () => {
    const { guard, mocks } = createGuardRig({
      reauthValid: true,
      withAuthPasswordService: false,
      availableMethods: ['email'],
    })

    await expect(guard.canActivate(contextOf(baseRequest()))).rejects.toBeInstanceOf(
      WalnutAdminExceptionSensitiveVerificationFailed,
    )
    expect(mocks.consumeTicket).toHaveBeenCalledOnce()
    expect(mocks.issueChallenge).toHaveBeenCalledOnce()
  })

  it('声明 reauthOperation + 无效 reauth ticket → 回落 step-up；OTP-only 无可用方式 → 40000', async () => {
    const { guard, mocks } = createGuardRig({ reauthValid: false, availableMethods: [] })

    let error: unknown
    try {
      await guard.canActivate(contextOf(baseRequest()))
    } catch (caught) {
      error = caught
    }

    expect(error).toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect(
      (error as WalnutAdminExceptionBadRequest).getResponse() as { errMsg?: string },
    ).toMatchObject({ errMsg: 'business.auth.noVerifyMethodAvailable' })
    expect(mocks.assertReauthTicket).toHaveBeenCalledOnce()
    expect(mocks.consumeTicket).toHaveBeenCalledOnce()
    expect(mocks.issueChallenge).not.toHaveBeenCalled()
  })

  it('声明 reauthOperation + 无效 reauth ticket + 有效 X-Sign-Ticket → 以 ticket 通过（不触碰 reauth）', async () => {
    const { guard, mocks } = createGuardRig({ reauthValid: false, ticketAllowed: true })

    await expect(
      guard.canActivate(contextOf(baseRequest({ headers: { 'x-sign-ticket': 'st_test-ticket' } }))),
    ).resolves.toBe(true)
    expect(mocks.assertReauthTicket).not.toHaveBeenCalled()
    expect(mocks.consumeTicket).toHaveBeenCalledWith('st_test-ticket', expect.any(Object), {
      level: LEVEL,
      operationType: TYPE,
    })
    expect(mocks.issueChallenge).not.toHaveBeenCalled()
  })
})
