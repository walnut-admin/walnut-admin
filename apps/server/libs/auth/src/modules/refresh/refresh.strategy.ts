import { Injectable } from '@nestjs/common'
import { PassportStrategy } from '@nestjs/passport'
import { WalnutAdminConstAppAuthStrategy } from '@walnut-server/const/app/strategy'
import { JwtKeyRingService } from '@walnut-server/token'
import { ExtractJwt, Strategy } from 'passport-jwt'

@Injectable()
export class JwtRefreshTokenStrategy extends PassportStrategy(
  Strategy,
  WalnutAdminConstAppAuthStrategy.JWT_REFRESH_TOKEN,
) {
  constructor(keyRingService: JwtKeyRingService) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        (request: IWalnutAdminExpressRequest) => request?.realRefreshToken,
      ]),
      // set true to get payload after token is expired
      // Q: is this safe? A: payload is jti / sid only, which are random ids, so safe
      ignoreExpiration: true,
      // 2A：按 header `kid` 从 RT ring 选 key（AT / RT 独立）。
      // 未知 kid → passport fail → JwtRefreshGuard 收敛为 40102。
      secretOrKeyProvider: keyRingService.createSecretOrKeyProvider('refresh'),
      // 对称 secret 必须显式钉死验签算法（与 AT strategy 同口径）：
      // 不传时 jsonwebtoken 会按 token header 的 alg 选择算法（算法降级面）。
      algorithms: ['HS256'],
    })
  }

  async validate(
    payload: IWalnutAdminRefreshTokenPayload,
  ): Promise<IWalnutAdminRefreshTokenPayload> {
    // 179346：RT JWT 只认行级标识。旧 RT 里可能还带 realm / ct（历史签发），
    // 验签不受影响，这里显式丢弃 —— 端与域以 RT 行为权威，payload 不参与判定。
    return {
      sid: payload.sid,
      jti: payload.jti,
    }
  }
}
