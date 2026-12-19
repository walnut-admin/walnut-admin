import type { EntityManager } from 'typeorm'
import { Logger } from '@nestjs/common'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { describe, expect, it, vi } from 'vitest'

import {
  generateSensitiveTicket,
  hashSensitiveTicket,
  SENSITIVE_CHALLENGE_TTL_SECONDS,
  SENSITIVE_TICKET_TTL_SECONDS,
  SENSITIVE_TICKET_USED_TTL_SECONDS,
  sensitiveChallengeKey,
  sensitiveTicketKey,
  sensitiveTicketUsedKey,
} from '../sensitive-ticket'
import { SecuritySensitiveService } from '../sensitive.service'

/**
 * C10-1：敏感操作的 TOTP 通道。
 * 这里钉 `SecuritySensitiveService` 的**接线语义**（真正的 TOTP 窗口 / 备用码归一化 /一次性消费在 `SysUserMfaTotpService.verifyTotpOrBackupCode`，由 identity 侧单测与 user-mfa 全链覆盖）：
 * 1. `getUserAvailableMethods` 只在「策略支持 mfa + 用户已绑定启用中 TOTP」时下发；
 * 2. `verifyMfaCode` 把登录链校验核心的失败（未绑定 / 错码）收成 false（不抛 500），成功才 true；
 * 3. 备用码与 TOTP 走同一入口 —— 服务层原样透传 credential（归一化在共用核心内部），不在这里造第二份归一逻辑；
 * 4. Round7：验证成功不再写 15 分钟 `sensitive_op:*` 授权键，而是签发绑定本次请求的一次性 ticket。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'd1_00000000000000000000000000000000'
const SID = 'sid-0001'
const EM = { marker: 'entity-manager' } as unknown as EntityManager
const ACTION = 'DELETE /api/v1/system/user/identity/unbind/:type/:purpose'
const RESOURCE_HASH = 'a'.repeat(64)
const BODY_HASH = 'b'.repeat(64)

function createService(options?: { totpEnabled?: boolean }) {
  const setEx = vi.fn(async (_key: string, _ttl: number, _value: string) => 'OK')
  const exists = vi.fn(async () => 0)

  const redisService = {
    getClient: () => ({ setEx, exists }),
  }

  const userIdentitySharedService = {
    // 本组单测聚焦 mfa：security phone/email 均不存在（探测腿跳过）
    findIdentity: vi.fn(async () => null),
  }

  const otpSharedService = {
    verifyCode: vi.fn(async () => false),
  }

  const userMfaTotpService = {
    isTotpEnabled: vi.fn(async () => options?.totpEnabled ?? false),
    verifyTotpOrBackupCode: vi.fn(async () => undefined),
  }

  const service = new SecuritySensitiveService(
    redisService as never,
    userIdentitySharedService as never,
    otpSharedService as never,
    userMfaTotpService as never,
  )

  return { service, setEx, userMfaTotpService }
}

describe('getUserAvailableMethods：mfa 按 TOTP 绑定状态下发（C10-1）', () => {
  it('策略含 mfa + 已绑定启用中 TOTP ⇒ 追加 mfa', async () => {
    const { service, userMfaTotpService } = createService({ totpEnabled: true })

    const methods = await service.getUserAvailableMethods(USER_ID, ['sms', 'email', 'mfa'], EM)

    expect(methods).toEqual(['mfa'])
    expect(userMfaTotpService.isTotpEnabled).toHaveBeenCalledExactlyOnceWith(USER_ID, EM)
  })

  it('未绑定 TOTP ⇒ 不下发（不强迫用户去绑）', async () => {
    const { service } = createService({ totpEnabled: false })

    const methods = await service.getUserAvailableMethods(USER_ID, ['sms', 'email', 'mfa'])

    expect(methods).toEqual([])
  })

  it('策略不支持 mfa（如 basic 的 sms/email 面）⇒ 即使已绑定也不下发', async () => {
    const { service, userMfaTotpService } = createService({ totpEnabled: true })

    const methods = await service.getUserAvailableMethods(USER_ID, ['sms', 'email'])

    expect(methods).toEqual([])
    // 策略闸在前：不支持时连绑定探测都不必发
    expect(userMfaTotpService.isTotpEnabled).not.toHaveBeenCalled()
  })
})

describe('performVerification mfa 分支（verifyMfaCode）：失败收成 false，不抛 500（C10-1）', () => {
  it('对码 ⇒ true，事务句柄与 credential 原样透传给登录链校验核心', async () => {
    const { service, userMfaTotpService } = createService()

    const result = await service.performVerification(USER_ID, 'mfa', '123456', EM)

    expect(result).toBe(true)
    expect(userMfaTotpService.verifyTotpOrBackupCode).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      '123456',
      EM,
    )
  })

  it('错码（核心抛 verifyCodeError）⇒ false', async () => {
    const { service, userMfaTotpService } = createService()
    userMfaTotpService.verifyTotpOrBackupCode.mockRejectedValue(
      new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyCodeError' }),
    )

    await expect(service.performVerification(USER_ID, 'mfa', '000000')).resolves.toBe(false)
  })

  it('未绑定（核心抛 DataNotFound）⇒ false（正常路径已被 availableMethods 闸拦下）', async () => {
    const { service, userMfaTotpService } = createService()
    userMfaTotpService.verifyTotpOrBackupCode.mockRejectedValue(
      new WalnutAdminExceptionDataNotFound(),
    )

    await expect(service.performVerification(USER_ID, 'mfa', '123456')).resolves.toBe(false)
  })

  it('基础设施异常 ⇒ 仍 false（不抛 500），但记 warn：含 userId、不含 credential（P3-2）', async () => {
    const { service, userMfaTotpService } = createService()
    userMfaTotpService.verifyTotpOrBackupCode.mockRejectedValue(new Error('db connection lost'))
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    try {
      await expect(service.performVerification(USER_ID, 'mfa', '654321')).resolves.toBe(false)

      expect(warn).toHaveBeenCalledTimes(1)
      const message = String(warn.mock.calls[0]?.[0] ?? '')
      // 失败留痕：userId 与异常摘要可定位基础设施故障
      expect(message).toContain(USER_ID)
      expect(message).toContain('db connection lost')
      // 安全：用户提交的 TOTP / 备用码绝不进日志
      expect(message).not.toContain('654321')
    } finally {
      warn.mockRestore()
    }
  })

  it('备用码走同一入口：带分隔符 / 大小写混杂的 credential 原样透传（归一化在共用核心）', async () => {
    const { service, userMfaTotpService } = createService()

    const result = await service.performVerification(USER_ID, 'mfa', 'abcd efgh ijkl')

    expect(result).toBe(true)
    expect(userMfaTotpService.verifyTotpOrBackupCode).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      'abcd efgh ijkl',
      undefined,
    )
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Round7：一次性高风险 step-up ticket（challenge → verify → ticket → consume）
// ─────────────────────────────────────────────────────────────────────────────

function makeChallenge(overrides: Record<string, unknown> = {}) {
  const now = Date.now()
  return {
    challengeId: 'sc_aaaaaaaaaaaaaaaaaaaaaa',
    userId: USER_ID,
    deviceId: DEVICE_ID,
    sid: SID,
    realm: 'admin',
    action: ACTION,
    resourceHash: RESOURCE_HASH,
    bodyHash: BODY_HASH,
    level: 'account_critical',
    operationType: 'identity_manage',
    issuedAt: now,
    expiresAt: now + SENSITIVE_CHALLENGE_TTL_SECONDS * 1000,
    ...overrides,
  }
}

function makeTicketRecord(overrides: Record<string, unknown> = {}) {
  const now = Date.now()
  return {
    userId: USER_ID,
    deviceId: DEVICE_ID,
    sid: SID,
    realm: 'admin',
    action: ACTION,
    resourceHash: RESOURCE_HASH,
    bodyHash: BODY_HASH,
    level: 'account_critical',
    operationType: 'identity_manage',
    verifyMethod: 'mfa',
    issuedAt: now,
    expiresAt: now + SENSITIVE_TICKET_TTL_SECONDS * 1000,
    ...overrides,
  }
}

const BINDING = {
  userId: USER_ID,
  deviceId: DEVICE_ID,
  sid: SID,
  realm: 'admin',
  action: ACTION,
  resourceHash: RESOURCE_HASH,
  bodyHash: BODY_HASH,
}
const CONSUME_OPTIONS = {
  level: 'account_critical' as const,
  operationType: 'identity_manage' as const,
}

function createTicketService(
  options: {
    totpEnabled?: boolean
    challenge?: Record<string, unknown> | null
    getDelResult?: string | null
    evalResult?: unknown
  } = {},
) {
  const challenge = options.challenge === undefined ? makeChallenge() : options.challenge
  const setEx = vi.fn(async (_key: string, _ttl: number, _value: string) => 'OK')
  const get = vi.fn(async (key: string) => {
    if (challenge !== null && key === sensitiveChallengeKey(String(challenge.challengeId))) {
      return JSON.stringify(challenge)
    }
    return null
  })
  const getDel = vi.fn(async (_key: string) =>
    options.getDelResult === undefined
      ? challenge === null
        ? null
        : JSON.stringify(challenge)
      : options.getDelResult,
  )
  const evalMock = vi.fn(async () => options.evalResult)
  const redisService = { getClient: () => ({ setEx, get, getDel, eval: evalMock }) }

  const userIdentitySharedService = { findIdentity: vi.fn(async () => null) }
  const otpSharedService = { verifyCode: vi.fn(async () => false) }
  const userMfaTotpService = {
    isTotpEnabled: vi.fn(async () => options.totpEnabled ?? true),
    verifyTotpOrBackupCode: vi.fn(async () => undefined),
  }
  const audit = { emit: vi.fn() }

  const service = new SecuritySensitiveService(
    redisService as never,
    userIdentitySharedService as never,
    otpSharedService as never,
    userMfaTotpService as never,
    audit as never,
  )

  return { service, setEx, get, getDel, evalMock, audit, userMfaTotpService, challenge }
}

function verifyInput(overrides: Record<string, unknown> = {}) {
  return {
    userId: USER_ID,
    deviceId: DEVICE_ID,
    sid: SID,
    realm: 'admin',
    level: 'account_critical' as const,
    operationType: 'identity_manage' as const,
    challengeId: 'sc_aaaaaaaaaaaaaaaaaaaaaa',
    method: 'mfa' as const,
    credential: '123456',
    supportedMethods: ['email', 'sms', 'mfa'] as Array<'email' | 'sms' | 'mfa'>,
    em: EM,
    ...overrides,
  }
}

describe('round7：challenge 签发（绑定 user/device/sid/realm/action/resource/body）', () => {
  it('issueChallenge 写 SECURITY:SENSITIVE:CHALLENGE:<id>（TTL 120s），记录完整绑定，返回 sc_ 挑战', async () => {
    const { service, setEx, audit } = createTicketService()
    const issued = await service.issueChallenge({
      ...BINDING,
      level: 'account_critical',
      operationType: 'identity_manage',
    })

    expect(issued.challengeId).toMatch(/^sc_[\w-]{22}$/)
    expect(issued.ttlSeconds).toBe(SENSITIVE_CHALLENGE_TTL_SECONDS)
    expect(setEx).toHaveBeenCalledTimes(1)
    const [key, ttl, raw] = setEx.mock.calls[0] ?? []
    expect(key).toBe(sensitiveChallengeKey(issued.challengeId))
    expect(ttl).toBe(SENSITIVE_CHALLENGE_TTL_SECONDS)
    expect(JSON.parse(String(raw))).toMatchObject({
      ...BINDING,
      level: 'account_critical',
      operationType: 'identity_manage',
      challengeId: issued.challengeId,
    })

    // 审计：只记 challengeIssued 事件 / 绑定 hash 前缀，不含 ticket 原文或凭据
    const event = audit.emit.mock.calls[0]?.[0]
    expect(event).toMatchObject({
      type: 'sensitive_ticket',
      outcome: 'success',
      userId: USER_ID,
      deviceId: DEVICE_ID,
      sessionId: SID,
      realm: 'admin',
      reason: 'challenge_issued',
    })
    expect(event.meta).toMatchObject({
      stage: 'challenge',
      action: ACTION,
      resourceHash: RESOURCE_HASH,
      bodyHash: BODY_HASH,
    })
  })
})

describe('round7：verify → 一次性 ticket（不再写 sensitive_op 授权键）', () => {
  it('tOTP 对码 → 消费 challenge（getDel）→ 写 hash-keyed ticket（TTL 45s）→ 返回 ticket/expiresAt；审计无 ticket 原文', async () => {
    const { service, setEx, getDel, audit } = createTicketService({ totpEnabled: true })
    const before = Date.now()
    const result = await service.verifyAndIssueTicket(verifyInput())

    expect(result.ticket).toMatch(/^st_[0-9a-z]{1,12}_[\w-]{43}$/)
    expect(result.ttlSeconds).toBe(SENSITIVE_TICKET_TTL_SECONDS)
    expect(result.expiresAt).toBeGreaterThanOrEqual(before + SENSITIVE_TICKET_TTL_SECONDS * 1000)
    expect(result.expiresAt).toBeLessThanOrEqual(Date.now() + SENSITIVE_TICKET_TTL_SECONDS * 1000)

    expect(getDel).toHaveBeenCalledWith(sensitiveChallengeKey('sc_aaaaaaaaaaaaaaaaaaaaaa'))
    expect(setEx).toHaveBeenCalledTimes(1)
    const [key, ttl, raw] = setEx.mock.calls[0] ?? []
    expect(key).toBe(sensitiveTicketKey(result.ticket))
    expect(key).toBe(`SECURITY:SENSITIVE:TICKET:${hashSensitiveTicket(result.ticket)}`)
    expect(key).not.toContain(result.ticket)
    expect(ttl).toBe(SENSITIVE_TICKET_TTL_SECONDS)
    expect(JSON.parse(String(raw))).toMatchObject({
      ...BINDING,
      level: 'account_critical',
      operationType: 'identity_manage',
      verifyMethod: 'mfa',
    })
    // 旧 15 分钟设备级授权键不再写
    expect(setEx.mock.calls.some(([k]) => String(k).startsWith('sensitive_op:'))).toBe(false)

    const serializedAudit = JSON.stringify(audit.emit.mock.calls)
    expect(serializedAudit).not.toContain(result.ticket)
    expect(serializedAudit).not.toContain('123456')
    expect(audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'sensitive_ticket',
        outcome: 'success',
        reason: 'ticket_issued',
        meta: expect.objectContaining({ stage: 'issue', verifyMethod: 'mfa' }),
      }),
    )
  })

  it('错码 → 40000，challenge 不消费（可原地重试），不发 ticket；审计 failure', async () => {
    const { service, setEx, getDel, audit, userMfaTotpService } = createTicketService({
      totpEnabled: true,
    })
    userMfaTotpService.verifyTotpOrBackupCode.mockRejectedValue(
      new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyCodeError' }),
    )

    await expect(service.verifyAndIssueTicket(verifyInput())).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )
    expect(getDel).not.toHaveBeenCalled()
    expect(setEx).not.toHaveBeenCalled()
    expect(audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'failure', reason: 'verification_failed' }),
    )
  })

  it('challenge 不存在 / 非 challengeId → 40000，不验凭据不发票', async () => {
    const missing = createTicketService({ challenge: null })
    await expect(missing.service.verifyAndIssueTicket(verifyInput())).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )
    expect(missing.setEx).not.toHaveBeenCalled()

    const bad = createTicketService()
    await expect(
      bad.service.verifyAndIssueTicket(verifyInput({ challengeId: 'not-a-challenge' })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect(bad.getDel).not.toHaveBeenCalled()
  })

  it.each([
    ['userId', { userId: 'other-user' }],
    ['deviceId', { deviceId: 'd1_ffffffffffffffffffffffffffffffff' }],
    ['sid', { sid: 'other-sid' }],
    ['realm', { realm: 'app' }],
    ['level', { level: 'admin_critical' }],
    ['operationType', { operationType: 'password_change' }],
  ])('challenge 绑定不符（%s）→ 40000，且不消费 challenge / 不发票', async (_field, patch) => {
    const { service, getDel, setEx, audit } = createTicketService({ totpEnabled: true })
    await expect(service.verifyAndIssueTicket(verifyInput(patch))).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )
    expect(getDel).not.toHaveBeenCalled()
    expect(setEx).not.toHaveBeenCalled()
    expect(audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'failure', reason: 'challenge_mismatch' }),
    )
  })

  it('并发 verify：getDel 已被另一路消费（返回 null）→ 40000，不发第二张票', async () => {
    const { service, setEx, audit } = createTicketService({
      totpEnabled: true,
      getDelResult: null,
    })

    await expect(service.verifyAndIssueTicket(verifyInput())).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )
    expect(setEx).not.toHaveBeenCalled()
    expect(audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'failure', reason: 'challenge_replayed' }),
    )
  })
})

describe('round7：consumeTicket 原子消费结果映射（Lua 由 API 并发测试实证）', () => {
  const validTicket = () => generateSensitiveTicket(Date.now() + 45_000)

  it('无 ticket → ticket_missing（正常首腿，不发失败审计、不触达 Redis）', async () => {
    const { service, evalMock, audit } = createTicketService()
    await expect(service.consumeTicket(undefined, BINDING, CONSUME_OPTIONS)).resolves.toEqual({
      ok: false,
      reason: 'ticket_missing',
    })
    expect(evalMock).not.toHaveBeenCalled()
    expect(audit.emit).not.toHaveBeenCalled()
  })

  it('格式非法 → ticket_invalid（不调 Lua）', async () => {
    const { service, evalMock } = createTicketService()
    await expect(service.consumeTicket('garbage', BINDING, CONSUME_OPTIONS)).resolves.toEqual({
      ok: false,
      reason: 'ticket_invalid',
    })
    expect(evalMock).not.toHaveBeenCalled()
  })

  it('lua consumed + 绑定一致 → ok；返回记录；审计 success（无 ticket 原文）', async () => {
    const ticket = validTicket()
    const { service, evalMock, audit } = createTicketService({
      evalResult: ['consumed', JSON.stringify(makeTicketRecord())],
    })
    const out = await service.consumeTicket(ticket, BINDING, CONSUME_OPTIONS)
    expect(out.ok).toBe(true)
    expect(evalMock).toHaveBeenCalledWith(expect.stringContaining('SENSITIVE_TICKET:CONSUME'), {
      keys: [sensitiveTicketKey(ticket), sensitiveTicketUsedKey(ticket)],
      arguments: [String(SENSITIVE_TICKET_USED_TTL_SECONDS)],
    })
    expect(JSON.stringify(audit.emit.mock.calls)).not.toContain(ticket)
    expect(audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'success', reason: 'ticket_consumed' }),
    )
  })

  it.each([
    ['userId', { userId: 'other' }],
    ['deviceId', { deviceId: 'd1_ffffffffffffffffffffffffffffffff' }],
    ['sid', { sid: 'other-sid' }],
    ['realm', { realm: 'app' }],
    ['action', { action: 'DELETE /api/v1/other' }],
    ['resourceHash', { resourceHash: 'c'.repeat(64) }],
    ['bodyHash', { bodyHash: 'd'.repeat(64) }],
    ['level', { level: 'admin_critical' }],
    ['operationType', { operationType: 'password_change' }],
  ])('绑定不符（%s）→ ticket_binding_mismatch', async (_field, patch) => {
    const ticket = validTicket()
    const { service, audit } = createTicketService({
      evalResult: ['consumed', JSON.stringify(makeTicketRecord(patch))],
    })
    await expect(service.consumeTicket(ticket, BINDING, CONSUME_OPTIONS)).resolves.toEqual({
      ok: false,
      reason: 'ticket_binding_mismatch',
    })
    expect(audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'failure', reason: 'ticket_binding_mismatch' }),
    )
  })

  it('lua replayed（墓碑命中）→ ticket_replayed', async () => {
    const { service } = createTicketService({ evalResult: ['replayed'] })
    await expect(service.consumeTicket(validTicket(), BINDING, CONSUME_OPTIONS)).resolves.toEqual({
      ok: false,
      reason: 'ticket_replayed',
    })
  })

  it('key 不存在：内嵌 expiresAt 已过 → ticket_expired；未过 → ticket_unknown', async () => {
    const expired = generateSensitiveTicket(Date.now() - 1_000)
    const unknown = generateSensitiveTicket(Date.now() + 45_000)
    const { service } = createTicketService({ evalResult: ['unknown'] })
    await expect(service.consumeTicket(expired, BINDING, CONSUME_OPTIONS)).resolves.toEqual({
      ok: false,
      reason: 'ticket_expired',
    })
    await expect(service.consumeTicket(unknown, BINDING, CONSUME_OPTIONS)).resolves.toEqual({
      ok: false,
      reason: 'ticket_unknown',
    })
  })

  it('读到记录但 expiresAt 已过（TTL 边界）→ ticket_expired', async () => {
    const { service } = createTicketService({
      evalResult: ['consumed', JSON.stringify(makeTicketRecord({ expiresAt: Date.now() - 1 }))],
    })
    await expect(service.consumeTicket(validTicket(), BINDING, CONSUME_OPTIONS)).resolves.toEqual({
      ok: false,
      reason: 'ticket_expired',
    })
  })

  it('redis eval 异常 → fail-closed ticket_invalid（不放行）', async () => {
    const { service, evalMock } = createTicketService({ evalResult: ['consumed', '{}'] })
    evalMock.mockRejectedValueOnce(new Error('redis down'))
    await expect(service.consumeTicket(validTicket(), BINDING, CONSUME_OPTIONS)).resolves.toEqual({
      ok: false,
      reason: 'ticket_invalid',
    })
  })
})

describe('round7：checkVerificationStatus / 旧 15 分钟授权下线', () => {
  it('check 恒返回 needsVerification=true + 可用方式（不存在设备级持久授权）', async () => {
    const { service } = createTicketService({ totpEnabled: true })
    await expect(
      service.checkVerificationStatus(USER_ID, DEVICE_ID, 'account_critical', [
        'email',
        'sms',
        'mfa',
      ]),
    ).resolves.toMatchObject({
      needsVerification: true,
      availableMethods: ['mfa'],
      preferredMethod: 'mfa',
    })
  })

  it('无任何可用方式 → 40000 noVerifyMethodAvailable（与旧语义一致）', async () => {
    const { service } = createTicketService({ totpEnabled: false })
    await expect(
      service.checkVerificationStatus(USER_ID, DEVICE_ID, 'account_critical', ['mfa']),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
  })

  it('旧 15 分钟授权键不再被读取：consumeTicket 不查询 sensitive_op:*（遗留键不可能放行）', async () => {
    const { service, evalMock, get } = createTicketService()
    await service.consumeTicket(undefined, BINDING, CONSUME_OPTIONS)
    expect(get).not.toHaveBeenCalled()
    expect(evalMock).not.toHaveBeenCalled()
    // 服务已无 hasPermission / hasPermissionForOperation / grantPermission 旧 API
    expect('hasPermission' in service).toBe(false)
    expect('hasPermissionForOperation' in service).toBe(false)
    expect('grantPermission' in service).toBe(false)
  })
})
