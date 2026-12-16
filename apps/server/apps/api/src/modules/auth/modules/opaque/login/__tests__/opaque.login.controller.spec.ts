import { GUARDS_METADATA } from '@nestjs/common/constants'
import {
  AUTH_OPAQUE_LOGIN_THROTTLE_SERVICE_KEY,
  AuthOpaqueLoginSettingService,
  AuthOpaqueLoginStartSettingService,
} from '@walnut-server/auth'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { WalnutAdminConstDecoratorFunctionalMetadataKey } from '@walnut-server/const/decorator/functional'
import { WalnutAdminExceptionInvalidCredential } from '@walnut-server/exceptions/business/auth'
import { ClientType, Realm } from '@walnut/contract'
import { OpaqueClientError } from '@walnut/contract/identity'
import { describe, expect, it, vi } from 'vitest'
import { AuthOpaqueLoginThrottleGuard } from '../../user/opaque.user.login-throttle.guard'
import { AuthOpaqueLoginController } from '../opaque.login.controller'

const proto = AuthOpaqueLoginController.prototype
const functionalMainKey = WalnutAdminConstDecoratorFunctionalMetadataKey.MAIN_KEY
const functionalDetailKey = WalnutAdminConstDecoratorFunctionalMetadataKey.DETAIL_KEY

function handlerOf(name: keyof typeof proto): () => unknown {
  const descriptor = Object.getOwnPropertyDescriptor(proto, name)
  if (descriptor === undefined) throw new Error(`missing handler: ${String(name)}`)
  return descriptor.value as () => unknown
}

function request(): IWalnutAdminExpressRequest {
  return {
    headers: {},
    realIp: '203.0.113.7',
    body: { userName: 'canonical-user' },
  } as unknown as IWalnutAdminExpressRequest
}

describe('unified opaque login controller：metadata 契约', () => {
  it.each(['startLogin', 'finishLogin', 'reportClientError'] as const)(
    '%s：Public + AuthFlow(login) + dual realm + admin-web/admin-desktop/miniapp/mobile-app + NativePreAuth',
    (name) => {
      const handler = handlerOf(name)
      expect(
        Reflect.getMetadata(WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC, handler),
      ).toBeDefined()
      expect(Reflect.getMetadata(WalnutAdminConstDecoratorAuthMetadataKey.AUTH_FLOW, handler)).toBe(
        'login',
      )
      expect(Reflect.getMetadata(WalnutAdminConstDecoratorAuthMetadataKey.REALM, handler)).toEqual([
        Realm.ADMIN,
        Realm.APP,
      ])
      expect(
        Reflect.getMetadata(WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE, handler),
      ).toEqual([
        ClientType.ADMIN_WEB,
        ClientType.ADMIN_DESKTOP,
        ClientType.MINIAPP,
        ClientType.MOBILE_APP,
      ])
      expect(
        Reflect.getMetadata(WalnutAdminConstDecoratorAuthMetadataKey.NATIVE_PREAUTH, handler),
      ).toBe(true)
    },
  )

  it('start / finish 受 app.auth.opaque authEnable 约束；client-error 不受开关约束', () => {
    for (const name of ['startLogin', 'finishLogin'] as const) {
      expect(Reflect.getMetadata(functionalMainKey, handlerOf(name))).toBe(
        WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
      )
      expect(Reflect.getMetadata(functionalDetailKey, handlerOf(name))).toBe('authEnable')
    }
    expect(Reflect.getMetadata(functionalMainKey, handlerOf('reportClientError'))).toBeUndefined()
  })

  it('start/finish 挂专用限流动态配置 + AuthOpaqueLoginThrottleGuard', () => {
    expect(
      Reflect.getMetadata(AUTH_OPAQUE_LOGIN_THROTTLE_SERVICE_KEY, handlerOf('startLogin')),
    ).toBe(AuthOpaqueLoginStartSettingService)
    expect(
      Reflect.getMetadata(AUTH_OPAQUE_LOGIN_THROTTLE_SERVICE_KEY, handlerOf('finishLogin')),
    ).toBe(AuthOpaqueLoginSettingService)

    for (const name of ['startLogin', 'finishLogin'] as const) {
      const guards = Reflect.getMetadata(GUARDS_METADATA, handlerOf(name)) as unknown[]
      expect(guards).toContain(AuthOpaqueLoginThrottleGuard)
    }
  })
})

describe('unified opaque login controller：行为', () => {
  it('start 失败：记录失败 auth log（ident 摘要 / countTowardsIdentifierLock=false）并抛错', async () => {
    const recordAuth = vi.fn(async (_payload: unknown) => undefined)
    const controller = new AuthOpaqueLoginController(
      { setRTJtiCookie: vi.fn() } as never,
      {
        startLogin: vi.fn(async () => {
          throw new WalnutAdminExceptionInvalidCredential()
        }),
      } as never,
      { recordAuth } as never,
    )

    await expect(
      controller.startLogin('device-1', { em: {} } as never, request(), {
        identifier: 'alice@example.com',
        identifierType: 'email',
        start: 'start-req',
      } as never),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)

    expect(recordAuth).toHaveBeenCalledOnce()
    expect(recordAuth.mock.calls[0]?.[0]).toMatchObject({
      success: false,
      countTowardsIdentifierLock: false,
      identifier: expect.not.stringContaining('alice@example.com'),
    })
  })

  it('finish 成功：种 RT cookie + 记录成功 auth log（实际 realm / 凭证分发）', async () => {
    const cookie = { setRTJtiCookie: vi.fn() }
    const recordAuth = vi.fn(async (_payload: unknown) => undefined)
    const finishLogin = vi.fn(async () => ({
      tokens: {
        accessToken: 'at',
        refreshTokenJti: 'jti',
        clientType: ClientType.ADMIN_WEB,
        authSessionKey: 'session-key',
      },
      payload: {
        userId: 'user-1',
        userName: 'canonical-user',
        realm: Realm.APP,
      },
    }))
    const controller = new AuthOpaqueLoginController(
      cookie as never,
      { finishLogin } as never,
      { recordAuth } as never,
    )

    const req = request()
    const result = await controller.finishLogin('device-1', { em: {} } as never, req, {
      userName: 'canonical-user',
      finish: 'finish-req',
    })

    expect(cookie.setRTJtiCookie).toHaveBeenCalledWith(req, 'jti')
    expect(recordAuth).toHaveBeenCalledOnce()
    expect(recordAuth.mock.calls[0]?.[0]).toMatchObject({ success: true })
    expect(result.accessToken).toBe('at')
    expect(result.refreshToken).toBeUndefined()
    // 审计使用实际 payload realm
    expect(req.user).toMatchObject({ realm: Realm.APP, userName: 'canonical-user' })
  })

  it('finish 失败（40103）：记录失败 auth log 且保留 identifier 锁定标记', async () => {
    const recordAuth = vi.fn(async (_payload: unknown) => undefined)
    const error = Object.assign(new WalnutAdminExceptionInvalidCredential(), {
      countTowardsIdentifierLock: true,
    })
    const controller = new AuthOpaqueLoginController(
      { setRTJtiCookie: vi.fn() } as never,
      {
        finishLogin: vi.fn(async () => {
          throw error
        }),
      } as never,
      { recordAuth } as never,
    )

    await expect(
      controller.finishLogin('device-1', { em: {} } as never, request(), {
        userName: 'canonical-user',
        finish: 'bad',
      }),
    ).rejects.toBe(error)

    expect(recordAuth).toHaveBeenCalledOnce()
    expect(recordAuth.mock.calls[0]?.[0]).toMatchObject({
      success: false,
      countTowardsIdentifierLock: true,
    })
  })

  it('client-error：恒 40103；serverStaticKeyMismatch 告警日志不含 userName 原文', async () => {
    const recordAuth = vi.fn(async (_payload: unknown) => undefined)
    const controller = new AuthOpaqueLoginController(
      { setRTJtiCookie: vi.fn() } as never,
      {} as never,
      { recordAuth } as never,
    )
    const req = request()
    req.body = { userName: 'victim@example.com' }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    await expect(
      controller.reportClientError('device-1', req, {
        userName: 'victim@example.com',
        clientError: OpaqueClientError.PASSWORD_ERROR,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)

    expect(recordAuth.mock.calls[0]?.[0]).toMatchObject({
      success: false,
      countTowardsIdentifierLock: false,
      identifier: expect.not.stringContaining('victim@example.com'),
    })
    warn.mockRestore()
  })
})
