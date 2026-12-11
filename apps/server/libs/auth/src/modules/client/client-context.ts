import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { WalnutAdminExceptionClientNotAllowed } from '@walnut-server/exceptions/business/auth'
import {
  ClientType,
  ClientTypeBodyField,
  ClientTypeHeader,
  DefaultClientType,
  getRealmByClientType,
  isBrowserClientType,
  isWalnutAdminClientType,
} from '@walnut/contract'

/**
 * 请求解析出的端上下文。来源优先级（服务端侧统一收口，避免各 controller 各写一套）：
 * 1. header `x-client-type`
 * 2. body `clientType`（JSON 登录入参）
 * 3. query `clientType`
 * 4. 默认 `admin-web`（既有客户端不带该字段 → admin realm，零回归）
 * 安全边界：clientType 是**客户端自报**的形态，服务端只用它做入口绑定 / 策略选择；
 * 真正的端级约束由「AT/RT claims × 会话记录 × RT 行」三方一致性保证（`ct` 由服务端
 * 签发，客户端改 header 只会撞 40121）。
 */
export interface IWalnutAdminClientContext {
  clientType: IWalnutAdminClientType
  realm: IWalnutAdminRealm
  isBrowser: boolean
  /** 是否显式声明（header/body/query 之一）；未声明时按默认端处理 */
  declared: boolean
}

interface IClientContextRequest {
  headers?: Record<string, unknown>
  body?: unknown
  query?: unknown
}

function readString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) {
    return value
  }
  if (Array.isArray(value) && typeof value[0] === 'string' && value[0].length > 0) {
    return value[0]
  }
  return undefined
}

function readBodyField(body: unknown): string | undefined {
  if (body === null || typeof body !== 'object') {
    return undefined
  }
  return readString((body as Record<string, unknown>)[ClientTypeBodyField])
}

function readQueryField(query: unknown): string | undefined {
  if (query === null || typeof query !== 'object') {
    return undefined
  }
  return readString((query as Record<string, unknown>)[ClientTypeBodyField])
}

/** 从请求解析端上下文；非法值受控 40099（不静默降级成 admin-web） */
export function resolveClientContext(req: IClientContextRequest): IWalnutAdminClientContext {
  const headerValue = readString(req.headers?.[ClientTypeHeader])
  const bodyValue = readBodyField(req.body)
  const queryValue = readQueryField(req.query)

  const raw = headerValue ?? bodyValue ?? queryValue
  const declared = raw !== undefined

  if (raw !== undefined && !isWalnutAdminClientType(raw)) {
    throw new WalnutAdminExceptionRequestDataError(
      `Invalid clientType: ${String(raw)} (expected one of ${Object.values(ClientType).join(', ')})`,
    )
  }

  const clientType = raw ?? DefaultClientType

  return {
    clientType,
    realm: getRealmByClientType(clientType),
    isBrowser: isBrowserClientType(clientType),
    declared,
  }
}

/**
 * 响应体是否回传 RT jti —— 只看 **RT 行的 `client_type`**（服务端签发值），
 * 不看请求自报。浏览器 / 桌面壳只走 HttpOnly cookie：即使声明 miniapp 也不能从
 * body 拿到 jti；原生端没有 cookie jar，轮换后的新 jti 必须回 body。
 * 四个轮换端点（refresh / mfa / totp / webauthn）与 OTP 登录共用，避免 5 处漂移。
 */
export function shouldExposeRefreshTokenInBody(rtRowClientType: IWalnutAdminClientType): boolean {
  return !isBrowserClientType(rtRowClientType)
}

/**
 * 登录入口的 clientType 白名单（纯函数版，供 controller 直接调用，不需要 DI）。
 * 与两个强制开关无关：入口允许集是能力声明 —— 例如 miniapp 不能走 admin OPAQUE
 * 口令登录。声明之外的端一律 40122。
 */
export function assertEndpointClientAllowed(
  context: IWalnutAdminClientContext,
  allowed: readonly IWalnutAdminClientType[],
) {
  if (!allowed.includes(context.clientType)) {
    throw new WalnutAdminExceptionClientNotAllowed()
  }
}
