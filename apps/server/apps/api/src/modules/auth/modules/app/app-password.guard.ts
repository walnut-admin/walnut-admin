import { Injectable } from '@nestjs/common'
import { WALNUT_ADMIN_APP_PASSWORD_STRATEGY } from '@walnut-server/auth'
import { WalnutAdminGuardAuth } from '@walnut-server/guards'

/**
 * app realm 账号密码登录的 passport mixin guard（B4）。
 * 失败路径由 `WalnutAdminGuardAuth.handleRequest` 统一写 auth log / 失败风控；
 * `@WalnutAdminDecoratorAuthLog(APP_PASSWORD)` 的拦截器负责成功路径。
 */
@Injectable()
export class AppPasswordGuard extends WalnutAdminGuardAuth(WALNUT_ADMIN_APP_PASSWORD_STRATEGY) {
  constructor() {
    super()
  }
}
