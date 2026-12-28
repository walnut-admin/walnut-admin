import type {
  AuthCookieService,
  AuthOpaqueCoreService,
  AuthPasswordService,
  AuthSignoutService,
} from '@walnut-server/auth'
import { WalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
import { digestLogIdentifier } from '@walnut-server/utils/mask'
import { describe, expect, it, vi } from 'vitest'
import { AuthOpaqueUserController } from '../opaque.user.controller'

/**
 * S3-3：匿名可打的失败路径（login/start handshake、login/client-error）必须显式
 * `countTowardsIdentifierLock:false` —— 否则攻击者 5 次无效请求就能把受害者账号
 * 锁 15 分钟（identifier 维度锁定只认 login/finish 的凭据校验失败）。
 */

const USER_NAME = 'victim@example.com'
const DEVICE_ID = 'device-1'

function createHarness() {
  const recordAuth = vi.fn(async (_payload: unknown) => undefined)
  const controller = new AuthOpaqueUserController(
    { setRTJtiCookie: vi.fn() } as unknown as AuthCookieService,
    {
      startLogin: vi.fn(async () => {
        throw new Error('bad handshake')
      }),
    } as unknown as AuthOpaqueCoreService,
    {} as AuthPasswordService,
    {} as AuthSignoutService,
    { recordAuth } as never,
  )

  return { controller, recordAuth }
}

function request(): IWalnutAdminExpressRequest {
  return {
    headers: {},
    realIp: '203.0.113.7',
    body: { userName: USER_NAME },
  } as unknown as IWalnutAdminExpressRequest
}

describe('opaque 登录失败路径：identifier 锁定标记 (S3-3)', () => {
  it('login/start handshake 失败 → recordAuth 明确不计入 identifier 锁定', async () => {
    const { controller, recordAuth } = createHarness()

    await expect(
      controller.startLogin(DEVICE_ID, { em: {} } as never, request(), {
        userName: USER_NAME,
        start: 'bad-start',
      }),
    ).rejects.toThrow('bad handshake')

    expect(recordAuth).toHaveBeenCalledOnce()
    expect(recordAuth.mock.calls[0]?.[0]).toMatchObject({
      authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
      identifier: digestLogIdentifier(USER_NAME),
      success: false,
      countTowardsIdentifierLock: false,
    })
  })

  it('login/client-error 上报 → recordAuth 明确不计入 identifier 锁定', async () => {
    const { controller, recordAuth } = createHarness()

    await expect(
      controller.reportClientError(DEVICE_ID, request(), {
        userName: USER_NAME,
        clientError: 'passwordError',
      }),
    ).rejects.toThrow()

    expect(recordAuth).toHaveBeenCalledOnce()
    expect(recordAuth.mock.calls[0]?.[0]).toMatchObject({
      authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
      identifier: digestLogIdentifier(USER_NAME),
      success: false,
      countTowardsIdentifierLock: false,
    })
  })
})
