import type { EntityManager } from 'typeorm'
import { describe, expect, it, vi } from 'vitest'
import { LoginIntentQrService } from '../login-intent.qr.service'

/**
 * QR exchange 的设备活跃写腿（trusted-device 免 MFA 修复的调用链守护）。
 * 根因：Web 设备的 sys_user_device.last_active_at 只由 monitor 心跳维护，心跳被拒/未上报时恒
 * NULL，isTrustedAndValid() 把 trusted=true 且未过期的设备判为不可信，再次 QR 登录仍落 /mfa-verified。
 * 判据：touch 目标=票内 webDeviceId+approve.userId（非确认端设备）；先 touch 再组装 AT payload；
 * payload 组装透传本次事务 em（READ COMMITTED 下不传 em 读不到未提交 touch）。
 */

const WEB_DEVICE_ID = 'd1_web_device_0001'
const MINIAPP_DEVICE_ID = 'd1_miniapp_device_0001'
const USER_ID = '11111111-1111-4111-8111-111111111111'
const EM = { marker: 'qr-exchange-em' } as unknown as EntityManager

function makeView() {
  const now = Date.now()

  return {
    v: 1,
    kind: 'qr',
    state: 'APPROVED',
    createdAt: now - 1000,
    attachDeadline: now + 60_000,
    claimDeadline: now + 60_000,
    expiresAt: now + 60_000,
    matchCode: '123456',
    challenge: null,
    targetRealm: null,
    allowedRealms: ['admin'],
    web: {
      deviceId: WEB_DEVICE_ID,
      clientType: 'admin-web',
      origin: 'https://localhost:3110',
      uaLabel: 'Chrome',
      region: null,
      ipHash: 'ip-hash',
    },
    attach: {
      userId: USER_ID,
      realm: 'admin',
      deviceId: MINIAPP_DEVICE_ID,
      clientType: 'miniapp',
      sid: 'sid-miniapp',
      at: now - 500,
    },
    approve: { userId: USER_ID, realm: 'admin', method: 'confirm', at: now - 100 },
    version: 2,
  }
}

function createHarness() {
  const order: string[] = []
  const view = makeView()

  const touchUserDeviceLastActiveAt = vi.fn(
    async (_userId: string, _deviceId: string, _em?: EntityManager) => {
      order.push('touch-last-active')
      return { lastActiveAt: new Date() }
    },
  )
  const getAccessTokenPayloadWhenUserExisted = vi.fn(
    async (_user: unknown, _deviceId: string, _em?: EntityManager, _clientType?: string) => {
      order.push('build-payload')
      return { userId: USER_ID, realm: 'admin', roleIds: [], roleNames: [] }
    },
  )
  const generateAuthTokens = vi.fn(async () => ({
    accessToken: 'access-token',
    authSessionKey: 'session-key',
    refreshTokenJti: 'refresh-jti',
    clientType: 'admin-web',
    sessionId: 'session-1',
  }))
  const ticketService = {
    readRecord: vi.fn(async () => view),
    consume: vi.fn(async () => ({ ok: true, value: { view, owner: 'consume-owner' } })),
    completeConsume: vi.fn(async () => ({ ok: true, value: {} })),
  }
  const auditService = {
    consume: vi.fn(),
    recordQrExchange: vi.fn(async () => undefined),
  }
  const metricsService = { record: vi.fn() }
  const preflightService = { assertExchangeAllowed: vi.fn(async () => undefined) }
  const clientPolicyService = {
    resolveWithMeta: vi.fn(async () => ({
      readFailed: false,
      policy: { status: true, allowedLoginChannels: ['qr'] },
    })),
  }

  const service = new LoginIntentQrService(
    ticketService as never,
    { assertQrEnabled: vi.fn(async () => undefined) } as never,
    { generateAuthTokens } as never,
    {
      findUserByUserId: vi.fn(async () => ({
        id: USER_ID,
        realm: 'admin',
        userName: 'admin',
      })),
    } as never,
    { getAccessTokenPayloadWhenUserExisted } as never,
    { assertExchange: vi.fn(async () => undefined) } as never,
    auditService as never,
    metricsService as never,
    preflightService as never,
    clientPolicyService as never,
    { touchUserDeviceLastActiveAt } as never,
  )

  return {
    service,
    order,
    touchUserDeviceLastActiveAt,
    getAccessTokenPayloadWhenUserExisted,
    generateAuthTokens,
    ticketService,
    auditService,
    preflightService,
  }
}

describe('exchange：Web 设备活跃写腿先于信任判定', () => {
  it('成功兑换：先 touch (userId, webDeviceId) 的 last_active_at，再组装 payload，并透传事务 em', async () => {
    const h = createHarness()

    const result = await h.service.exchange({
      ticket: 'ticket-any-value',
      webDeviceId: WEB_DEVICE_ID,
      em: EM,
    })

    expect(result).toEqual({
      accessToken: 'access-token',
      sessionKey: 'session-key',
      refreshTokenJti: 'refresh-jti',
      clientType: 'admin-web',
      sessionId: 'session-1',
    })
    expect(h.touchUserDeviceLastActiveAt).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      WEB_DEVICE_ID,
      EM,
    )
    // 信任判定（isTrustedAndValid）在 payload 组装里读设备行：必须同事务读，才能看到本事务的 touch
    expect(h.getAccessTokenPayloadWhenUserExisted).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: USER_ID }),
      WEB_DEVICE_ID,
      EM,
      'admin-web',
    )
    expect(h.order).toEqual(['touch-last-active', 'build-payload'])
    expect(h.generateAuthTokens).toHaveBeenCalledOnce()
    expect(h.ticketService.completeConsume).toHaveBeenCalledOnce()
    expect(h.auditService.recordQrExchange).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, webDeviceId: WEB_DEVICE_ID, userId: USER_ID }),
    )
  })

  it('不 touch 确认端（小程序）设备：活跃写腿只属于被兑换的 Web 设备行', async () => {
    const h = createHarness()

    await h.service.exchange({ ticket: 'ticket-any-value', webDeviceId: WEB_DEVICE_ID, em: EM })

    expect(h.touchUserDeviceLastActiveAt).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      WEB_DEVICE_ID,
      EM,
    )
    expect(h.touchUserDeviceLastActiveAt).not.toHaveBeenCalledWith(
      USER_ID,
      MINIAPP_DEVICE_ID,
      expect.anything(),
    )
  })
})
