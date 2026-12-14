import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { WalnutAdminExceptionDuplicateSignIn } from '@walnut-server/exceptions/business/auth'
import { ClientPolicyOnNewLogin } from '@walnut/contract'
import { AuthClientPolicyService } from '../client/client-policy.service'
import { AuthRefreshRepositoryService } from '../refresh/repo/refresh.repo.service'

/**
 * 40109 显式预检（计划 §3.8 / Q3）。
 *
 * exchange / claim 在抢占 `CONSUMING` 之前：读 `onNewLogin`；`reject` 且同
 * user × device × clientType 有现役 RT → 40109，**不消费票据**；`replace` / `allow`
 * 放行，旧会话撤销 / 并存由既有 `applyNewLoginPolicy` 执行（本服务不复制策略）。
 * 预检只做快速失败：并发赢家仍由 Q0 Lua CAS 裁决，竞态由 `generateAuthTokens` 的
 * 40109 + 票据回滚兜底。
 */
@Injectable()
export class LoginIntentPreflightService {
  constructor(
    private readonly clientPolicyService: AuthClientPolicyService,
    private readonly refreshRepo: AuthRefreshRepositoryService,
  ) {}

  /**
   * `clientType` 取票内 `web.clientType`（QR 常见 admin-web，桌面壳 admin-desktop）：
   * 40109 的维度必须与最终签发的 RT 行一致，不能固定写 admin-web。
   */
  async assertExchangeAllowed(input: {
    userId: string
    realm: IWalnutAdminRealm
    deviceId: string
    clientType: IWalnutAdminClientType
    em?: EntityManager
  }): Promise<void> {
    const policy = await this.clientPolicyService.resolve(input.realm, input.clientType)

    if (policy.onNewLogin !== ClientPolicyOnNewLogin.REJECT) {
      return
    }

    const active = await this.refreshRepo.findActiveByDeviceIdAndUserId(
      input.deviceId,
      input.userId,
      input.em,
      { lock: true },
      input.clientType,
    )

    if (active !== null) {
      throw new WalnutAdminExceptionDuplicateSignIn()
    }
  }
}
