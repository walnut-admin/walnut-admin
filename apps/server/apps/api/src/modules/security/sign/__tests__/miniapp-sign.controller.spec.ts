import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { WalnutAdminExceptionClientNotAllowed } from '@walnut-server/exceptions/business/auth'
import { ClientType } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { SecuritySignMiniAppController } from '../miniapp-sign.controller'

/**
 * Round6（方案 B）：`POST /security/sign/miniapp/key` 保留路由只为给旧端明确升级信号。
 * - 元数据仍只登记 native 两端（admin-web / admin-desktop 由 RealmGuard 40122）；
 * - 任何端调用 handler 都 40122（不再签发 per-session signKey，不能成为旁路）；
 * - SignGuard 已不接受旧 `X-Sign: v1.<kid>.<hmac>` / `X-Sign-Key-Id`（独立 40112 用例）。
 */
describe('security/sign/miniapp key controller：退役端点返回明确升级错误', () => {
  const controller = new SecuritySignMiniAppController()

  it('端点元数据仍只登记 miniapp + mobile-app（admin 端由入口 40122）', () => {
    expect(
      Reflect.getMetadata(
        WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE,
        SecuritySignMiniAppController,
      ),
    ).toEqual([ClientType.MINIAPP, ClientType.MOBILE_APP])
  })

  it('native（已认证）调用 → 40122 明确拒绝，不再签发 signKey', async () => {
    await expect(controller.issueKey()).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
  })
})
