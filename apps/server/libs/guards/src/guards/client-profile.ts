import type { IWalnutAdminClientType } from '@walnut/contract'
import { DefaultClientType, isWalnutAdminClientType } from '@walnut/contract'

/**
 * Guard 链里的 clientType 解析（收紧）。权威顺序：1. `request.user.ct` —— 已登录请求的 AT claim 由服务端签发，是**权威值**；
 * 2. 已登录但 AT 没有 `ct`（滚动发布窗口）→ 默认 `admin-web`（最严格档位）；
 * 3. **未登录 → 该 helper 默认 `admin-web`**（不再用 header/body/query 自报值选通道/兜底档位）。
 * 注意：pre-auth 的 Device/Sign 义务由 AuthPolicyService 按 `request.auth.declaration` 选择声明端
 * 策略行（F-05；缺失/非法声明回落 `(admin, admin-web)` 最严兜底），本 helper 只决定 guard 自身
 * 的通道/兜底端，不参与策略行选择；声明不能降低安全下限（启用端 validation 强制 device+sign）。
 * 非法声明**不抛错**（Guard 层不负责登录入参校验）：回落默认端 = 按最严档位处理。
 * 登录入口的非法声明 40099 由 `AdmissionGuard` 对消费声明的入口执行。
 */
export interface IGuardClientTypeRequest {
  headers?: Record<string, unknown>
  body?: unknown
  query?: unknown
  user?: { ct?: IWalnutAdminClientType } | null
}

export function resolveGuardRequestClientType(
  request: IGuardClientTypeRequest,
): IWalnutAdminClientType {
  // 已登录：AT 的 ct 是服务端签发的权威值；缺 ct 也按默认端（不回落到自报值）
  if (request.user !== undefined && request.user !== null) {
    const fromToken = request.user.ct
    return isWalnutAdminClientType(fromToken) ? fromToken : DefaultClientType
  }

  // 未登录：忽略一切客户端声明，一律按最严格档位
  return DefaultClientType
}
