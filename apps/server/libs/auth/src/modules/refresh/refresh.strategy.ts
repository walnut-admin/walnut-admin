import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { PassportStrategy } from '@nestjs/passport'
import { WalnutAdminConstAppAuthStrategy } from '@walnut-server/const/app/strategy'
import { ExtractJwt, Strategy } from 'passport-jwt'

@Injectable()
export class JwtRefreshTokenStrategy extends PassportStrategy(
  Strategy,
  WalnutAdminConstAppAuthStrategy.JWT_REFRESH_TOKEN,
) {
  constructor(configService: ConfigService) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        (request: IWalnutAdminExpressRequest) => request?.realRefreshToken,
      ]),
      // set true to get payload after token is expired
      // Q: is this safe? A: payload is jti only, which is random string, so safe
      ignoreExpiration: true,
      secretOrKey: configService.get('jwt.refresh.secret') as string,
    })
  }

  async validate(
    payload: IWalnutAdminRefreshTokenPayload,
  ): Promise<IWalnutAdminRefreshTokenPayload> {
    // P1-2：RT claims 带上 realm/ct（旧 RT 没有这两个字段，按 undefined 透传）
    return {
      sid: payload.sid,
      jti: payload.jti,
      ...(payload.realm !== undefined ? { realm: payload.realm } : {}),
      ...(payload.ct !== undefined ? { ct: payload.ct } : {}),
    }
  }
}
