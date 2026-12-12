import type {
  AuthCookieService,
  AuthOpaqueCoreService,
  AuthPasswordService,
  AuthSignoutService,
} from '@walnut-server/auth'
import type { WalnutTxContext } from '@walnut-server/db'
import type { SysLogAuthSharedService } from '@walnut-server/system'
import { ClientType, WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { AuthOpaqueUserController } from '../opaque.user.controller'

/**
 * OPAQUE `login/finish` 的 RT 交付判据：只看 RT 行的 `client_type`（与 OTP / refresh
 * 共用 `shouldExposeRefreshTokenInBody`）。finish 原先不回 `refreshToken`，非浏览器端
 * 没有 cookie jar ⇒ 刷新必 40102；改后浏览器行为不变（仍不回 jti）。
 * 入口白名单当前不放行 miniapp，故用控制器直调 + mock 的 RT 行 ct 覆盖该分支。
 */

type FinishLoginResult = Awaited<ReturnType<AuthOpaqueCoreService['finishLogin']>>

const USER = { userId: '00000000-0000-4000-8000-000000000001', userName: 'someone' }
const DEVICE_ID = `d1_${'a'.repeat(32)}`
const TX_CONTEXT = { em: { marker: 'entity-manager' } } as unknown as WalnutTxContext

function createHarness(rowClientType: FinishLoginResult['clientType']) {
  const finishLogin = vi.fn(async () => ({
    accessToken: 'access-token',
    refreshTokenJti: 'refresh-jti',
    clientType: rowClientType,
    authSessionKey: 'session-key',
  }))

  const controller = new AuthOpaqueUserController(
    { setRTJtiCookie: vi.fn() } as unknown as AuthCookieService,
    { finishLogin } as unknown as AuthOpaqueCoreService,
    {} as AuthPasswordService,
    {} as AuthSignoutService,
    {} as SysLogAuthSharedService,
  )

  return { controller, finishLogin }
}

function requestDeclaring(clientType: string): IWalnutAdminExpressRequest {
  return {
    headers: { [WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]: clientType },
    realIp: '127.0.0.1',
  } as unknown as IWalnutAdminExpressRequest
}

async function finishLogin(
  rowClientType: FinishLoginResult['clientType'],
  declaredClientType: string,
) {
  const { controller } = createHarness(rowClientType)

  return controller.finishLogin(
    USER as never,
    DEVICE_ID,
    TX_CONTEXT,
    requestDeclaring(declaredClientType),
    {} as never,
  )
}

describe('opaque login/finish：refreshToken 按 RT 行 client_type 决定是否进 body', () => {
  it('非浏览器行（miniapp）：响应体带 refreshToken + clientType', async () => {
    const result = await finishLogin(ClientType.MINIAPP, ClientType.ADMIN_WEB)

    expect(result.refreshToken).toBe('refresh-jti')
    expect(result.clientType).toBe(ClientType.MINIAPP)
    expect(result.sessionKey).toBe('session-key')
  })

  it('非浏览器行（mobile-app）：同样回 refreshToken', async () => {
    const result = await finishLogin(ClientType.MOBILE_APP, ClientType.ADMIN_WEB)

    expect(result.refreshToken).toBe('refresh-jti')
    expect(result.clientType).toBe(ClientType.MOBILE_APP)
  })

  it.each([ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const)(
    '浏览器行（%s）：body 不出现 refreshToken 键，即使入口声明成了别的端',
    async (rowClientType) => {
      const result = await finishLogin(rowClientType, ClientType.ADMIN_WEB)

      // wire 语义：DTO 上「构造方没给」= undefined，JSON 序列化后键消失
      expect(result.refreshToken).toBeUndefined()
      expect(result.clientType).toBe(rowClientType)
      expect(result.accessToken).toBe('access-token')
    },
  )

  it('行 ct 是浏览器端时，声明另一个浏览器端也不会拿到 refreshToken（声明不能放宽行判据）', async () => {
    // 入口白名单会先拦掉「声明 miniapp」，所以这里用同为白名单内的 admin-desktop 声明，
    // 验证「行 ct 优先」：RT 行是 admin-web 时 body 不出现 jti。
    const result = await finishLogin(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)

    expect(result.refreshToken).toBeUndefined()
  })
})
