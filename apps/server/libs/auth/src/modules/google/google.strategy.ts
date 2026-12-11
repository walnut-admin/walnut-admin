import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { PassportStrategy } from '@nestjs/passport'

import { WalnutAdminConstAppAuthStrategy } from '@walnut-server/const/app/strategy'
import { getWalnutAdminDeviceId } from '@walnut-server/cookie'
import { WalnutAdminExceptionOAuthFailed } from '@walnut-server/exceptions/business/auth'
import { ClientType } from '@walnut/contract'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { Strategy } from 'passport-local'
import { assertEndpointClientAllowed, resolveClientContext } from '../client/client-context'
import { AuthGoogleService } from './google.service'

/**
 * Google FedCM id_token 的 JWKS 端点。
 * 旧的编译期 `google-jwk.ts` 快照已删除 —— Google 轮换签名密钥后，未发版的
 * 服务会持续验签失败（kid 未命中也没有刷新重试）。`createRemoteJWKSet` 自带缓存 +
 * cooldown 内的刷新重试，密钥轮换不再需要重启/发版。
 */
const GOOGLE_JWKS_URL = new URL('https://www.googleapis.com/oauth2/v3/certs')

/** 只打 sub 的短摘要（id_token 的 email/name/picture 不再进任何日志） */
function subDigest(sub: string): string {
  return createHash('sha256').update(sub).digest('hex').slice(0, 12)
}

@Injectable()
export class AuthGoogleStrategy extends PassportStrategy(
  Strategy,
  WalnutAdminConstAppAuthStrategy.OAUTH_GOOGLE_FED_CM,
) {
  private readonly logger = new Logger(AuthGoogleStrategy.name)

  private readonly jwks = createRemoteJWKSet(GOOGLE_JWKS_URL)

  constructor(
    private readonly configService: ConfigService,
    private readonly authGoogleService: AuthGoogleService,
  ) {
    super({
      passReqToCallback: true,
      usernameField: 'credential',
      passwordField: 'credential',
    })
  }

  private decodeHeader(idToken: string) {
    try {
      const headerB64 = idToken.split('.')[0] ?? ''
      const headerJson = Buffer.from(headerB64, 'base64').toString()
      return JSON.parse(headerJson) as Record<string, unknown>
    } catch (error: any) {
      this.logger.error(`decode idToken header failed: ${error}`)
      return null
    }
  }

  async verify(idToken: string) {
    try {
      const header = this.decodeHeader(idToken)
      if (header === null) throw new Error('id_token header is not decodable')

      const clientId = this.configService.get<string>('auth.google.clientId')

      if (clientId === undefined || clientId.length === 0) {
        throw new Error('Google Client ID is not configured')
      }

      // 远程 JWKS 依据 token header 的 kid 选键；未命中时按 cooldown 重新拉取。
      // 显式钉死 RS256 —— Google id_token 只用 RSA；不传 algorithms
      // 时 jose 会接受 JWKS 里任意可用的 alg（算法降级面）。
      const { payload } = await jwtVerify(idToken, this.jwks, {
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
        audience: clientId,
        algorithms: ['RS256'],
      })

      // 不校验 email_verified 时，非 Gmail 邮箱的账号可信度不足
      if (payload.email_verified !== true) {
        throw new Error('Google email is not verified')
      }

      if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
        throw new Error('Google id_token is missing sub')
      }

      if (typeof payload.email !== 'string' || payload.email.length === 0) {
        throw new Error('Google id_token is missing email')
      }

      return payload as typeof payload & {
        sub: string
        email: string
        name?: string
        picture?: string
      }
    } catch (error: any) {
      // 只打错误信息：异常串里不会含 id_token（jose 的错误只带 reason）
      this.logger.error(`verify idToken failed: ${error}`)
      return null
    }
  }

  async validate(request: IWalnutAdminExpressRequest, credential: string, _password: string) {
    // 入口端白名单必须在**外部 id_token 校验之前** —— 非法声明得到 40099、
    // 非 admin 端得到 40122，而不是先发一次外网 JWKS 请求再 40107。
    const clientContext = resolveClientContext(request)
    assertEndpointClientAllowed(clientContext, [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP])

    const ticket = await this.verify(credential)

    if (ticket === null) {
      throw new WalnutAdminExceptionOAuthFailed()
    }

    // PII 清理 —— 原先 logger.log(JSON.stringify(ticket)) 把 email/name/sub/
    // picture 全量写进日志；这里只留 sub 的短摘要（可关联排障、不可反查身份）
    this.logger.log(`validate google sub: ${subDigest(ticket.sub)}`)

    request.identifier = ticket.email

    const deviceId = getWalnutAdminDeviceId(request) ?? ''

    return this.authGoogleService.validateGoogle(
      ticket.sub,
      ticket.email,
      request.language,
      deviceId,
      ticket.picture,
    )
  }
}
