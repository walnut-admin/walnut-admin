import { SetMetadata } from '@nestjs/common'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'

/**
 * native 预认证入口标记：登录 / refresh 入口上的「native 免签意图」—— 声明端为原生载体
 * （无 cookie jar）时 pre-auth 不要求签名：native 登录后才拿到 AT + sessionKey 并以 AT 绑定
 * 做设备握手，登录前没有 aesKey/sessionKey；登录后统一 browser-style 双因子签名。
 * 只作用于 pre-auth + 合法声明端；入口白名单不变。LINK: auth-kernel-refactor-plan.md §4.4
 */
export function WalnutAdminDecoratorNativePreAuth() {
  return SetMetadata(WalnutAdminConstDecoratorAuthMetadataKey.NATIVE_PREAUTH, true)
}
