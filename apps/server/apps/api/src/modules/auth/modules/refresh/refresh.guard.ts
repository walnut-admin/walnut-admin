import { ExecutionContext, Injectable } from '@nestjs/common'
import { AuthGuard } from '@nestjs/passport'

import { AuthRefreshSharedService } from '@walnut-server/auth'
import { WalnutAdminConstAppAuthStrategy } from '@walnut-server/const/app/strategy'
import {
  getWalnutAdminDeviceIdWithSource,
  getWalnutAdminRefreshTokenJtiWithSource,
} from '@walnut-server/cookie'
import { WalnutAdminExceptionRefreshTokenExpired } from '@walnut-server/exceptions/business/auth'
import isNil from 'lodash/isNil.js'

@Injectable()
export class JwtRefreshGuard extends AuthGuard(WalnutAdminConstAppAuthStrategy.JWT_REFRESH_TOKEN) {
  constructor(private readonly authRefreshSharedService: AuthRefreshSharedService) {
    super({
      property: 'RT',
    })
  }

  override async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()

    // 三通道同语义；通道来源一并交下去 —— 浏览器 RT 行只允许签名 cookie 通道
    // （`x-refresh-token` / body / 未签名 `x-device-id` 对浏览器行一律 40102）。
    const jti = getWalnutAdminRefreshTokenJtiWithSource(request)
    const device = getWalnutAdminDeviceIdWithSource(request)
    const rawToken = await this.authRefreshSharedService.getTokenByJti(jti?.jti ?? '', undefined, {
      jtiSource: jti?.source,
      deviceSource: device?.source,
    })

    // put the real refresh token in request（passport 策略从这取值验签）
    request.realRefreshToken = rawToken

    return super.canActivate(context) as Promise<boolean>
  }

  // logic below will not excute, cause `ignoreExpiration` set to true
  override handleRequest<TUser>(err: any, payload: TUser, _info: any): TUser {
    // You can throw an exception based on either "info" or "err" arguments
    if (!isNil(err) || isNil(payload) || payload === false) {
      throw new WalnutAdminExceptionRefreshTokenExpired()
    }

    return payload
  }
}
