import type { IWalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import type { IWalnutAdminClientType } from '@walnut/contract'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import {
  isWalnutAdminClientType,
  WalnutAdminConstAuthHeaderKeys,
  WalnutAdminConstRefreshTokenBodyField,
} from '@walnut/contract'

/**
 * 读取签名 cookie（操作日志拦截器随 decorator 层下沉后需要在 lib 内共用，从 app 的 `decorators/walnut/cookie.decorator.ts` 原样迁入，行为不变）。
 * 注意：返回值**不是** `string | undefined`：`cookie-parser` 对「带 `s:` 前缀但签名不对」的值返回 **`false`**（cookie-parser@1.4.7 index.js:150），所以这里的类型断言是假的。
 * 需要「拿不到就当没有」语义的调用方请用 {@link getWalnutAdminCookieString}。
 */
export function getWalnutAdminCookie(
  req: IWalnutAdminExpressRequest,
  key: IWalnutAdminConstCookieKeys,
) {
  try {
    // 单测 / 最小请求桩可能没有 signedCookies（真实请求由 cookie-parser 恒挂空对象）
    const signedCookies = req.signedCookies as Record<string, string> | undefined
    return signedCookies?.[key] as string
  } catch {
    throw new WalnutAdminExceptionBadRequest()
  }
}

/**
 * 读取签名 cookie 并归一化成「可用的字符串」（缺失 / 空串 / 签名错的 `false` → `undefined`）。
 * 为什么需要它（review CAP-4）：`cookie-parser` 对 `s:<坏签名>` 的值返回 `false`，而 `isNil(false)` 是 false ⇒ 只判 `isNil` 的调用方会拿着 `false` 继续往下走。
 * CAP guard 就是这么撞上 `createHash().update(false)` 的 `ERR_INVALID_ARG_TYPE`（body.code 50000）。
 * 判「凭据存在不存在」的一律用本函数，别再自己 `typeof` 一遍。
 */
export function getWalnutAdminCookieString(
  req: IWalnutAdminExpressRequest,
  key: IWalnutAdminConstCookieKeys,
): string | undefined {
  const value = getWalnutAdminCookie(req, key)

  if (typeof value !== 'string' || value.length === 0) {
    return undefined
  }

  return value
}

function readHeader(req: IWalnutAdminExpressRequest, name: string): string | undefined {
  const value = req.headers?.[name]

  if (typeof value === 'string' && value.length > 0) {
    return value
  }

  if (Array.isArray(value) && typeof value[0] === 'string' && value[0].length > 0) {
    return value[0]
  }

  return undefined
}

/** 设备 id 的读取来源：签名 cookie（浏览器 / 桌面壳）或 `x-device-id` header（原生端）。 */
export type IWalnutAdminDeviceIdSource = 'cookie' | 'header'

export interface IWalnutAdminDeviceIdResolution {
  deviceId: string
  source: IWalnutAdminDeviceIdSource
}

/** 读 `x-device-id` header（原生端通道；不做 cookie 回落，调用方自行定优先级）。 */
export function getWalnutAdminHeaderDeviceId(req: IWalnutAdminExpressRequest): string | undefined {
  return readHeader(req, WalnutAdminConstAuthHeaderKeys.DEVICE_ID)
}

/**
 * 读客户端自报的 clientType（仅 `x-client-type` header）。
 * **未经认证的自报值**：只给「必须区分 cookie / header 设备通道」的入口用
 * （如 device initial）；认证/授权走 Guard 侧的 fail-closed 解析。
 * 非法值不抛错，返回 undefined 由调用方按默认端（最严档位）处理。
 */
export function getWalnutAdminDeclaredClientType(
  req: IWalnutAdminExpressRequest,
): IWalnutAdminClientType | undefined {
  const value = readHeader(req, WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE)
  return isWalnutAdminClientType(value) ? value : undefined
}

/**
 * 读设备 id 并保留来源（cookie 优先，回落 header）。
 * 认证层按 AT `ct` 门控：浏览器端只认签名 cookie，header 仅非浏览器端；
 * 只要值的老消费方用 {@link getWalnutAdminDeviceId}。
 */
export function getWalnutAdminDeviceIdWithSource(
  req: IWalnutAdminExpressRequest,
): IWalnutAdminDeviceIdResolution | undefined {
  const cookieValue = getWalnutAdminCookieString(req, WalnutAdminConstCookieKeys.DEVICE_ID)

  if (cookieValue !== undefined) {
    return { deviceId: cookieValue, source: 'cookie' }
  }

  const headerValue = readHeader(req, WalnutAdminConstAuthHeaderKeys.DEVICE_ID)

  if (headerValue !== undefined) {
    return { deviceId: headerValue, source: 'header' }
  }

  return undefined
}

/**
 * 读设备 id（cookie 优先，回落 header）。仅给 DeviceGuard 等「只要值」的消费方；
 * 认证层必须用 {@link getWalnutAdminDeviceIdWithSource} 保留来源并按端门控。
 */
export function getWalnutAdminDeviceId(req: IWalnutAdminExpressRequest): string | undefined {
  return getWalnutAdminDeviceIdWithSource(req)?.deviceId
}

/**
 * refresh token jti 的读取来源：签名 cookie（浏览器 / 桌面壳）或 header / body（原生端）。
 */
export type IWalnutAdminRefreshTokenJtiSource = 'cookie' | 'header' | 'body'

export interface IWalnutAdminRefreshTokenJtiResolution {
  jti: string
  source: IWalnutAdminRefreshTokenJtiSource
}

/**
 * 读 RT jti 并保留**通道来源**（cookie → `x-refresh-token` → body.refreshToken）。
 *
 * 与 {@link getWalnutAdminRefreshTokenJti} 的差别只有来源标记：刷新入口按 RT 行的
 * `client_type` 限制通道 —— 浏览器行只允许签名 cookie，原生端才允许 header / body。
 */
export function getWalnutAdminRefreshTokenJtiWithSource(
  req: IWalnutAdminExpressRequest,
): IWalnutAdminRefreshTokenJtiResolution | undefined {
  const cookieValue = getWalnutAdminCookieString(req, WalnutAdminConstCookieKeys.RT_JTI)

  if (cookieValue !== undefined && cookieValue !== '') {
    return { jti: cookieValue, source: 'cookie' }
  }

  const headerValue = readHeader(req, WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN)
  if (headerValue !== undefined && headerValue !== '') {
    return { jti: headerValue, source: 'header' }
  }

  const body = req.body as Record<string, unknown> | undefined
  const bodyValue = body?.[WalnutAdminConstRefreshTokenBodyField]
  return typeof bodyValue === 'string' && bodyValue.length > 0
    ? { jti: bodyValue, source: 'body' }
    : undefined
}

/**
 * 原生通道 RT jti：**只看** `x-refresh-token` header / body.refreshToken（忽略 cookie）——给
 * Origin/CSRF 原生刷新豁免用（revoked RT 无法用活跃行证明 native；跨站浏览器不能无预检伪造）。
 */
export function getWalnutAdminNativeRefreshTokenJti(
  req: IWalnutAdminExpressRequest,
): { jti: string; source: 'header' | 'body' } | undefined {
  const headerValue = readHeader(req, WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN)
  if (headerValue !== undefined && headerValue !== '') {
    return { jti: headerValue, source: 'header' }
  }

  const body = req.body as Record<string, unknown> | undefined
  const bodyValue = body?.[WalnutAdminConstRefreshTokenBodyField]
  return typeof bodyValue === 'string' && bodyValue.length > 0
    ? { jti: bodyValue, source: 'body' }
    : undefined
}

/**
 * 读 refresh token 的 jti：cookie → `x-refresh-token` header → body.refreshToken。
 *
 * 返回的是 jti（随机串），真正的 signed RT 在服务端加密行里；三通道共用同一套
 * 轮换/撤销语义（见 JwtRefreshGuard）。
 */
export function getWalnutAdminRefreshTokenJti(req: IWalnutAdminExpressRequest): string | undefined {
  const cookieValue = getWalnutAdminCookieString(req, WalnutAdminConstCookieKeys.RT_JTI)

  if (cookieValue !== undefined && cookieValue !== '') {
    return cookieValue
  }

  const headerValue = readHeader(req, WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN)
  if (headerValue !== undefined && headerValue !== '') {
    return headerValue
  }

  const body = req.body as Record<string, unknown> | undefined
  const bodyValue = body?.[WalnutAdminConstRefreshTokenBodyField]
  return typeof bodyValue === 'string' && bodyValue.length > 0 ? bodyValue : undefined
}
