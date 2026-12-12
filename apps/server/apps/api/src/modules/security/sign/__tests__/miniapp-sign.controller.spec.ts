import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionClientNotAllowed,
} from '@walnut-server/exceptions/business/auth'
import { ClientType, Realm } from '@walnut/contract'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SecuritySignMiniAppController } from '../miniapp-sign.controller'

/**
 * M1：`POST /security/sign/miniapp/key` 的端白名单与通道选择。
 * - mobile-app 与 miniapp 共用 `MiniAppSignService`（同 UA / 算法 / Redis 前缀）；
 * - admin-mobile 保持独立通道；
 * - 其它端（admin-web / admin-desktop）→ 40122。
 */
describe('security/sign/miniapp key controller：native 端白名单', () => {
  const issued = { signKey: 'sign-key', signKeyId: 'sign-key-id', expiresAt: Date.now() + 60_000 }
  let miniAppSignService: { issue: ReturnType<typeof vi.fn> }
  let adminMobileSignService: { issue: ReturnType<typeof vi.fn> }
  let clientPolicyService: {
    resolve: ReturnType<typeof vi.fn>
    resolveAbsoluteTtlSeconds: ReturnType<typeof vi.fn>
  }
  let controller: SecuritySignMiniAppController

  beforeEach(() => {
    miniAppSignService = { issue: vi.fn(async () => issued) }
    adminMobileSignService = { issue: vi.fn(async () => issued) }
    clientPolicyService = {
      resolve: vi.fn(async () => ({ absoluteTtlSeconds: 3600 })),
      resolveAbsoluteTtlSeconds: vi.fn(async () => 3600),
    }

    controller = new SecuritySignMiniAppController(
      miniAppSignService as never,
      adminMobileSignService as never,
      clientPolicyService as never,
      { getRefreshTokenExpireSeconds: () => 7200 } as never,
    )
  })

  function userWith(clientType: string) {
    return { userId: 'm1-user', sid: 'm1-sid', ct: clientType } as never
  }

  it.each([ClientType.MINIAPP, ClientType.MOBILE_APP])(
    '%s → 走 app realm 共用通道（MiniAppSignService）',
    async (clientType) => {
      await expect(controller.issueKey(userWith(clientType), 'd1_m1')).resolves.toMatchObject(
        issued,
      )

      expect(miniAppSignService.issue).toHaveBeenCalledWith({
        userId: 'm1-user',
        deviceId: 'd1_m1',
        sessionId: 'm1-sid',
        ttlSeconds: 3600,
      })
      expect(adminMobileSignService.issue).not.toHaveBeenCalled()
      expect(clientPolicyService.resolve).toHaveBeenCalledWith(Realm.APP, clientType)
    },
  )

  it('admin-mobile → 走独立通道（AdminMobileSignService）', async () => {
    await expect(
      controller.issueKey(userWith(ClientType.ADMIN_MOBILE), 'd1_m1'),
    ).resolves.toMatchObject(issued)

    expect(adminMobileSignService.issue).toHaveBeenCalledWith({
      userId: 'm1-user',
      deviceId: 'd1_m1',
      sessionId: 'm1-sid',
      ttlSeconds: 3600,
    })
    expect(miniAppSignService.issue).not.toHaveBeenCalled()
    expect(clientPolicyService.resolve).toHaveBeenCalledWith(Realm.ADMIN, ClientType.ADMIN_MOBILE)
  })

  it.each([ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP])(
    '%s → 40122（签发端点只给 native 端）',
    async (clientType) => {
      await expect(controller.issueKey(userWith(clientType), 'd1_m1')).rejects.toBeInstanceOf(
        WalnutAdminExceptionClientNotAllowed,
      )

      expect(miniAppSignService.issue).not.toHaveBeenCalled()
      expect(adminMobileSignService.issue).not.toHaveBeenCalled()
    },
  )

  it('缺 sid 的 AT → 40101（不签发无会话 key）', async () => {
    await expect(
      controller.issueKey(
        { userId: 'm1-user', sid: '', ct: ClientType.MOBILE_APP } as never,
        'd1_m1',
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
  })
})
