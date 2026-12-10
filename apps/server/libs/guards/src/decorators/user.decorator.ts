import type { ExecutionContext } from '@nestjs/common'
import { createParamDecorator } from '@nestjs/common'
import { getWalnutAdminDeviceId, getWalnutAdminRefreshTokenJti } from '@walnut-server/cookie'

export const WalnutAdminDecoratorUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): IWalnutAdminAccessTokenPayload => {
    const request = ctx.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
    return request.user!
  },
)

// P1-4：cookie 优先，非浏览器端回落 `x-refresh-token` header / body.refreshToken
export const WalnutAdminDecoratorJti = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const request = ctx.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
    return getWalnutAdminRefreshTokenJti(request) ?? ''
  },
)

// P1-4：cookie 优先，非浏览器端回落 `x-device-id` header
export const WalnutAdminDecoratorDeviceId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const request = ctx.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
    return getWalnutAdminDeviceId(request) ?? ''
  },
)
