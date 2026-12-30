import type { KeyObject } from 'node:crypto'
import type { IWalnutAdminAuthAuditEvent } from '../../audit/auth-audit.service'
import type { ILoginIntentDeviceConfirmer } from '../login-intent.device.service'
import type { ILoginIntentView } from '../login-intent.types'
import { Buffer } from 'node:buffer'
import { generateKeyPair, sign } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { ClientType } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LoginIntentAuditService } from '../login-intent.audit'
import { buildDeviceApproveText, LoginIntentDeviceService } from '../login-intent.device.service'
import {
  getLoginIntentRef,
  hashLoginIntentHandle,
  LoginIntentKind,
  LoginIntentState,
} from '../login-intent.types'

/**
 * device intent 审计接线（计划 §2.11 / §3.7 / 审计表）：
 * `LoginIntentDeviceService` 的 create / attach / approve / deny / claim 必须发
 * `login_intent_*`（kind=device），claim 成功 / 失败写 `sys_log_auth`（type='device'、
 * identifier='device:<intentRef>'）；轮询中间态不落库；审计写失败不阻断登录。
 *
 * 使用真实 `LoginIntentAuditService`（只 mock 其两个出口），断言事件字段与落库 DTO。
 */

const NOW = Date.UTC(2026, 11, 19, 8, 0, 0)
const INTENT_ID = 'intent_device_audit_unit_123'
const INTENT_REF = getLoginIntentRef(hashLoginIntentHandle(INTENT_ID))
const CHALLENGE = 'challenge_device_audit_unit_456'
const VERIFIER = 'verifier-device-audit-unit-secret'
const WEB_DEVICE_ID = 'd1_web_device_audit_unit'
const CONF_DEVICE_ID = 'd1_desktop_device_audit_unit'
const USER_ID = 'user_device_audit_unit'
const KEY_ID = 'key-device-audit-unit'

const CONFIRMER: ILoginIntentDeviceConfirmer = {
  userId: USER_ID,

  deviceId: CONF_DEVICE_ID,
  clientType: ClientType.ADMIN_DESKTOP,
  sid: 'sid-device-audit-unit',
  userName: 'developer',
}

const WEB = {
  deviceId: WEB_DEVICE_ID,
  clientType: ClientType.ADMIN_WEB,
  origin: 'http://127.0.0.1:3100',
  uaLabel: 'Chrome 142 / Windows 11',
  region: null,
  ipHash: 'a'.repeat(64),
} as const

function makeView(state: ILoginIntentView['state'] = LoginIntentState.PENDING): ILoginIntentView {
  const hasAttach = state !== LoginIntentState.PENDING
  const hasApprove =
    state === LoginIntentState.APPROVED ||
    state === LoginIntentState.CONSUMING ||
    state === LoginIntentState.CONSUMED

  return {
    v: 1,
    kind: LoginIntentKind.DEVICE,
    state,
    createdAt: NOW - 1_000,
    attachDeadline: NOW + 120_000,
    claimDeadline: hasApprove ? NOW + 60_000 : null,
    expiresAt: NOW + 180_000,
    matchCode: '123456',
    challenge: CHALLENGE,
    web: {
      deviceId: WEB_DEVICE_ID,
      clientType: ClientType.ADMIN_WEB,
      origin: WEB.origin,
      uaLabel: WEB.uaLabel,
      region: null,
      ipHash: WEB.ipHash,
    },
    attach: hasAttach
      ? {
          userId: USER_ID,

          deviceId: CONF_DEVICE_ID,
          clientType: ClientType.ADMIN_DESKTOP,
          sid: CONFIRMER.sid,
          at: NOW - 500,
        }
      : null,
    approve: hasApprove
      ? {
          userId: USER_ID,

          method: 'signature',
          at: NOW - 100,
        }
      : null,
    version: 1,
  }
}

async function newSigningMaterial() {
  // 异步生成：同步 generateKeyPairSync 的 KEYPAIRGENREQUEST 资源永不 destroy，会被
  // --detectAsyncLeaks 误记为泄漏；异步版完成时正常收尾（见 session-key.crypto.spec 同注）。
  return new Promise<{ privateKey: KeyObject; publicKey: string }>((resolve, reject) => {
    generateKeyPair('ed25519', (error, publicKey, privateKey) => {
      if (error) {
        reject(error)
        return
      }
      const jwk = publicKey.export({ format: 'jwk' }) as { x?: string }
      resolve({ privateKey, publicKey: jwk.x ?? '' })
    })
  })
}

function signDecision(
  privateKey: Awaited<ReturnType<typeof newSigningMaterial>>['privateKey'],
  decision: 'approve' | 'deny',
): string {
  const text = buildDeviceApproveText({
    intentId: INTENT_ID,
    challenge: CHALLENGE,
    decision,
    issuedAt: NOW,
  })

  return sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64url')
}

function makeHarness(options: { auditRowFails?: boolean } = {}) {
  const events: IWalnutAdminAuthAuditEvent[] = []
  const rows: Array<Record<string, unknown>> = []
  const audit = new LoginIntentAuditService(
    {
      emit: vi.fn((event: IWalnutAdminAuthAuditEvent) => {
        events.push(event)
      }),
    } as never,
    {
      create: vi.fn(async (dto: Record<string, unknown>) => {
        if (options.auditRowFails === true) throw new Error('audit row write failed')
        rows.push(dto)
        return dto
      }),
    } as never,
  )

  const ticket = {
    create: vi.fn(),
    getStatus: vi.fn(),
    readRecord: vi.fn(),
    attach: vi.fn(),
    approve: vi.fn(),
    deny: vi.fn(),
    consume: vi.fn(),
    completeConsume: vi.fn(),
    abortConsume: vi.fn(),
  }
  const deviceKeyRepo = {
    findActiveByKeyIdAndDeviceId: vi.fn(),
    touchLastUsedAt: vi.fn(async () => undefined),
  }
  const authShared = {
    generateAuthTokens: vi.fn(async () => ({
      accessToken: 'at-device-audit-unit-secret',
      authSessionKey: 'sk-device-audit-unit-secret',
      refreshTokenJti: 'jti-device-audit-unit-secret',
      clientType: ClientType.ADMIN_WEB,
      sessionId: 'sid-device-audit-unit-secret',
    })),
  }
  const userRepo = {
    findUserByUserId: vi.fn(async () => ({ userId: USER_ID, userName: 'developer' })),
  }
  const userShared = {
    getAccessTokenPayloadWhenUserExisted: vi.fn(async () => ({ userId: USER_ID })),
  }
  const preflight = { assertExchangeAllowed: vi.fn(async () => undefined) }
  const setting = { assertDeviceLoginEnabled: vi.fn(async () => undefined) }
  const summary = { assertSigningAvailable: vi.fn() }

  const service = new LoginIntentDeviceService(
    ticket as never,
    setting as never,
    summary as never,
    deviceKeyRepo as never,
    authShared as never,
    userRepo as never,
    userShared as never,
    preflight as never,
    audit,
  )

  return {
    service,
    audit,
    events,
    rows,
    ticket,
    deviceKeyRepo,
    authShared,
    userRepo,
    userShared,
    preflight,
  }
}

function prepareClaim(h: ReturnType<typeof makeHarness>, state: ILoginIntentView['state']) {
  h.ticket.readRecord.mockResolvedValue(makeView(state))
  h.ticket.getStatus.mockResolvedValue({
    ok: true,
    value: { view: makeView(state), intentRef: INTENT_REF },
  })
  h.ticket.consume.mockResolvedValue({
    ok: true,
    value: {
      view: makeView(LoginIntentState.CONSUMING),
      intentRef: INTENT_REF,
      owner: 'owner-device-audit-unit',
      leaseUntil: NOW + 10_000,
    },
  })
  h.ticket.completeConsume.mockResolvedValue({
    ok: true,
    value: { view: makeView(LoginIntentState.CONSUMED), intentRef: INTENT_REF },
  })
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('device intent audit：create → attach → approve → claim', () => {
  it('全链写 login_intent_*（kind=device）与 sys_log_auth(type=device、identifier=device:<ref>)', async () => {
    const h = makeHarness()
    const key = await newSigningMaterial()

    h.ticket.create.mockResolvedValue({
      ok: true,
      value: {
        view: makeView(LoginIntentState.PENDING),
        intentRef: INTENT_REF,
        reused: false,
        ticket: null,
        intentId: INTENT_ID,
        verifier: VERIFIER,
      },
    })
    const created = await h.service.create({ web: WEB, replace: true })
    expect(created.intentId).toBe(INTENT_ID)
    expect(created.verifier).toBe(VERIFIER)

    h.ticket.readRecord.mockResolvedValue(makeView(LoginIntentState.PENDING))
    h.ticket.attach.mockResolvedValue({
      ok: true,
      value: { view: makeView(LoginIntentState.ATTACHED), intentRef: INTENT_REF },
    })
    expect(
      (await h.service.attach({ intentId: INTENT_ID, challenge: CHALLENGE, confirmer: CONFIRMER }))
        .state,
    ).toBe(LoginIntentState.ATTACHED)

    h.deviceKeyRepo.findActiveByKeyIdAndDeviceId.mockResolvedValue({
      keyId: KEY_ID,
      publicKey: key.publicKey,
    })
    h.ticket.readRecord.mockResolvedValue(makeView(LoginIntentState.ATTACHED))
    h.ticket.approve.mockResolvedValue({
      ok: true,
      value: { view: makeView(LoginIntentState.APPROVED), intentRef: INTENT_REF },
    })
    expect(
      (
        await h.service.approve({
          intentId: INTENT_ID,
          challenge: CHALLENGE,
          decision: 'approve',
          keyId: KEY_ID,
          signature: signDecision(key.privateKey, 'approve'),
          issuedAt: NOW,
          confirmer: CONFIRMER,
        })
      ).state,
    ).toBe(LoginIntentState.APPROVED)

    prepareClaim(h, LoginIntentState.APPROVED)
    const claimed = await h.service.claim({
      intentId: INTENT_ID,
      verifier: VERIFIER,
      webDeviceId: WEB_DEVICE_ID,
      audit: { ip: '127.0.0.1', os: 'Windows 11', browser: 'Chrome' },
    })
    expect(claimed.state).toBe('CLAIMED')

    expect(h.events.map((event) => `${event.type}:${event.outcome}`)).toEqual([
      'login_intent_create:success',
      'login_intent_attach:success',
      'login_intent_approve:success',
      'login_intent_consume:success',
    ])

    for (const event of h.events) {
      expect(event.kind).toBe('device')
      expect(event.intentRef).toBe(INTENT_REF)
    }

    expect(h.events[0]).toMatchObject({
      clientType: ClientType.ADMIN_WEB,
      deviceId: WEB_DEVICE_ID,

      reason: 'created',
    })
    expect(h.events[1]).toMatchObject({
      userId: USER_ID,
      deviceId: CONF_DEVICE_ID,
      clientType: ClientType.ADMIN_DESKTOP,

      reason: 'attach',
    })
    expect(h.events[2]).toMatchObject({
      userId: USER_ID,
      deviceId: CONF_DEVICE_ID,
      clientType: ClientType.ADMIN_DESKTOP,

      meta: { method: 'signature' },
    })
    expect(h.events[3]).toMatchObject({
      userId: USER_ID,
      deviceId: WEB_DEVICE_ID,
      clientType: ClientType.ADMIN_WEB,

      reason: 'issued',
    })

    expect(h.rows).toHaveLength(1)
    expect(h.rows[0]).toMatchObject({
      type: 'device',
      identifier: `device:${INTENT_REF}`,
      success: true,
      clientType: ClientType.ADMIN_WEB,

      deviceId: WEB_DEVICE_ID,
      userId: USER_ID,
      userName: null,
      location: null,
      ip: '127.0.0.1',
      os: 'Windows 11',
      browser: 'Chrome',
    })
    expect(String(h.rows[0]!.msg)).toContain('20000')

    const rowText = JSON.stringify(h.rows[0])
    for (const secret of [
      VERIFIER,
      CHALLENGE,
      'at-device-audit-unit-secret',
      'sk-device-audit-unit-secret',
      'jti-device-audit-unit-secret',
      'sid-device-audit-unit-secret',
    ]) {
      expect(rowText).not.toContain(secret)
    }
  })
})

describe('device intent audit：失败 / 中间态 / 旁路', () => {
  it('claim 轮询 PENDING/ATTACHED 不写 consume 与 sys_log_auth（中间态不落库）', async () => {
    const h = makeHarness()

    h.ticket.readRecord.mockResolvedValue(makeView(LoginIntentState.ATTACHED))
    h.ticket.consume.mockResolvedValue({
      ok: false,
      error: {
        reason: 'STATE_CONFLICT',
        state: LoginIntentState.ATTACHED,
        intentRef: INTENT_REF,
      },
    })
    h.ticket.getStatus.mockResolvedValue({
      ok: true,
      value: { view: makeView(LoginIntentState.ATTACHED), intentRef: INTENT_REF },
    })

    const result = await h.service.claim({
      intentId: INTENT_ID,
      verifier: VERIFIER,
      webDeviceId: WEB_DEVICE_ID,
    })

    expect(result.state).toBe(LoginIntentState.ATTACHED)
    expect(h.events).toHaveLength(0)
    expect(h.rows).toHaveLength(0)
    expect(h.preflight.assertExchangeAllowed).not.toHaveBeenCalled()
  })

  it('claim 过期：consume failure + login_intent_expire + sys_log_auth 失败行', async () => {
    const h = makeHarness()

    h.ticket.readRecord.mockResolvedValue(makeView(LoginIntentState.ATTACHED))
    h.ticket.consume.mockResolvedValue({
      ok: false,
      error: { reason: 'EXPIRED', state: LoginIntentState.EXPIRED, intentRef: INTENT_REF },
    })

    await expect(
      h.service.claim({ intentId: INTENT_ID, verifier: VERIFIER, webDeviceId: WEB_DEVICE_ID }),
    ).rejects.toThrow()

    expect(h.events.map((event) => `${event.type}:${event.outcome}`)).toEqual([
      'login_intent_consume:failure',
      'login_intent_expire:failure',
    ])
    expect(h.events[0]).toMatchObject({ kind: 'device', intentRef: INTENT_REF, reason: 'expired' })
    expect(h.events[1]).toMatchObject({
      kind: 'device',
      intentRef: INTENT_REF,
      meta: { state: LoginIntentState.EXPIRED },
    })

    expect(h.rows).toHaveLength(1)
    expect(h.rows[0]).toMatchObject({
      type: 'device',
      identifier: `device:${INTENT_REF}`,
      success: false,
      clientType: ClientType.ADMIN_WEB,

      deviceId: WEB_DEVICE_ID,
      userName: null,
    })
    expect(String(h.rows[0]!.msg)).toContain('40061')
  })

  it('claim 重放（CONSUMED）：consume failure + login_intent_reuse + sys_log_auth 失败行', async () => {
    const h = makeHarness()

    h.ticket.readRecord.mockResolvedValue(makeView(LoginIntentState.CONSUMED))
    h.ticket.consume.mockResolvedValue({
      ok: false,
      error: {
        reason: 'STATE_CONFLICT',
        state: LoginIntentState.CONSUMED,
        intentRef: INTENT_REF,
      },
    })

    await expect(
      h.service.claim({ intentId: INTENT_ID, verifier: VERIFIER, webDeviceId: WEB_DEVICE_ID }),
    ).rejects.toThrow()

    expect(h.events.map((event) => `${event.type}:${event.outcome}`)).toEqual([
      'login_intent_consume:failure',
      'login_intent_reuse:failure',
    ])
    expect(h.events[0]).toMatchObject({ kind: 'device', reason: 'reuse' })
    expect(h.events[1]).toMatchObject({ kind: 'device', reason: 'consumed' })

    expect(h.rows).toHaveLength(1)
    expect(h.rows[0]).toMatchObject({
      type: 'device',
      identifier: `device:${INTENT_REF}`,
      success: false,
      userId: USER_ID,
    })
    expect(String(h.rows[0]!.msg)).toContain('40062')
  })

  it('deny 成功记 login_intent_deny；approve 验签失败记 failure（kind=device，不写 sys_log_auth）', async () => {
    const h = makeHarness()
    const key = await newSigningMaterial()

    h.deviceKeyRepo.findActiveByKeyIdAndDeviceId.mockResolvedValue({
      keyId: KEY_ID,
      publicKey: key.publicKey,
    })
    h.ticket.readRecord.mockResolvedValue(makeView(LoginIntentState.ATTACHED))

    await expect(
      h.service.approve({
        intentId: INTENT_ID,
        challenge: CHALLENGE,
        decision: 'approve',
        keyId: KEY_ID,
        signature: 'not-a-valid-device-signature',
        issuedAt: NOW,
        confirmer: CONFIRMER,
      }),
    ).rejects.toThrow()

    expect(h.events.at(-1)).toMatchObject({
      type: 'login_intent_approve',
      outcome: 'failure',
      kind: 'device',
      reason: 'signature_invalid',
      userId: USER_ID,
      deviceId: CONF_DEVICE_ID,
      clientType: ClientType.ADMIN_DESKTOP,
    })

    h.ticket.deny.mockResolvedValue({
      ok: true,
      value: { view: makeView(LoginIntentState.DENIED), intentRef: INTENT_REF },
    })
    const denied = await h.service.deny({
      intentId: INTENT_ID,
      challenge: CHALLENGE,
      decision: 'deny',
      keyId: KEY_ID,
      signature: signDecision(key.privateKey, 'deny'),
      issuedAt: NOW,
      confirmer: CONFIRMER,
    })
    expect(denied.state).toBe(LoginIntentState.DENIED)
    expect(h.events.at(-1)).toMatchObject({
      type: 'login_intent_deny',
      outcome: 'success',
      kind: 'device',
      reason: 'user_denied',
      userId: USER_ID,
      deviceId: CONF_DEVICE_ID,
      clientType: ClientType.ADMIN_DESKTOP,
    })

    expect(h.rows).toHaveLength(0)
  })

  it('sys_log_auth 写失败不影响 claim 成功（审计 best-effort）', async () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const h = makeHarness({ auditRowFails: true })

    prepareClaim(h, LoginIntentState.APPROVED)

    const claimed = await h.service.claim({
      intentId: INTENT_ID,
      verifier: VERIFIER,
      webDeviceId: WEB_DEVICE_ID,
    })

    expect(claimed.state).toBe('CLAIMED')
    expect(h.rows).toHaveLength(0)
    expect(
      h.events.some(
        (event) => event.type === 'login_intent_consume' && event.outcome === 'success',
      ),
    ).toBe(true)
    expect(warnSpy).toHaveBeenCalledWith(
      '[LoginIntentAudit] sys_log_auth write failed for device exchange',
    )
  })
})
