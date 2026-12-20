import type { ExecutionContext } from '@nestjs/common'
import type { ISensitiveStepUpInput } from '../sensitive-step-up'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import {
  WalnutAdminExceptionInvalidCredential,
  WalnutAdminExceptionSensitiveVerificationFailed,
} from '@walnut-server/exceptions/business/auth'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { assertSensitiveTicket } from '../sensitive-step-up'

/**
 * Round8（收窄后）：高敏 step-up 的 reauth ticket 等值 proof 只对显式声明
 * `reauthOperation` 的端点、且**仅当账号无可用 step-up 方式**（`getUserAvailableMethods` 为空，
 * 如 OTP-only）时生效。顺序：先消费 `X-Sign-Ticket`（有效即过，不探测 reauth / 方式）；
 * 无票 → 探测可用方式 → 0 方式 + 有效 reauth → 放行（只验不消费、不签 challenge、不触发回调）；
 * 有可用方式 → 即使带有效 reauth 也 40119；0 方式 + 无效/缺失 reauth → 40000。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SID = 'sid-reauth-step-up'
const CHALLENGE_ID = 'sc_aaaaaaaaaaaaaaaaaaaaaa'
const TOKEN = 'a'.repeat(64)

const LEVEL = WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL
const TYPE = WalnutAdminConstSecuritySensitiveType.PASSWORD_CHANGE

interface IRigOptions {
  body?: unknown
  reauthValid?: boolean
  reauthError?: Error
  ticketAllowed?: boolean
  availableMethods?: string[]
  withReauth?: boolean
  request?: Record<string, unknown>
}

function contextOf(request: Record<string, unknown>): ExecutionContext {
  return {
    getHandler: () => function sensitiveStepUpSpecHandler() {},
    getClass: () => class SensitiveStepUpSpecController {},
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
    body: { reauthToken: TOKEN, finish: 'opaque-record' },
    headers: {},
    signedCookies: { [WalnutAdminConstCookieKeys.DEVICE_ID]: DEVICE_ID },
    ...overrides,
  }
}

function makeRig(options: IRigOptions = {}) {
  const assertReauthTicket = vi.fn(async () => {
    if (options.reauthValid === true) return
    throw options.reauthError ?? new WalnutAdminExceptionInvalidCredential()
  })
  const consumeTicket = vi.fn(async () =>
    options.ticketAllowed === true
      ? { ok: true, record: {} }
      : { ok: false, reason: 'ticket_missing' },
  )
  const getUserAvailableMethods = vi.fn(async () => options.availableMethods ?? [])
  const issueChallenge = vi.fn(async () => ({
    challengeId: CHALLENGE_ID,
    expiresAt: Date.now() + 120_000,
    ttlSeconds: 120,
  }))
  const onChallengeRequired = vi.fn()

  const request = options.request ?? baseRequest({ body: options.body ?? { reauthToken: TOKEN } })

  const input: ISensitiveStepUpInput = {
    context: contextOf(request),
    request: request as never,
    user: request.user as never,
    level: LEVEL,
    operationType: TYPE,
    sensitiveService: {
      consumeTicket,
      getUserAvailableMethods,
      issueChallenge,
    } as never,
    onChallengeRequired,
    ...(options.withReauth === false
      ? {}
      : {
          reauth: {
            operation: 'change-password' as const,
            verifier: { assertReauthTicket },
          },
        }),
  }

  return {
    input,
    mocks: {
      assertReauthTicket,
      consumeTicket,
      getUserAvailableMethods,
      issueChallenge,
      onChallengeRequired,
    },
  }
}

function metaOf(error: unknown): Record<string, unknown> {
  return (error as { getResponse: () => { meta?: Record<string, unknown> } }).getResponse()
    .meta as Record<string, unknown>
}

async function catchError(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  return undefined
}

describe('assertSensitiveTicket：无可用 step-up 方式时 reauth ticket 才等值', () => {
  it('无可用 step-up 方式（OTP-only）+ 有效一次性 reauth ticket → 放行；不签 challenge、只验不消费', async () => {
    const { input, mocks } = makeRig({ reauthValid: true, availableMethods: [] })

    await expect(assertSensitiveTicket(input)).resolves.toBe(true)

    expect(mocks.consumeTicket).toHaveBeenCalledOnce()
    expect(mocks.getUserAvailableMethods).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      expect.any(Array),
    )
    expect(mocks.assertReauthTicket).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      DEVICE_ID,
      SID,
      'change-password',
      TOKEN,
    )
    expect(mocks.issueChallenge).not.toHaveBeenCalled()
    expect(mocks.onChallengeRequired).not.toHaveBeenCalled()
  })

  it('有可用 step-up 方式（email / sms / mfa）→ 即使带有效 reauth ticket 仍 40119，不探测/不消费 reauth', async () => {
    for (const availableMethods of [['email'], ['sms'], ['mfa'], ['sms', 'email', 'mfa']]) {
      const { input, mocks } = makeRig({ reauthValid: true, availableMethods })

      const error = await catchError(async () => assertSensitiveTicket(input))

      expect(error, availableMethods.join(',')).toBeInstanceOf(
        WalnutAdminExceptionSensitiveVerificationFailed,
      )
      expect(metaOf(error)).toMatchObject({
        needsVerification: true,
        level: LEVEL,
        operationType: TYPE,
        availableMethods,
        preferredMethod: availableMethods[0],
        challengeId: CHALLENGE_ID,
        reason: 'ticket_missing',
      })
      expect(mocks.consumeTicket).toHaveBeenCalledOnce()
      expect(mocks.assertReauthTicket).not.toHaveBeenCalled()
      expect(mocks.issueChallenge).toHaveBeenCalledOnce()
      expect(mocks.onChallengeRequired).toHaveBeenCalledWith('ticket_missing')
    }
  })

  it('reauth 校验使用与 controller 同口径的 deviceId：无签名 cookie 的 native 兼容 x-device-id 回落', async () => {
    const headerRequest = baseRequest({
      signedCookies: {},
      headers: { 'x-device-id': DEVICE_ID },
    })
    const { input, mocks } = makeRig({
      reauthValid: true,
      availableMethods: [],
      request: headerRequest,
    })

    await expect(assertSensitiveTicket(input)).resolves.toBe(true)
    expect(mocks.assertReauthTicket).toHaveBeenCalledWith(
      USER_ID,
      DEVICE_ID,
      SID,
      'change-password',
      TOKEN,
    )
  })

  it('无可用方式 + reauth 校验失败 → 40000 noVerifyMethodAvailable，不签发 challenge', async () => {
    const { input, mocks } = makeRig({ reauthValid: false, availableMethods: [] })

    const error = await catchError(async () => assertSensitiveTicket(input))

    expect(error).toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect(
      (error as WalnutAdminExceptionBadRequest).getResponse() as { errMsg?: string },
    ).toMatchObject({ errMsg: 'business.auth.noVerifyMethodAvailable' })
    expect(mocks.assertReauthTicket).toHaveBeenCalledOnce()
    expect(mocks.consumeTicket).toHaveBeenCalledOnce()
    expect(mocks.issueChallenge).not.toHaveBeenCalled()
    expect(mocks.onChallengeRequired).toHaveBeenCalledWith('ticket_missing')
  })

  it('无可用方式 + reauth 抛非业务异常（如缓存故障）→ 回落 40000，不 500、不绕过', async () => {
    const { input, mocks } = makeRig({
      reauthError: new Error('redis unavailable'),
      availableMethods: [],
    })

    await expect(assertSensitiveTicket(input)).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )
    expect(mocks.assertReauthTicket).toHaveBeenCalledOnce()
    expect(mocks.consumeTicket).toHaveBeenCalledOnce()
    expect(mocks.issueChallenge).not.toHaveBeenCalled()
  })

  it('有效 X-Sign-Ticket 优先：ticket 消费成功即放行，不探测可用方式、不触碰 reauth（即使带有效 reauth）', async () => {
    const request = baseRequest({ headers: { 'x-sign-ticket': 'st_test-ticket' } })
    const { input, mocks } = makeRig({ reauthValid: true, ticketAllowed: true, request })

    await expect(assertSensitiveTicket(input)).resolves.toBe(true)

    expect(mocks.consumeTicket).toHaveBeenCalledWith('st_test-ticket', expect.any(Object), {
      level: LEVEL,
      operationType: TYPE,
    })
    expect(mocks.getUserAvailableMethods).not.toHaveBeenCalled()
    expect(mocks.assertReauthTicket).not.toHaveBeenCalled()
    expect(mocks.issueChallenge).not.toHaveBeenCalled()
    expect(mocks.onChallengeRequired).not.toHaveBeenCalled()
  })

  it('有效 X-Sign-Ticket + 无效 reauth ticket + 有可用方式 → 仍以 ticket 通过，不误伤', async () => {
    const request = baseRequest({ headers: { 'x-sign-ticket': 'st_test-ticket' } })
    const { input, mocks } = makeRig({
      reauthValid: false,
      ticketAllowed: true,
      availableMethods: ['email'],
      request,
    })

    await expect(assertSensitiveTicket(input)).resolves.toBe(true)
    expect(mocks.assertReauthTicket).not.toHaveBeenCalled()
    expect(mocks.issueChallenge).not.toHaveBeenCalled()
  })
})

describe('assertSensitiveTicket：reauth 缺失 / 未声明端点不放宽', () => {
  it.each([
    ['缺失', { finish: 'opaque-record' }],
    ['空串', { finish: 'opaque-record', reauthToken: '' }],
    ['非字符串', { finish: 'opaque-record', reauthToken: 123 }],
    ['null', { finish: 'opaque-record', reauthToken: null }],
  ])('reauthToken %s → 不调用 assertReauthTicket，照常走 step-up', async (_label, body) => {
    const withMethods = makeRig({ body, availableMethods: ['email'] })
    await expect(assertSensitiveTicket(withMethods.input)).rejects.toBeInstanceOf(
      WalnutAdminExceptionSensitiveVerificationFailed,
    )
    expect(withMethods.mocks.assertReauthTicket).not.toHaveBeenCalled()
    expect(withMethods.mocks.consumeTicket).toHaveBeenCalledOnce()

    const otpOnly = makeRig({ body, availableMethods: [] })
    await expect(assertSensitiveTicket(otpOnly.input)).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )
    expect(otpOnly.mocks.assertReauthTicket).not.toHaveBeenCalled()
    expect(otpOnly.mocks.onChallengeRequired).toHaveBeenCalledWith('ticket_missing')
  })

  it('未声明 reauth（其他高敏端点）→ body 带 reauthToken 也不读取，有可用方式仍只认 X-Sign-Ticket', async () => {
    const { input, mocks } = makeRig({
      withReauth: false,
      reauthValid: true,
      availableMethods: ['email'],
    })

    await expect(assertSensitiveTicket(input)).rejects.toBeInstanceOf(
      WalnutAdminExceptionSensitiveVerificationFailed,
    )
    expect(mocks.assertReauthTicket).not.toHaveBeenCalled()
    expect(mocks.consumeTicket).toHaveBeenCalledOnce()
    expect(mocks.issueChallenge).toHaveBeenCalledOnce()
  })

  it('未声明 reauth + 无可用方式 → 即使 body 带有效 reauth 也仍 40000（不会全局放宽）', async () => {
    const { input, mocks } = makeRig({
      withReauth: false,
      reauthValid: true,
      availableMethods: [],
    })

    await expect(assertSensitiveTicket(input)).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )
    expect(mocks.assertReauthTicket).not.toHaveBeenCalled()
    expect(mocks.issueChallenge).not.toHaveBeenCalled()
  })

  it('未声明 reauth 的调用方保持原 onChallengeRequired 顺序（先留痕，再探测可用方式）', async () => {
    const { input, mocks } = makeRig({ withReauth: false, availableMethods: ['email'] })

    await expect(assertSensitiveTicket(input)).rejects.toBeInstanceOf(
      WalnutAdminExceptionSensitiveVerificationFailed,
    )
    expect(mocks.onChallengeRequired.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.getUserAvailableMethods.mock.invocationCallOrder[0]!,
    )
  })
})
