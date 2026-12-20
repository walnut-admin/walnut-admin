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
 * Round8：高敏 step-up 的 reauth ticket 等值 proof（只对显式声明 `reauthOperation` 的端点）。
 *
 * 锁定语义：
 * - 有效 reauth ticket → 放行；**不消费** `X-Sign-Ticket`、不签发 challenge、只调只验不消费的
 *   `assertReauthTicket`；
 * - reauth 缺失 / 非字符串 / 无效 / 过期 / 错操作 / 跨设备 / 存储异常 → 一律回落原 step-up
 *   （有可用方式 40119 / OTP-only 40000），不绕过、不 500、不误伤有效 `X-Sign-Ticket`；
 * - 未声明 `reauth` 时不读取 body.reauthToken（其他高敏端点保持原语义）。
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

describe('assertSensitiveTicket：reauth ticket 等值 proof（显式声明端点）', () => {
  it('有效一次性 reauth ticket → 放行；不消费 X-Sign-Ticket、不签发 challenge、只验不消费', async () => {
    const { input, mocks } = makeRig({ reauthValid: true })

    await expect(assertSensitiveTicket(input)).resolves.toBe(true)

    expect(mocks.assertReauthTicket).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      DEVICE_ID,
      SID,
      'change-password',
      TOKEN,
    )
    expect(mocks.consumeTicket).not.toHaveBeenCalled()
    expect(mocks.getUserAvailableMethods).not.toHaveBeenCalled()
    expect(mocks.issueChallenge).not.toHaveBeenCalled()
    expect(mocks.onChallengeRequired).not.toHaveBeenCalled()
  })

  it('reauth 校验使用与 controller 同口径的 deviceId：无签名 cookie 的 native 兼容 x-device-id 回落', async () => {
    const headerRequest = baseRequest({
      signedCookies: {},
      headers: { 'x-device-id': DEVICE_ID },
    })
    const { input, mocks } = makeRig({ reauthValid: true, request: headerRequest })

    await expect(assertSensitiveTicket(input)).resolves.toBe(true)
    expect(mocks.assertReauthTicket).toHaveBeenCalledWith(
      USER_ID,
      DEVICE_ID,
      SID,
      'change-password',
      TOKEN,
    )
  })

  it('reauth 校验失败 → 回落 step-up：有可用方式时仍 40119（新 challenge），不绕过', async () => {
    const { input, mocks } = makeRig({ reauthValid: false, availableMethods: ['email'] })

    let error: unknown
    try {
      await assertSensitiveTicket(input)
    } catch (caught) {
      error = caught
    }

    expect(error).toBeInstanceOf(WalnutAdminExceptionSensitiveVerificationFailed)
    expect(metaOf(error)).toMatchObject({
      needsVerification: true,
      level: LEVEL,
      operationType: TYPE,
      availableMethods: ['email'],
      preferredMethod: 'email',
      challengeId: CHALLENGE_ID,
      reason: 'ticket_missing',
    })
    expect(mocks.assertReauthTicket).toHaveBeenCalledOnce()
    expect(mocks.consumeTicket).toHaveBeenCalledOnce()
    expect(mocks.issueChallenge).toHaveBeenCalledOnce()
    expect(mocks.onChallengeRequired).toHaveBeenCalledWith('ticket_missing')
  })

  it('reauth 校验失败 + OTP-only 无可用方式 → 40000 noVerifyMethodAvailable，不签发 challenge', async () => {
    const { input, mocks } = makeRig({ reauthValid: false, availableMethods: [] })

    let error: unknown
    try {
      await assertSensitiveTicket(input)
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

  it('reauth 校验抛非业务异常（如缓存故障）→ 同样回落 step-up，不 500、不绕过', async () => {
    const { input, mocks } = makeRig({
      reauthError: new Error('redis unavailable'),
      availableMethods: ['email'],
    })

    await expect(assertSensitiveTicket(input)).rejects.toBeInstanceOf(
      WalnutAdminExceptionSensitiveVerificationFailed,
    )
    expect(mocks.assertReauthTicket).toHaveBeenCalledOnce()
    expect(mocks.consumeTicket).toHaveBeenCalledOnce()
    expect(mocks.issueChallenge).toHaveBeenCalledOnce()
  })

  it('reauth 校验失败但带有效 X-Sign-Ticket → 回落 step-up 仍可通过，不误伤', async () => {
    const request = baseRequest({ headers: { 'x-sign-ticket': 'st_test-ticket' } })
    const { input, mocks } = makeRig({
      reauthValid: false,
      ticketAllowed: true,
      request,
    })

    await expect(assertSensitiveTicket(input)).resolves.toBe(true)
    expect(mocks.assertReauthTicket).toHaveBeenCalledOnce()
    expect(mocks.consumeTicket).toHaveBeenCalledWith('st_test-ticket', expect.any(Object), {
      level: LEVEL,
      operationType: TYPE,
    })
    expect(mocks.issueChallenge).not.toHaveBeenCalled()
  })
})

describe('assertSensitiveTicket：reauth 缺失 / 非声明端点不放宽', () => {
  it.each([
    ['缺失', { finish: 'opaque-record' }],
    ['空串', { finish: 'opaque-record', reauthToken: '' }],
    ['非字符串', { finish: 'opaque-record', reauthToken: 123 }],
    ['null', { finish: 'opaque-record', reauthToken: null }],
  ])('reauthToken %s → 不调用 assertReauthTicket，照常走 step-up', async (_label, body) => {
    const { input, mocks } = makeRig({ body, availableMethods: ['email'] })

    await expect(assertSensitiveTicket(input)).rejects.toBeInstanceOf(
      WalnutAdminExceptionSensitiveVerificationFailed,
    )
    expect(mocks.assertReauthTicket).not.toHaveBeenCalled()
    expect(mocks.consumeTicket).toHaveBeenCalledOnce()
  })

  it('未声明 reauth（其他高敏端点）→ body 带 reauthToken / verifier 存在也不读取，仍只认 X-Sign-Ticket', async () => {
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
})
