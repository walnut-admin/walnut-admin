import type { CanActivate, ExecutionContext } from '@nestjs/common'
import { Injectable } from '@nestjs/common'
import { getWalnutAdminDeviceId, getWalnutAdminRefreshTokenJti } from '@walnut-server/cookie'
import { WalnutAdminExceptionAccessTokenExpired } from '@walnut-server/exceptions/business/auth'
import { AuthRefreshSharedService } from './shared/refresh.shared.service'

/**
 * 事务外的 RT 入口闸（与 `JwtRefreshGuard` 同口径）：三个 MFA verify 端点都会在
 * `@WalnutTx` 内 revoke-and-insert 轮换 RT，撤销语义必须与 refresh 一致 ——
 * 查无/已撤销（非 rotate）→ 40102；宽限期外重放 → reuse detection，撤销设备 RT +
 * 会话 → 40124；`absolute_expires_at` 到点 → 撤销 RT + 会话 → 40123。
 * 时序关键：这些写腿必须在事务外，事务内抛错会连撤销与 after-commit 清理一起回滚。
 * 本守卫不做 RT 验签（AT 已由全局 JWT guard 验过），因此必须把调用者 AT 身份交给
 * 入口闸：只认 jti 会让 A 的 AT + B 的旧 jti 撤销 B 的 RT / 会话（DoS）。
 * LINK: ../../../../../../docs/src/zh-CN/content/backend/permissions/token-session.md#rt-01
 */
@Injectable()
export class AuthRefreshEntryGuard implements CanActivate {
  constructor(private readonly authRefreshSharedService: AuthRefreshSharedService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()

    // 全局 JWT guard 先于本守卫执行；user 缺失说明路由装配错误，不能退化成
    // 「只凭 jti」触发撤销副作用。
    const user = request.user
    if (user === undefined || user.userId === '') {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    // 与 JwtRefreshGuard 完全同一条入口：jti 三通道（cookie → header → body），
    // 查无 / 已撤销 / reuse / 绝对过期都在这里受控拒绝；RT 行必须归属当前 AT 的
    // (userId, deviceId) —— 不一致 40102，且不触发任何撤销。
    await this.authRefreshSharedService.getTokenByJti(
      getWalnutAdminRefreshTokenJti(request) ?? '',
      { userId: user.userId, deviceId: getWalnutAdminDeviceId(request) ?? '' },
    )

    return true
  }
}
