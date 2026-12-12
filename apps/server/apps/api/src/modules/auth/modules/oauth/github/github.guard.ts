import type { ExecutionContext } from '@nestjs/common'
import { Injectable } from '@nestjs/common'
import { OAuthStateService } from '@walnut-server/auth'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstAppAuthStrategy } from '@walnut-server/const/app/strategy'
import { getWalnutAdminCookie } from '@walnut-server/cookie'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminGuardAuth } from '@walnut-server/guards'
import { isObservable, lastValueFrom } from 'rxjs'

@Injectable()
export class OAuthGitHubGuard extends WalnutAdminGuardAuth(
  WalnutAdminConstAppAuthStrategy.OAUTH_GITHUB,
) {
  constructor(private readonly oauthStateService: OAuthStateService) {
    super()
  }

  /**
   * 缺 code 时 passport-oauth2 的 authorize 腿会直接 302 跳回 IdP（无统一响应壳）。
   * 前置校验让缺码走受控 40000；有 code 才交给 passport 换 token。
   * 换 code 之前先验 state —— 签名（防篡改）+ 设备绑定 +
   * Redis DEL 一次性消费（防重放/登录 CSRF）。失败走同一受控 40000 壳，不进入外部 token 交换。
   */
  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()

    const code = (req.query as { code?: unknown } | undefined)?.code

    if (typeof code !== 'string' || code.length === 0) {
      throw new WalnutAdminExceptionBadRequest({
        _devMsg: 'oauth callback requires code query parameter',
      })
    }

    const deviceId = getWalnutAdminCookie(req, WalnutAdminConstCookieKeys.DEVICE_ID)
    const state = (req.query as { state?: unknown } | undefined)?.state

    // 显式声明才参与 state 交叉校验（不一致 40122）；未声明以 state 绑定为准。
    // callback 不标 @AuthFlow，保持 @Public + state 绑定，all 模式不误拒。
    const declaration = req.auth?.declaration
    const declaredClientType =
      declaration !== undefined &&
      declaration.source !== 'none' &&
      declaration.valid &&
      declaration.clientType !== null
        ? declaration.clientType
        : undefined

    const payload = await this.oauthStateService.consumeState(
      typeof state === 'string' ? state : undefined,
      deviceId,
      declaredClientType,
    )

    if (payload === null) {
      throw new WalnutAdminExceptionBadRequest({
        _devMsg: 'oauth callback state invalid, expired, replayed or issued to another device',
      })
    }

    // 把消费结果挂到请求上 —— 回调 handler 只从 req.oauthState 取 lang / deviceId
    // （不再二次解析 state query、也不回读 device cookie），投递频道的设备与 state 绑定的
    // 设备同一个值。挂点必须在 handler 之前（guard 天然满足）。
    req.oauthState = payload

    // passport AuthGuard 在该分支返回 Observable<boolean>；本方法按 Promise 收口
    const result = super.canActivate(context)
    return isObservable(result) ? lastValueFrom(result) : result
  }
}
