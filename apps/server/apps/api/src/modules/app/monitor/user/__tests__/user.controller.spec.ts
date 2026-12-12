import type { AppMonitorUserService } from '@walnut-server/app-domain'
import type { AuthClientPolicyService, AuthSessionService } from '@walnut-server/auth'
import type { AppTechCacheAuthzService } from '@walnut-server/cache'
import type { AppTokenService } from '@walnut-server/token'
import type { EntityManager } from 'typeorm'
import type { AppMonitorUserDTOUpdateState } from '../dto/user.dto'
import { Buffer } from 'node:buffer'
import { AuthPolicyService } from '@walnut-server/auth'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminExceptionAccessTokenExpired } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { AppMonitorUserController } from '../user.controller'

/**
 * F-47（`POST /app/monitor/user/state` 的 userId 采信口径）：该端点 Sign / JWT / CAP / Device 四守卫全 Free（匿名心跳必须可用），而 `userId` 会写进 `app_monitor_user.user_id` 并被在线列表 / sys_user_device / force-quit 链路消费 —— 客户端自报的值一律不可信。
 * 现在的口径：只有携带**通过完整 AT 校验**的身份时才采信 AT 里的 userId（`validateAccessPayload`：验签 + 会话存在 / 绝对上限 / av）；请求体里的 userId 永远被覆盖（无 AT ⇒ null，service 的 nil 过滤会丢弃，匿名心跳照常更新其余字段）。
 * 本文件钉住六条：1) 无 AT：请求体伪造 userId 无效（落 null）；
 * 2) 伪造 / 过期 AT（verifyAccessToken ⇒ null）：同样无效；
 * 3) 真 AT + 会话存在：落 AT 里的 userId，且**覆盖**请求体里伪造的另一个 id；
 * 4) 撤销后的 AT（会话键已删）：401，不得降级为匿名心跳再写行；
 * 5) 非 Bearer 形态的头：直接忽略，不调用验签（不做无意义解析）；
 * 6) 匿名心跳的其余字段（focus / left / currentRouter / auth）原样透传、业务返回不变。
 */

const DEVICE_ID = 'spec-device'
const VICTIM_USER_ID = '11111111-1111-4111-8111-111111111111'
const ATTACKER_USER_ID = '22222222-2222-4222-8222-222222222222'
const EM = { marker: 'entity-manager' } as unknown as EntityManager

interface IVerifiedTokenPayload {
  userId: string
  userName: string
  sid: string
}

function createController(
  options: { session?: Record<string, unknown> | null; realmEnforced?: boolean } = {},
) {
  const updateState = vi.fn<
    (deviceId: string, dto: Record<string, unknown>, em: EntityManager) => Promise<boolean>
  >(async () => true)
  const verifyAccessToken = vi.fn<(token: string) => Promise<IVerifiedTokenPayload | null>>(
    async () => null,
  )
  const getAuthSessionRecord = vi.fn(async () => options.session ?? null)
  const isVersionCurrent = vi.fn(async () => true)
  const getLiveSnapshot = vi.fn(async () => null)
  const isRealmEnforced = vi.fn(() => options.realmEnforced === true)

  const controller = new AppMonitorUserController(
    { updateState } as unknown as AppMonitorUserService,
    { verifyAccessToken } as unknown as AppTokenService,
    { getAuthSessionRecord } as unknown as AuthSessionService,
    { isVersionCurrent, getLiveSnapshot } as unknown as AppTechCacheAuthzService,
    {
      isClientEnforced: () => false,
      isShareTokenAllowed: async () => false,
      isRealmEnforced,
      resolve: async () => ({ status: true }),
    } as unknown as AuthClientPolicyService,
    new AuthPolicyService({
      get: (key: string) =>
        key === 'auth.client.realmEnforce'
          ? options.realmEnforced === true
          : key === 'auth.client.clientEnforce'
            ? false
            : undefined,
    } as never),
  )

  return { controller, updateState, verifyAccessToken, getAuthSessionRecord, isRealmEnforced }
}

function requestWith(authorization?: string) {
  return {
    headers: authorization === undefined ? {} : { authorization },
    // 认证层按来源门控：admin-web AT 必须配签名 DEVICE_ID cookie
    signedCookies: { [WalnutAdminConstCookieKeys.DEVICE_ID]: DEVICE_ID },
  } as unknown as IWalnutAdminExpressRequest
}

const CTX = { em: EM }

function body(patch: Record<string, unknown> = {}) {
  return {
    visitorId: 'spec-visitor',
    currentRouter: '/dashboard',
    focus: true,
    left: false,
    ...patch,
  } as unknown as AppMonitorUserDTOUpdateState
}

function payloadOf(updateState: ReturnType<typeof vi.fn>) {
  return updateState.mock.calls[0]?.[1] as Record<string, unknown>
}

describe('appMonitorUserController.monitor：userId 只认验签通过的 AT（F-47）', () => {
  it('无 Authorization：请求体里的 userId 被忽略（落 null），其余字段照常更新', async () => {
    const { controller, updateState } = createController()

    await controller.monitor(DEVICE_ID, CTX, requestWith(), body({ userId: VICTIM_USER_ID }))

    expect(updateState).toHaveBeenCalledOnce()
    expect(updateState.mock.calls[0]?.[0]).toBe(DEVICE_ID)
    expect(payloadOf(updateState).userId).toBeNull()
    // 匿名心跳的其它字段不受影响
    expect(payloadOf(updateState)).toMatchObject({
      visitorId: 'spec-visitor',
      currentRouter: '/dashboard',
      focus: true,
      left: false,
    })
  })

  it('伪造 / 过期 AT（验签返回 null）：userId 同样被忽略', async () => {
    const { controller, updateState, verifyAccessToken } = createController()
    verifyAccessToken.mockResolvedValueOnce(null)

    await controller.monitor(
      DEVICE_ID,
      CTX,
      requestWith('Bearer forged-or-expired-token'),
      body({ userId: VICTIM_USER_ID }),
    )

    expect(verifyAccessToken).toHaveBeenCalledOnce()
    expect(verifyAccessToken.mock.calls[0]?.[0]).toBe('forged-or-expired-token')
    expect(payloadOf(updateState).userId).toBeNull()
  })

  it('真 AT（验签 + 会话存在）：落 AT 里的 userId，并**覆盖**请求体里伪造的另一个 id', async () => {
    const { controller, updateState, verifyAccessToken, getAuthSessionRecord } = createController({
      session: {
        authSessionKeyHash: Buffer.from('hash'),
        realm: 'admin',
        clientType: 'admin-web',
      },
    })
    verifyAccessToken.mockResolvedValueOnce({
      userId: VICTIM_USER_ID,
      userName: 'victim',
      sid: 'sid-1',
    })

    await controller.monitor(
      DEVICE_ID,
      CTX,
      requestWith('Bearer real-access-token'),
      body({ userId: ATTACKER_USER_ID, auth: true }),
    )

    expect(getAuthSessionRecord).toHaveBeenCalledWith(VICTIM_USER_ID, DEVICE_ID, 'sid-1')
    expect(payloadOf(updateState).userId).toBe(VICTIM_USER_ID)
    expect(payloadOf(updateState).auth).toBe(true)
  })

  it('撤销后的 AT（会话键已不存在）→ 401 而不是降级为匿名心跳', async () => {
    const { controller, updateState, verifyAccessToken } = createController({ session: null })
    // 验签仍通过（签名 / 过期都成立），但 signout / kick / 改密已删掉会话键
    verifyAccessToken.mockResolvedValueOnce({
      userId: VICTIM_USER_ID,
      userName: 'victim',
      sid: 'sid-1',
    })

    await expect(
      controller.monitor(
        DEVICE_ID,
        CTX,
        requestWith('Bearer revoked-access-token'),
        body({ userId: VICTIM_USER_ID, auth: true }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)

    // 撤销后的心跳不得再写 app_monitor_user（userId 不能挂回受害者的行）
    expect(updateState).not.toHaveBeenCalled()
  })

  it('非 Bearer 形态的头（Basic / 裸 token / 空串）：不调用验签，userId 落 null', async () => {
    for (const header of ['Basic dXNlcjpwYXNz', 'raw-token-without-scheme', 'Bearer ', '   ']) {
      const { controller, updateState, verifyAccessToken } = createController()

      await controller.monitor(
        DEVICE_ID,
        CTX,
        requestWith(header),
        body({ userId: VICTIM_USER_ID }),
      )

      expect(verifyAccessToken, header).not.toHaveBeenCalled()
      expect(payloadOf(updateState).userId, header).toBeNull()
    }
  })

  it('auth=false 的登出心跳：userId 仍按 AT 结果覆盖（无 AT ⇒ null，service 的清零语义不受影响）', async () => {
    const { controller, updateState } = createController()

    await controller.monitor(
      DEVICE_ID,
      CTX,
      requestWith(),
      body({ auth: false, userId: VICTIM_USER_ID }),
    )

    expect(payloadOf(updateState)).toMatchObject({ auth: false, userId: null })
  })

  it('updateState 的业务返回值原样透传（controller 不再二次加工）', async () => {
    const { controller, updateState } = createController()
    updateState.mockResolvedValueOnce(false)

    await expect(controller.monitor(DEVICE_ID, CTX, requestWith(), body())).resolves.toBe(false)
  })
})
