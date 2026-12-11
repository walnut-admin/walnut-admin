import type { CanActivate, ExecutionContext } from '@nestjs/common'
import { Injectable } from '@nestjs/common'
import { getWalnutAdminDeviceId, getWalnutAdminRefreshTokenJti } from '@walnut-server/cookie'
import { WalnutAdminExceptionAccessTokenExpired } from '@walnut-server/exceptions/business/auth'
import { AuthRefreshSharedService } from './shared/refresh.shared.service'

/**
 * 事务外的 RT 入口闸（与 `JwtRefreshGuard` 同口径）。
 *
 * 三个 MFA verify 端点（`/auth/mfa/verify`、`/system/user/mfa/totp/verify`、
 * `/system/user/mfa/webauthn/authenticate/verify`）都会在 `@WalnutTx()` 事务内
 * revoke-and-insert 轮换 RT。撤销语义必须与 refresh 一致：**入口先判撤销行** ——
 *
 * - 查无 / 已撤销（非 rotate）→ 40102；
 * - 轮换旧 jti 在宽限期外重放 → reuse detection：撤销该设备 RT + 会话，40124；
 * - `absolute_expires_at` 到点 → 撤销 RT + 会话，40123。
 *
 * 时序关键：这些写腿必须发生在**事务外**。事务内抛错会整体回滚，`handleRevokedRefreshToken`
 * 的撤销（以及 after-commit 的会话清理）会跟着回滚 —— 与 refresh 把校验放在
 * `JwtRefreshGuard`（guards 先于 interceptors 执行）是同一个理由。
 *
 * RT-01（2026-12-11 安全复审）：本守卫不做 RT 验签（RT 不是 MFA verify 的认证因子，
 * AT 已由全局 JWT guard 验过），因此**必须把调用者 AT 身份一并交给入口闸**：撤销分支
 * 是有副作用的写腿，只认 jti 会让 A 的 AT + B 的旧 jti 撤销 B 的 RT / 会话（DoS）。
 * refresh 自身仍走 `JwtRefreshGuard` 的 bearer 语义（RT JWT 验签），不经过这里的
 * 调用者绑定。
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
