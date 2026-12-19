import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutAdminAuthAuditEvent } from '@walnut-server/auth'
import { describe, expect, it, vi } from 'vitest'
import { SysUserMfaTotpController } from '../totp.controller'
import { SysUserMfaWebauthnController } from '../webauthn.controller'

/**
 * totp / webauthn verify 的端声明合法性由 RealmGuard 统一判定（K4 删除 controller
 * 手写 40099）；两个 controller 只负责轮换 + cookie 回种。
 */

const USER = {
  userId: 'user-1',
  userName: 'spec-user',
  sid: 'sid-1',
} as IWalnutAdminAccessTokenPayload

const USER_WITH_CONTEXT = {
  ...USER,
  realm: 'admin',
  ct: 'miniapp',
} as IWalnutAdminAccessTokenPayload

const EM = { __em: true }

function requestWith(clientType?: string): IWalnutAdminExpressRequest {
  return {
    signedCookies: {},
    headers: clientType === undefined ? {} : { 'x-client-type': clientType },
  } as unknown as IWalnutAdminExpressRequest
}

interface IMetricsStub {
  recordMfaVerify: ReturnType<typeof vi.fn>
}

function makeTotp(clientType = 'admin-web', metrics?: IMetricsStub) {
  const userMfaTotpService = {
    verifyTotp: vi.fn(async () => ({ accessToken: 'at-totp', jti: 'jti-totp', clientType })),
    bindTotp: vi.fn(async () => ({ backupCodes: ['BIND-CODE-0001'] })),
    regenerateBackupCodes: vi.fn(async () => ({ backupCodes: ['NEW-CODE-0001'] })),
  }
  const authCookieService = { setRTJtiCookie: vi.fn() }
  const authAuditService = { emit: vi.fn() }
  return {
    controller: new SysUserMfaTotpController(
      userMfaTotpService as never,
      authCookieService as never,
      authAuditService as never,
      metrics as never,
    ),
    userMfaTotpService,
    authCookieService,
    authAuditService,
    metrics,
  }
}

function makeWebauthn(clientType = 'admin-web', metrics?: IMetricsStub) {
  const userMfaWebauthnService = {
    verifyAuthentication: vi.fn(async () => ({
      accessToken: 'at-wa',
      jti: 'jti-wa',
      clientType,
    })),
    listCredentials: vi.fn(
      async () =>
        [] as Array<{
          id: string
          name: string
          deviceId: string
          credentialIdPrefix: string | null
          status: boolean
          createdAt: Date
          lastUsedAt: Date | null
        }>,
    ),
    unbindCredential: vi.fn(async () => true),
    verifyAndSaveRegistration: vi.fn(async () => true),
  }
  const authCookieService = { setRTJtiCookie: vi.fn() }
  const authAuditService = { emit: vi.fn() }
  return {
    controller: new SysUserMfaWebauthnController(
      userMfaWebauthnService as never,
      authCookieService as never,
      authAuditService as never,
      metrics as never,
    ),
    userMfaWebauthnService,
    authCookieService,
    authAuditService,
    metrics,
  }
}

describe('totp / webauthn verify：轮换写腿', () => {
  it('totp：行值为 miniapp → service 收到原参数，响应回 body 新 jti', async () => {
    const { controller, userMfaTotpService, authCookieService } = makeTotp('miniapp')
    const req = requestWith('miniapp')
    const dto = { code: '123456', trusted: false } as never

    const res = await controller.verifyTotp(
      'jti-old',
      USER,
      'dev-1',
      { em: EM } as unknown as WalnutTxContext,
      req,
      dto,
    )

    expect(userMfaTotpService.verifyTotp).toHaveBeenCalledExactlyOnceWith(
      'jti-old',
      'dev-1',
      USER,
      dto,
      EM,
    )
    expect(authCookieService.setRTJtiCookie).toHaveBeenCalledExactlyOnceWith(req, 'jti-totp')
    expect(res).toMatchObject({
      accessToken: 'at-totp',
      clientType: 'miniapp',
      refreshToken: 'jti-totp',
    })
  })

  it('webauthn：合法 admin-web → cookie 回种，响应体不出现 refreshToken', async () => {
    const { controller, userMfaWebauthnService, authCookieService } = makeWebauthn()
    const req = requestWith('admin-web')

    const res = await controller.verifyAuthentication(
      'jti-old',
      USER,
      'dev-1',
      { em: EM } as unknown as WalnutTxContext,
      req,
      { trusted: false, response: {} } as never,
    )

    expect(userMfaWebauthnService.verifyAuthentication).toHaveBeenCalledOnce()
    expect(authCookieService.setRTJtiCookie).toHaveBeenCalledExactlyOnceWith(req, 'jti-wa')
    expect(res).toMatchObject({ accessToken: 'at-wa', clientType: 'admin-web' })
    expect(res.refreshToken).toBeUndefined()
  })
})

describe('totp / webauthn verify：MFA verify 指标', () => {
  it('totp 6 位码成功 → factor=totp / success', async () => {
    const metrics: IMetricsStub = { recordMfaVerify: vi.fn() }
    const { controller } = makeTotp('miniapp', metrics)

    await controller.verifyTotp(
      'jti-old',
      USER_WITH_CONTEXT,
      'dev-1',
      { em: EM } as unknown as WalnutTxContext,
      requestWith('miniapp'),
      { code: '123456', trusted: false },
    )

    expect(metrics.recordMfaVerify).toHaveBeenCalledExactlyOnceWith({
      realm: 'admin',
      clientType: 'miniapp',
      factor: 'totp',
      success: true,
    })
  })

  it('备用码成功 → factor=backup_code / success', async () => {
    const metrics: IMetricsStub = { recordMfaVerify: vi.fn() }
    const { controller } = makeTotp('admin-web', metrics)

    await controller.verifyTotp(
      'jti-old',
      USER_WITH_CONTEXT,
      'dev-1',
      { em: EM } as unknown as WalnutTxContext,
      requestWith('admin-web'),
      { code: 'ABCD-EFGH-IJKL', trusted: false },
    )

    expect(metrics.recordMfaVerify).toHaveBeenCalledExactlyOnceWith({
      realm: 'admin',
      clientType: 'miniapp',
      factor: 'backup_code',
      success: true,
    })
  })

  it('totp 失败 → 记 failure 并原样抛回异常、不轮换 cookie', async () => {
    const metrics: IMetricsStub = { recordMfaVerify: vi.fn() }
    const { controller, userMfaTotpService, authCookieService, authAuditService } = makeTotp(
      'miniapp',
      metrics,
    )
    const boom = new Error('bad totp code')
    userMfaTotpService.verifyTotp.mockRejectedValueOnce(boom)

    await expect(
      controller.verifyTotp(
        'jti-old',
        USER_WITH_CONTEXT,
        'dev-1',
        { em: EM } as unknown as WalnutTxContext,
        requestWith('miniapp'),
        { code: '123456', trusted: false },
      ),
    ).rejects.toBe(boom)

    expect(metrics.recordMfaVerify).toHaveBeenCalledExactlyOnceWith({
      realm: 'admin',
      clientType: 'miniapp',
      factor: 'totp',
      success: false,
    })
    expect(authCookieService.setRTJtiCookie).not.toHaveBeenCalled()
    // 失败的 TOTP / 备用码验证也要留审计（含因子，不含验证码原文）
    expect(authAuditService.emit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'mfa_verify',
        outcome: 'failure',
        userId: 'user-1',
        deviceId: 'dev-1',
        sessionId: 'sid-1',
        factor: 'totp',
        reason: 'verify-failed',
      }),
    )
    expect(JSON.stringify(authAuditService.emit.mock.calls)).not.toContain('123456')
  })

  it('备用码（非 6 位数字）失败 → 审计 factor=backup_code', async () => {
    const { controller, userMfaTotpService, authAuditService } = makeTotp('admin-web')
    userMfaTotpService.verifyTotp.mockRejectedValueOnce(new Error('bad backup code'))

    await expect(
      controller.verifyTotp(
        'jti-old',
        USER_WITH_CONTEXT,
        'dev-1',
        { em: EM } as unknown as WalnutTxContext,
        requestWith('admin-web'),
        { code: 'BADC-ODE0-0000', trusted: false },
      ),
    ).rejects.toThrow('bad backup code')

    expect(authAuditService.emit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'mfa_verify',
        outcome: 'failure',
        factor: 'backup_code',
      }),
    )
    expect(JSON.stringify(authAuditService.emit.mock.calls)).not.toContain('BADC')
  })

  it('webauthn 成功 → factor=webauthn / success（realm/clientType 可回落请求 AuthContext）', async () => {
    const metrics: IMetricsStub = { recordMfaVerify: vi.fn() }
    const { controller } = makeWebauthn('miniapp', metrics)
    const req = {
      ...requestWith('miniapp'),
      auth: { subject: { realm: 'admin', clientType: 'miniapp' } },
    } as unknown as IWalnutAdminExpressRequest

    await controller.verifyAuthentication(
      'jti-old',
      USER,
      'dev-1',
      { em: EM } as unknown as WalnutTxContext,
      req,
      { trusted: false, response: {} } as never,
    )

    expect(metrics.recordMfaVerify).toHaveBeenCalledExactlyOnceWith({
      realm: 'admin',
      clientType: 'miniapp',
      factor: 'webauthn',
      success: true,
    })
  })

  it('webauthn 失败 → 记 failure 并原样抛回异常、不轮换 cookie', async () => {
    const metrics: IMetricsStub = { recordMfaVerify: vi.fn() }
    const { controller, userMfaWebauthnService, authCookieService, authAuditService } =
      makeWebauthn('admin-web', metrics)
    const boom = new Error('webauthn verification failed')
    userMfaWebauthnService.verifyAuthentication.mockRejectedValueOnce(boom)

    await expect(
      controller.verifyAuthentication(
        'jti-old',
        USER,
        'dev-1',
        { em: EM } as unknown as WalnutTxContext,
        requestWith('admin-web'),
        { trusted: false, response: {} } as never,
      ),
    ).rejects.toBe(boom)

    expect(metrics.recordMfaVerify).toHaveBeenCalledExactlyOnceWith({
      realm: 'unknown',
      clientType: 'unknown',
      factor: 'webauthn',
      success: false,
    })
    expect(authCookieService.setRTJtiCookie).not.toHaveBeenCalled()
    expect(authAuditService.emit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'mfa_verify',
        outcome: 'failure',
        factor: 'webauthn',
        reason: 'verify-failed',
      }),
    )
  })
})

describe('mfa 凭证绑定：新增专用审计事件', () => {
  it('totp bind 成功 → MFA_CREDENTIAL_BIND（factor=totp，不记录备用码 / secret）', async () => {
    const { controller, authAuditService } = makeTotp('admin-web')
    const dto = { reauthToken: 'reauth-ticket', code: '654321', name: 'Phone' } as never

    const res = await controller.bindTotp(
      USER_WITH_CONTEXT,
      'dev-1',
      { em: EM } as unknown as WalnutTxContext,
      dto,
    )

    expect(res).toMatchObject({ backupCodes: ['BIND-CODE-0001'] })
    expect(authAuditService.emit).toHaveBeenCalledExactlyOnceWith({
      type: 'mfa_credential_bind',
      outcome: 'success',
      userId: USER_WITH_CONTEXT.userId,
      realm: 'admin',
      clientType: 'miniapp',
      deviceId: 'dev-1',
      sessionId: 'sid-1',
      reason: 'totp',
      factor: 'totp',
      meta: { factor: 'totp' },
    })
    const serialized = JSON.stringify(authAuditService.emit.mock.calls)
    expect(serialized).not.toContain('BIND-CODE-0001')
    expect(serialized).not.toContain('654321')
    expect(serialized).not.toContain('reauth-ticket')
  })

  it('webauthn register/verify 成功 → MFA_CREDENTIAL_BIND（factor=webauthn，不记录凭据材料）', async () => {
    const { controller, userMfaWebauthnService, authAuditService } = makeWebauthn()
    const response = { id: 'credential-id', response: { attestationObject: 'att' } }

    const res = await controller.verifyAndSaveRegistration(USER_WITH_CONTEXT, 'dev-1', {
      name: 'Passkey',
      response,
      reauthToken: 'reauth-ticket',
    } as never)

    expect(res).toBe(true)
    expect(userMfaWebauthnService.verifyAndSaveRegistration).toHaveBeenCalledOnce()
    expect(authAuditService.emit).toHaveBeenCalledExactlyOnceWith({
      type: 'mfa_credential_bind',
      outcome: 'success',
      userId: USER_WITH_CONTEXT.userId,
      realm: 'admin',
      clientType: 'miniapp',
      deviceId: 'dev-1',
      sessionId: 'sid-1',
      reason: 'webauthn',
      factor: 'webauthn',
      meta: { factor: 'webauthn' },
    })
    const serialized = JSON.stringify(authAuditService.emit.mock.calls)
    expect(serialized).not.toContain('credential-id')
    expect(serialized).not.toContain('attestationObject')
    expect(serialized).not.toContain('reauth-ticket')
  })
})

describe('totp 备份码重新生成：controller 委托 / 审计无敏感值', () => {
  it('把 userId/deviceId/sid/body/em 传给 service，发审计事件且不记录验证码 / 备用码', async () => {
    const { controller, userMfaTotpService, authAuditService } = makeTotp('admin-web')
    const dto = { reauthToken: 'reauth-ticket-token', code: '654321' } as never

    const res = await controller.regenerateBackupCodes(
      USER_WITH_CONTEXT,
      'dev-1',
      { em: EM } as unknown as WalnutTxContext,
      dto,
    )

    expect(userMfaTotpService.regenerateBackupCodes).toHaveBeenCalledExactlyOnceWith(
      USER_WITH_CONTEXT.userId,
      'dev-1',
      'sid-1',
      dto,
      EM,
    )
    expect(res).toMatchObject({ backupCodes: ['NEW-CODE-0001'] })
    expect(authAuditService.emit).toHaveBeenCalledExactlyOnceWith({
      type: WalnutAdminAuthAuditEvent.MFA_BACKUP_CODES_REGENERATE,
      outcome: 'success',
      userId: USER_WITH_CONTEXT.userId,
      realm: 'admin',
      clientType: 'miniapp',
      deviceId: 'dev-1',
      sessionId: 'sid-1',
      reason: 'totp',
      meta: { factor: 'totp' },
    })
    const serializedAudit = JSON.stringify(authAuditService.emit.mock.calls)
    expect(serializedAudit).not.toContain('654321')
    expect(serializedAudit).not.toContain('NEW-CODE-0001')
    expect(serializedAudit).not.toContain('reauth-ticket-token')
  })
})

describe('webauthn list / unbind：自助管理 controller 委托与审计', () => {
  it('listCredentials：按当前 userId 查 service 并包成 DTO 列表', async () => {
    const { controller, userMfaWebauthnService } = makeWebauthn()
    userMfaWebauthnService.listCredentials.mockResolvedValueOnce([
      {
        id: 'cred-row-1',
        name: 'Passkey',
        deviceId: 'dev-1',
        credentialIdPrefix: 'abcdefgh',
        status: true,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        lastUsedAt: null,
      },
    ])

    const res = await controller.listCredentials(USER, 'dev-1', {
      em: EM,
    } as unknown as WalnutTxContext)

    expect(userMfaWebauthnService.listCredentials).toHaveBeenCalledExactlyOnceWith(
      'user-1',
      'dev-1',
      'sid-1',
      EM,
    )
    expect(res).toMatchObject({
      items: [{ id: 'cred-row-1', name: 'Passkey', credentialIdPrefix: 'abcdefgh' }],
    })
  })

  it('unbindCredential：委托 service 成功后发 MFA_CREDENTIAL_UNBIND 审计事件', async () => {
    const { controller, userMfaWebauthnService, authAuditService } = makeWebauthn()

    const res = await controller.unbindCredential(
      USER,
      'dev-1',
      { em: EM } as unknown as WalnutTxContext,
      'cred-row-1',
    )

    expect(res).toBe(true)
    expect(userMfaWebauthnService.unbindCredential).toHaveBeenCalledExactlyOnceWith(
      'user-1',
      'dev-1',
      'sid-1',
      'cred-row-1',
      EM,
    )
    expect(authAuditService.emit).toHaveBeenCalledExactlyOnceWith({
      type: 'mfa_credential_unbind',
      outcome: 'success',
      userId: 'user-1',
      deviceId: 'dev-1',
      sessionId: 'sid-1',
      reason: 'webauthn',
      meta: { factor: 'webauthn', credentialRowId: 'cred-row-1' },
    })
  })
})
