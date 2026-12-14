import { SetMetadata } from '@nestjs/common'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'

/**
 * native 预认证入口标记（K3）：登录入口上的「native 免签意图」—— 声明端为非浏览器
 * 时，`AuthPolicyService.evaluateSign` 在 pre-auth 不要求签名（此时还没有 signKey）。
 * 只作用于 pre-auth + 合法声明端；登录后 native 仍要 signKey；入口白名单不变。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-kernel-refactor-plan.md §4.4
 */
export function WalnutAdminDecoratorNativePreAuth() {
  return SetMetadata(WalnutAdminConstDecoratorAuthMetadataKey.NATIVE_PREAUTH, true)
}
