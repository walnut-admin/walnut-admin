import type { SysLogAuthRepoService } from '@walnut-server/system'
import type { AuthAuditService, IWalnutAdminAuthAuditEvent } from '../../audit/auth-audit.service'
import { Realm } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminAuthAuditEvent } from '../../audit/auth-audit.service'
import { LoginIntentAuditService } from '../login-intent.audit'

/**
 * Q3 · LoginIntentAuditService 单测：事件字段与 sys_log_auth 落点。
 * 判据：intentRef 是摘要前缀（不是票据）、确认端 id 可串联、exchange 行 identifier 为
 * `qr:<intentRef>`，且 DTO 里没有 ticket / verifier / 账号 / 手机号 / 邮箱。
 */
function makeService() {
  const events: IWalnutAdminAuthAuditEvent[] = []
  const authAudit = {
    emit: (event: IWalnutAdminAuthAuditEvent) => {
      events.push(event)
    },
  } as unknown as AuthAuditService
  const created: Array<Record<string, unknown>> = []
  const repo = {
    create: vi.fn(async (dto: Record<string, unknown>) => {
      created.push(dto)
      return dto
    }),
  } as unknown as SysLogAuthRepoService

  return { events, created, service: new LoginIntentAuditService(authAudit, repo) }
}

const INTENT_REF = 'abcdef123456'

describe('login intent audit：AuthAuditService 事件', () => {
  it('create / attach / approve / deny / consume / cancel / expire / reuse 的字段', () => {
    const { events, service } = makeService()

    service.create({
      outcome: 'success',
      reason: 'created',
      intentRef: INTENT_REF,
      webDeviceId: 'web-device-1',
      clientType: 'admin-web',
      realm: Realm.APP,
    })
    service.attach({
      outcome: 'success',
      reason: 'scan',
      intentRef: INTENT_REF,
      userId: 'user-1',
      deviceId: 'phone-device-1',
      clientType: 'mobile-app',
      realm: Realm.APP,
    })
    service.approve({
      outcome: 'success',
      reason: 'approved',
      intentRef: INTENT_REF,
      userId: 'user-1',
      deviceId: 'phone-device-1',
      clientType: 'mobile-app',
      method: 'confirm',
      realm: Realm.APP,
    })
    service.deny({
      outcome: 'success',
      reason: 'user_denied',
      intentRef: INTENT_REF,
      userId: 'user-1',
      deviceId: 'phone-device-1',
      clientType: 'mobile-app',
      realm: Realm.APP,
    })
    service.consume({
      outcome: 'success',
      reason: 'issued',
      intentRef: INTENT_REF,
      webDeviceId: 'web-device-1',
      clientType: 'admin-web',
      userId: 'user-1',
      realm: Realm.APP,
    })
    service.cancel({
      intentRef: INTENT_REF,
      webDeviceId: 'web-device-1',
      clientType: 'admin-web',
      realm: null,
    })
    service.expire({
      intentRef: INTENT_REF,
      kind: 'qr',
      state: 'EXPIRED',
      deviceId: 'web-device-1',
      clientType: 'admin-web',
      realm: Realm.APP,
    })
    service.reuse({
      intentRef: INTENT_REF,
      webDeviceId: 'web-device-1',
      clientType: 'admin-web',
      reason: 'consumed',
      realm: Realm.APP,
    })

    expect(events.map((event) => event.type)).toEqual([
      WalnutAdminAuthAuditEvent.LOGIN_INTENT_CREATE,
      WalnutAdminAuthAuditEvent.LOGIN_INTENT_ATTACH,
      WalnutAdminAuthAuditEvent.LOGIN_INTENT_APPROVE,
      WalnutAdminAuthAuditEvent.LOGIN_INTENT_DENY,
      WalnutAdminAuthAuditEvent.LOGIN_INTENT_CONSUME,
      WalnutAdminAuthAuditEvent.LOGIN_INTENT_CANCEL,
      WalnutAdminAuthAuditEvent.LOGIN_INTENT_EXPIRE,
      WalnutAdminAuthAuditEvent.LOGIN_INTENT_REUSE,
    ])

    for (const event of events) {
      expect(event.kind).toBe('qr')
      expect(event.intentRef).toBe(INTENT_REF)
      expect(event.realm).not.toBe(Realm.ADMIN)
    }
    expect(events[0]?.realm).toBe(Realm.APP)
    expect(events[5]?.realm).toBeNull()
    expect(events[1]).toMatchObject({
      outcome: 'success',
      userId: 'user-1',
      deviceId: 'phone-device-1',
      clientType: 'mobile-app',
      realm: Realm.APP,
    })
    expect(events[2]?.meta).toEqual({ method: 'confirm' })
    expect(events[3]).toMatchObject({ outcome: 'success', reason: 'user_denied' })
    expect(events[4]).toMatchObject({
      outcome: 'success',
      deviceId: 'web-device-1',
      clientType: 'admin-web',
      userId: 'user-1',
    })
    expect(events[6]?.meta).toEqual({ state: 'EXPIRED' })
  })
})

describe('login intent audit：sys_log_auth（仅 exchange）', () => {
  it('成功行：type=qrcode / identifier=qr:<intentRef> / client_type 票内值 / 无账号快照', async () => {
    const { created, service } = makeService()

    await service.recordQrExchange({
      success: true,
      intentRef: INTENT_REF,
      clientType: 'admin-desktop',
      webDeviceId: 'web-device-1',
      userId: 'user-1',
      realm: Realm.APP,
      ip: '127.0.0.1',
      os: 'macOS',
      browser: 'Chrome',
    })

    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({
      type: 'qrcode',
      identifier: `qr:${INTENT_REF}`,
      success: true,
      clientType: 'admin-desktop',
      realm: 'app',
      deviceId: 'web-device-1',
      userId: 'user-1',
      userName: null,
      location: null,
    })
    expect(created[0]!.msg).toContain('20000')
    expect(JSON.stringify(created[0])).not.toContain('ticket')
    expect(JSON.stringify(created[0])).not.toContain('verifier')
  })

  it('失败行：msg 用业务码 key，realm 按调用方实际值（不硬编码 admin）', async () => {
    const { created, service } = makeService()

    await service.recordQrExchange({
      success: false,
      code: 40109,
      intentRef: null,
      clientType: 'admin-web',
      webDeviceId: 'web-device-1',
      realm: Realm.APP,
    })

    expect(created[0]).toMatchObject({
      type: 'qrcode',
      identifier: 'qr:unknown',
      success: false,
      clientType: 'admin-web',
      realm: 'app',
    })
    expect(created[0]!.msg).toContain('40109')
  })
})

describe('login intent audit：device kind 与 device exchange 行', () => {
  it('device 事件全部带 kind=device（不改变 QR 默认 kind=qr）', () => {
    const { events, service } = makeService()

    service.create({
      outcome: 'success',
      reason: 'created',
      intentRef: INTENT_REF,
      webDeviceId: 'web-device-1',
      clientType: 'admin-web',
      realm: Realm.ADMIN,
      kind: 'device',
    })
    service.attach({
      outcome: 'success',
      reason: 'attach',
      intentRef: INTENT_REF,
      userId: 'user-1',
      deviceId: 'desktop-device-1',
      clientType: 'admin-desktop',
      realm: Realm.ADMIN,
      kind: 'device',
    })
    service.approve({
      outcome: 'success',
      reason: 'approved',
      intentRef: INTENT_REF,
      userId: 'user-1',
      deviceId: 'desktop-device-1',
      clientType: 'admin-desktop',
      method: 'signature',
      realm: Realm.ADMIN,
      kind: 'device',
    })
    service.deny({
      outcome: 'success',
      reason: 'user_denied',
      intentRef: INTENT_REF,
      userId: 'user-1',
      deviceId: 'desktop-device-1',
      clientType: 'admin-desktop',
      realm: Realm.ADMIN,
      kind: 'device',
    })
    service.consume({
      outcome: 'success',
      reason: 'issued',
      intentRef: INTENT_REF,
      webDeviceId: 'web-device-1',
      clientType: 'admin-web',
      userId: 'user-1',
      realm: Realm.ADMIN,
      kind: 'device',
    })
    service.expire({
      intentRef: INTENT_REF,
      kind: 'device',
      state: 'EXPIRED',
      deviceId: 'web-device-1',
      clientType: 'admin-web',
      realm: Realm.ADMIN,
    })
    service.reuse({
      intentRef: INTENT_REF,
      webDeviceId: 'web-device-1',
      clientType: 'admin-web',
      reason: 'consumed',
      realm: Realm.ADMIN,
      kind: 'device',
    })

    expect(events).toHaveLength(7)
    for (const event of events) {
      expect(event.kind).toBe('device')
      expect(event.intentRef).toBe(INTENT_REF)
    }
    expect(events[1]).toMatchObject({ deviceId: 'desktop-device-1', userId: 'user-1' })
    expect(events[2]?.meta).toEqual({ method: 'signature' })
    expect(events[4]).toMatchObject({
      deviceId: 'web-device-1',
      clientType: 'admin-web',
      userId: 'user-1',
    })
  })

  it('recordDeviceExchange 成功行：type=device / identifier=device:<intentRef>', async () => {
    const { created, service } = makeService()

    await service.recordDeviceExchange({
      success: true,
      intentRef: INTENT_REF,
      clientType: 'admin-web',
      webDeviceId: 'web-device-1',
      userId: 'user-1',
      realm: Realm.ADMIN,
      ip: '127.0.0.1',
      os: 'Windows 11',
      browser: 'Chrome',
    })

    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({
      type: 'device',
      identifier: `device:${INTENT_REF}`,
      success: true,
      clientType: 'admin-web',
      realm: 'admin',
      deviceId: 'web-device-1',
      userId: 'user-1',
      userName: null,
      location: null,
    })
    expect(created[0]!.msg).toContain('20000')
    expect(JSON.stringify(created[0])).not.toContain('intentId')
    expect(JSON.stringify(created[0])).not.toContain('challenge')
    expect(JSON.stringify(created[0])).not.toContain('verifier')
  })

  it('recordDeviceExchange 失败行：msg 用业务码 key，identifier 缺失时为 device:unknown', async () => {
    const { created, service } = makeService()

    await service.recordDeviceExchange({
      success: false,
      code: 40061,
      intentRef: null,
      clientType: 'admin-web',
      webDeviceId: 'web-device-1',
      realm: Realm.ADMIN,
    })

    expect(created[0]).toMatchObject({
      type: 'device',
      identifier: 'device:unknown',
      success: false,
      clientType: 'admin-web',
      realm: 'admin',
      deviceId: 'web-device-1',
    })
    expect(created[0]!.msg).toContain('40061')
  })

  it('sys_log_auth 写失败时吞掉（审计 best-effort，不向调用方抛）', async () => {
    const repo = {
      create: vi.fn(async () => {
        throw new Error('audit db unavailable')
      }),
    } as unknown as SysLogAuthRepoService
    const service = new LoginIntentAuditService(
      { emit: vi.fn() } as unknown as AuthAuditService,
      repo,
    )

    await expect(
      service.recordDeviceExchange({
        success: true,
        intentRef: INTENT_REF,
        clientType: 'admin-web',
        webDeviceId: 'web-device-1',
        realm: Realm.ADMIN,
      }),
    ).resolves.toBeUndefined()
  })
})
