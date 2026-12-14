import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionClientNotAllowed,
} from '@walnut-server/exceptions/business/auth'
import { ClientType, Realm } from '@walnut/contract'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SecuritySignMiniAppController } from '../miniapp-sign.controller'

/**
 * K7c：`POST /security/sign/miniapp/key` 的端白名单与通道选择。
 * - miniapp / mobile-app 的 admin 与 app 会话共用 `MiniAppSignService`
 *   （同 UA / 算法 / Redis 前缀）；会话 realm 取 AT，admin 会话读 admin 档位策略；
 * - 其它端（admin-web / admin-desktop）→ 40122。
 */
describe('security/sign/miniapp key controller：native 端白名单', () => {
  const issued = { signKey: 'sign-key', signKeyId: 'sign-key-id', expiresAt: Date.now() + 60_000 }
  let miniAppSignService: { issue: ReturnType<typeof vi.fn> }
  let clientPolicyService: {
    resolve: ReturnType<typeof vi.fn>
    resolveAbsoluteTtlSeconds: ReturnType<typeof vi.fn>
  }
  let controller: SecuritySignMiniAppController

  beforeEach(() => {
    miniAppSignService = { issue: vi.fn(async () => issued) }
    clientPolicyService = {
      resolve: vi.fn(async () => ({ absoluteTtlSeconds: 3600 })),
      resolveAbsoluteTtlSeconds: vi.fn(async () => 3600),
    }

    controller = new SecuritySignMiniAppController(
      miniAppSignService as never,
      clientPolicyService as never,
      { getRefreshTokenExpireSeconds: () => 7200 } as never,
    )
  })

  function userWith(clientType: string, realm: string = Realm.APP) {
    return { userId: 'm1-user', sid: 'm1-sid', ct: clientType, realm } as never
  }

  it.each([ClientType.MINIAPP, ClientType.MOBILE_APP])(
    '%s（app 会话）→ 共用 native 通道 + app 档位策略',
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
      expect(clientPolicyService.resolve).toHaveBeenCalledWith(Realm.APP, clientType)
    },
  )

  it.each([ClientType.MINIAPP, ClientType.MOBILE_APP])(
    '%s（admin 会话）→ 同一通道 + admin 档位策略',
    async (clientType) => {
      await expect(
        controller.issueKey(userWith(clientType, Realm.ADMIN), 'd1_m1'),
      ).resolves.toMatchObject(issued)

      expect(miniAppSignService.issue).toHaveBeenCalledWith({
        userId: 'm1-user',
        deviceId: 'd1_m1',
        sessionId: 'm1-sid',
        ttlSeconds: 3600,
      })
      expect(clientPolicyService.resolve).toHaveBeenCalledWith(Realm.ADMIN, clientType)
    },
  )

  it.each([ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP])(
    '%s → 40122（签发端点只给 native 端）',
    async (clientType) => {
      await expect(controller.issueKey(userWith(clientType), 'd1_m1')).rejects.toBeInstanceOf(
        WalnutAdminExceptionClientNotAllowed,
      )

      expect(miniAppSignService.issue).not.toHaveBeenCalled()
    },
  )

  it('缺 sid 的 AT → 40101（不签发无会话 key）', async () => {
    await expect(
      controller.issueKey(
        { userId: 'm1-user', sid: '', ct: ClientType.MOBILE_APP, realm: Realm.APP } as never,
        'd1_m1',
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
  })
})

describe('security/sign/miniapp key controller：白名单与 @RequireClientType 同源', () => {
  const metadataKey = WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE
  let miniAppSignService: { issue: ReturnType<typeof vi.fn> }
  let controller: SecuritySignMiniAppController

  const issued = { signKey: 'sign-key', signKeyId: 'sign-key-id', expiresAt: Date.now() + 60_000 }

  beforeEach(() => {
    miniAppSignService = { issue: vi.fn(async () => issued) }
    controller = new SecuritySignMiniAppController(
      miniAppSignService as never,
      {
        resolve: vi.fn(async () => ({ absoluteTtlSeconds: 3600 })),
        resolveAbsoluteTtlSeconds: vi.fn(async () => 3600),
      } as never,
      { getRefreshTokenExpireSeconds: () => 7200 } as never,
    )
  })

  function userWith(clientType: string) {
    return { userId: 'm1-user', sid: 'm1-sid', ct: clientType, realm: Realm.APP } as never
  }

  /** 临时替换类级声明，跑完恢复（控制器每次调用都现读 metadata） */
  async function withClientTypes<T>(
    clientTypes: readonly string[],
    run: () => Promise<T>,
  ): Promise<T> {
    const original = Reflect.getMetadata(metadataKey, SecuritySignMiniAppController) as
      | readonly string[]
      | undefined
    Reflect.defineMetadata(metadataKey, clientTypes, SecuritySignMiniAppController)
    try {
      return await run()
    } finally {
      Reflect.defineMetadata(metadataKey, original, SecuritySignMiniAppController)
    }
  }

  it('端点声明的就是两条 native 通道（admin-web / admin-desktop 不在白名单）', () => {
    expect(Reflect.getMetadata(metadataKey, SecuritySignMiniAppController)).toEqual([
      ClientType.MINIAPP,
      ClientType.MOBILE_APP,
    ])
  })

  it('metadata 缺失 → 所有端 40122（fail-closed，不回落手写白名单）', async () => {
    const original = Reflect.getMetadata(metadataKey, SecuritySignMiniAppController) as
      | readonly string[]
      | undefined
    Reflect.deleteMetadata(metadataKey, SecuritySignMiniAppController)
    try {
      await expect(
        controller.issueKey(userWith(ClientType.MINIAPP), 'd1_m1'),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
      expect(miniAppSignService.issue).not.toHaveBeenCalled()
    } finally {
      Reflect.defineMetadata(metadataKey, original, SecuritySignMiniAppController)
    }
  })

  it('运行期跟随 metadata：收窄后原允许端立即 40122、剩余端仍可签发', async () => {
    await withClientTypes([ClientType.MOBILE_APP], async () => {
      await expect(
        controller.issueKey(userWith(ClientType.MINIAPP), 'd1_m1'),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
      expect(miniAppSignService.issue).not.toHaveBeenCalled()

      await expect(
        controller.issueKey(userWith(ClientType.MOBILE_APP), 'd1_m1'),
      ).resolves.toMatchObject(issued)
      expect(miniAppSignService.issue).toHaveBeenCalled()
    })
  })

  it('运行期跟随 metadata：放宽后新端立即生效（声明是唯一真源）', async () => {
    await withClientTypes([ClientType.MINIAPP, ClientType.ADMIN_WEB], async () => {
      await expect(
        controller.issueKey(userWith(ClientType.ADMIN_WEB), 'd1_m1'),
      ).resolves.toMatchObject(issued)
      expect(miniAppSignService.issue).toHaveBeenCalled()

      // 声明里没有 mobile-app → 40122（不是「native 就放行」）
      await expect(
        controller.issueKey(userWith(ClientType.MOBILE_APP), 'd1_m1'),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
    })
  })
})
