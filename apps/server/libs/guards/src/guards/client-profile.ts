import type { IWalnutAdminClientType } from '@walnut/contract'
import { DefaultClientType, isWalnutAdminClientType } from '@walnut/contract'

/**
 * Guard 链里的 clientType 解析（P1-7，2026-12-11；P1 安全复审收紧，2026-12-11）。
 *
 * 权威顺序：
 * 1. `request.user.ct` —— 已登录请求的 AT claim 由服务端签发，是**权威值**；
 * 2. 已登录但 AT 没有 `ct`（滚动发布窗口）→ 默认 `admin-web`（最严格档位）；
 * 3. **未登录 → 一律默认 `admin-web`**，不再读 header/body/query 的自报值。
 *
 * 为什么未登录不能信声明：登录 / OTP 等匿名端点也过 Device / Sign / CAP guard；
 * 自报 `x-client-type: admin-desktop` 可以选到 `require_cap=false` 的档位，等于让
 * 匿名攻击者自行关闭人机验证（安全档位降级）。服务端在认证前没有可验证的端身份，
 * 只能按最严档位处理（fail-closed）；**已登录**请求的 `ct` 来自 AT，不受此限。
 *
 * 非法声明**不抛错**（Guard 层不负责登录入参校验）：回落默认端 = 按最严档位处理。
 * 登录入口自身仍由 `resolveClientContext` 做 40099 校验（那里有服务端可验证的通道）。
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
