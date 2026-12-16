import type { CanActivate, ExecutionContext } from '@nestjs/common'
import { Injectable } from '@nestjs/common'
import { resolveClientTransportFacts } from '@walnut-server/auth'
import { WalnutAdminExceptionClientNotAllowed } from '@walnut-server/exceptions/business/auth'
import { carrierSupportsCapability } from '@walnut/contract'

/**
 * OPAQUE 客户端能力闸（纵深）：miniapp 在 WXWebAssembly 验证前 `opaqueClient:false`，
 * 任何 OPAQUE 端点（登录 / 自助 / 状态 / 管理端口令操作）都不得接受 miniapp 请求。
 * 端点 metadata 的 `@RequireClientType` 在 entry 模式与 all/default-deny 模式已拒绝；
 * 本 guard 在 observe 模式 / 未装配准入执行时也保证同一受控拒绝（40122），不进入协议实现。
 */
@Injectable()
export class AuthOpaqueClientTypeGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
    const { clientType } = resolveClientTransportFacts(request)

    if (!carrierSupportsCapability(clientType, 'opaqueClient')) {
      throw new WalnutAdminExceptionClientNotAllowed()
    }

    return true
  }
}
