import type { IWalnutAdminDeviceIdResolution } from '@walnut-server/cookie'
import type { IWalnutAdminClientType } from '@walnut/contract'
import { isValidDeviceId } from '@walnut-server/const/app/device'
import { getWalnutAdminDeviceIdWithSource } from '@walnut-server/cookie'
import { isBrowserClientType } from '@walnut/contract'

import { resolveGuardRequestClientType } from './client-profile'

/**
 * Guard 侧设备身份解析需要的请求事实（结构类型，单测可直接构造最小请求）。
 * 与 `IWalnutAdminExpressRequest` 的 device/declaration 字段同形，避免单测依赖完整 Express。
 */
export interface IGuardDeviceIdRequest {
  signedCookies?: unknown
  headers?: Record<string, unknown>
  body?: unknown
  query?: unknown
  user?: { ct?: IWalnutAdminClientType } | null
  auth?: {
    declaration?: {
      clientType?: IWalnutAdminClientType | null
      valid?: boolean
    } | null
    device?: {
      deviceId?: string
      source?: 'cookie' | 'header'
      verified?: boolean
    } | null
  } | null
}

export interface IGuardDeviceIdResolutionOptions {
  /**
   * 服务端端点事实：当前 handler/controller 是否声明了 `@NativePreAuth`（原生登录入口）。
   * 只来自 `Reflector` 元数据，绝不读请求 header/body/query 的客户端自报声明。
   */
  nativePreAuthEndpoint?: boolean
}

/**
 * 端门控的设备 id 解析（CAP / Lock 共用）：签名 cookie 始终信任；裸 `x-device-id`
 * 仅在服务端权威事实证明原生通道时回落（已登录 AT `ct` 原生，或 `@NativePreAuth`
 * 端点 + DeviceGuard 已写 `auth.device.verified` 的 header 来源）；自报 clientType
 * 不参与；`request.auth` 缺失 fail-closed；值必须是 `d1_` + 32 hex。
 */
export function resolveGuardDeviceIdWithSource(
  request: IGuardDeviceIdRequest,
  options: IGuardDeviceIdResolutionOptions = {},
): IWalnutAdminDeviceIdResolution | undefined {
  const resolution = getWalnutAdminDeviceIdWithSource(
    request as unknown as IWalnutAdminExpressRequest,
  )

  if (resolution === undefined || !isValidDeviceId(resolution.deviceId)) {
    return undefined
  }

  if (resolution.source === 'cookie') {
    return resolution
  }

  // header 回落的通道门控（fail-closed）：auth 上下文缺失（中间件未装配 / 最小桩）不允许
  if (request.auth === undefined || request.auth === null) {
    return undefined
  }

  if (request.user !== undefined && request.user !== null) {
    const clientType = resolveGuardRequestClientType(request)
    return isBrowserClientType(clientType) ? undefined : resolution
  }

  // 预认证：只能依赖服务端端点元数据 + DeviceGuard 已验证的设备事实，
  // 绝不能仅凭请求自报 clientType（declaration 来自 header/body/query）放开 header。
  const device = request.auth.device
  const verifiedNativeHeader =
    options.nativePreAuthEndpoint === true &&
    device !== null &&
    device !== undefined &&
    device.verified === true &&
    device.source === 'header'

  return verifiedNativeHeader ? resolution : undefined
}

/** 只要设备 id 的消费方（CAP / Lock）；来源门控由 {@link resolveGuardDeviceIdWithSource} 负责。 */
export function resolveGuardDeviceId(
  request: IGuardDeviceIdRequest,
  options: IGuardDeviceIdResolutionOptions = {},
): string | undefined {
  return resolveGuardDeviceIdWithSource(request, options)?.deviceId
}
