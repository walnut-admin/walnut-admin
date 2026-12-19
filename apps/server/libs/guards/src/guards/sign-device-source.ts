import type { IWalnutAdminClientType } from '@walnut/contract'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { isValidDeviceId } from '@walnut-server/const/app/device'
import { getWalnutAdminCookieString, getWalnutAdminHeaderDeviceId } from '@walnut-server/cookie'
import { DefaultClientType, isBrowserClientType, isWalnutAdminClientType } from '@walnut/contract'

/**
 * 签名 / 握手端点的 deviceId 来源解析（Round6 四端 browser-only；按服务端权威事实，不按自报头）。
 * - 已认证以 AT `ct` 为准：浏览器只认签名 DEVICE_ID cookie；native 只认 x-device-id header，
 *   且必须 = `auth.subject.deviceId`（JWT 以 `(userId, deviceId, sid)` 会话键证明 AT 绑定；
 *   AT 无 deviceId claim）。
 * - 未认证只允许浏览器 + 签名 cookie（admin/desktop 匿名 PoP）；native 无 AT 一律拒绝。
 * - 本模块只解析「来源 + 绑定」，不签发/不校验 PoP；sign.service / sign-pop 原语只收 deviceId。
 */
export interface ISignDeviceSourceRequest {
  signedCookies?: unknown
  headers?: Record<string, unknown>
  user?: { ct?: IWalnutAdminClientType } | null
  auth?: {
    declaration?: {
      clientType?: IWalnutAdminClientType | null
      valid?: boolean
    } | null
    subject?: {
      deviceId?: string
      clientType?: IWalnutAdminClientType
    } | null
  } | null
}

export interface ISignRequestProfile {
  clientType: IWalnutAdminClientType
  /** 原生载体（无 cookie jar）：签名原文 UA 固定 `MINIAPP_SIGN_UA`、设备身份走 header */
  native: boolean
  source: 'access-token' | 'declaration' | 'default'
}

export type ISignDeviceSourceFailureReason =
  | 'native_access_token_required'
  | 'native_device_id_missing'
  | 'native_device_not_bound'
  | 'browser_device_id_missing'
  | 'browser_device_id_invalid'

export type ISignDeviceSourceResolution =
  | {
      ok: true
      deviceId: string
      source: 'cookie' | 'header'
      profile: ISignRequestProfile
    }
  | {
      ok: false
      reason: ISignDeviceSourceFailureReason
      profile: ISignRequestProfile
    }

/**
 * 解析请求的签名载体画像：已认证用 AT `ct`（权威）；未认证用声明端（只影响本请求走
 * cookie 还是 header 的判定，不构成身份）；都没有按默认端 admin-web 兜底。
 */
export function resolveSignRequestProfile(request: ISignDeviceSourceRequest): ISignRequestProfile {
  if (request.user !== undefined && request.user !== null) {
    const clientType = isWalnutAdminClientType(request.user.ct)
      ? request.user.ct
      : DefaultClientType

    return { clientType, native: !isBrowserClientType(clientType), source: 'access-token' }
  }

  const declaration = request.auth?.declaration

  if (
    declaration !== undefined &&
    declaration !== null &&
    declaration.valid === true &&
    isWalnutAdminClientType(declaration.clientType)
  ) {
    const clientType = declaration.clientType

    return { clientType, native: !isBrowserClientType(clientType), source: 'declaration' }
  }

  return { clientType: DefaultClientType, native: false, source: 'default' }
}

export interface ISignDeviceSourceOptions {
  /** 是否再校验 `d1_` + 32hex 形态（握手控制器要求；SignGuard 保留既有浏览器路径口径） */
  validateDeviceId?: boolean
}

/**
 * 按 clientType/上下文解析签名请求的 deviceId（见文件头规则）。
 * 失败返回受控原因（不抛异常）：控制器统一映射 40605，SignGuard 统一映射 40112。
 */
export function resolveSignDeviceSource(
  request: ISignDeviceSourceRequest,
  options: ISignDeviceSourceOptions = {},
): ISignDeviceSourceResolution {
  const profile = resolveSignRequestProfile(request)
  const validateDeviceId = options.validateDeviceId === true
  const req = request as unknown as IWalnutAdminExpressRequest

  if (profile.native) {
    if (request.user === undefined || request.user === null) {
      return { ok: false, reason: 'native_access_token_required', profile }
    }

    const headerDeviceId = getWalnutAdminHeaderDeviceId(req)

    if (headerDeviceId === undefined || (validateDeviceId && !isValidDeviceId(headerDeviceId))) {
      return { ok: false, reason: 'native_device_id_missing', profile }
    }

    // AT 没有 deviceId claim：JWT 校验内核用请求设备查 `(userId, deviceId, sid)` 会话键，
    // 并把查到的 deviceId 写入 auth.subject。header 必须与它逐字节一致，才是「AT 绑定的设备」。
    const subject = request.auth?.subject

    if (
      subject === undefined ||
      subject === null ||
      subject.deviceId !== headerDeviceId ||
      subject.clientType !== profile.clientType
    ) {
      return { ok: false, reason: 'native_device_not_bound', profile }
    }

    return { ok: true, deviceId: headerDeviceId, source: 'header', profile }
  }

  // 浏览器载体：只认签名 DEVICE_ID cookie（绝不回落 x-device-id header）。
  const cookieDeviceId = getWalnutAdminCookieString(req, WalnutAdminConstCookieKeys.DEVICE_ID)

  if (cookieDeviceId === undefined) {
    return { ok: false, reason: 'browser_device_id_missing', profile }
  }

  if (validateDeviceId && !isValidDeviceId(cookieDeviceId)) {
    return { ok: false, reason: 'browser_device_id_invalid', profile }
  }

  return { ok: true, deviceId: cookieDeviceId, source: 'cookie', profile }
}
