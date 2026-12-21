import type { IWalnutAdminClientType } from '@walnut/contract'
import { isValidDeviceId } from '@walnut-server/const/app/device'
import {
  getWalnutAdminDeviceIdWithSource,
  getWalnutAdminHeaderDeviceId,
  getWalnutAdminNativeRefreshTokenJti,
  getWalnutAdminRefreshTokenJtiWithSource,
} from '@walnut-server/cookie'
import { ClientType } from '@walnut/contract'

/**
 * 服务端可核实的「原生会话」证明端口。
 *
 * `@CapFree('native')` 与 `AuthRequestOriginGuard` 的原生豁免不得再信任
 * `x-client-type` 请求头 / body / query（客户端自报、可伪造）。唯一可信来源是 RT 行
 * （`AuthRefreshSharedService.getRefreshSessionOwner` 返回未撤销行的
 *  `deviceId` + `clientType`），并且请求必须携带该 RT 的 jti（原生通道：header / body，
 * 不接受 cookie 通道）与匹配的合法设备 id。
 */
export interface IVerifiedRefreshSessionResolver {
  getRefreshSessionOwner: (jti: string) => Promise<{
    deviceId: string
    clientType: IWalnutAdminClientType
  }>
}

function isNativeClientType(clientType: unknown): clientType is IWalnutAdminClientType {
  return clientType === ClientType.MINIAPP || clientType === ClientType.MOBILE_APP
}

/**
 * 请求是否携带「服务端核实的原生会话」事实。
 * 任何缺失 / 非活跃 RT / 设备不匹配 / 浏览器 RT 行 / 解析失败都返回 false（fail-closed）。
 */
export async function isVerifiedNativeSessionRequest(
  request: IWalnutAdminExpressRequest,
  resolver?: IVerifiedRefreshSessionResolver,
): Promise<boolean> {
  if (resolver === undefined) {
    return false
  }

  const jti = getWalnutAdminRefreshTokenJtiWithSource(request)

  // 原生端无 cookie jar：只认 header / body 通道；cookie 通道的 RT 属于浏览器模型
  if (jti === undefined || jti.source === 'cookie') {
    return false
  }

  const device = getWalnutAdminDeviceIdWithSource(request)

  if (device === undefined || !isValidDeviceId(device.deviceId)) {
    return false
  }

  try {
    const owner = await resolver.getRefreshSessionOwner(jti.jti)

    return owner.deviceId === device.deviceId && isNativeClientType(owner.clientType)
  } catch {
    return false
  }
}

export interface INativeRefreshChannelResolver {
  getRefreshSessionOwnerIncludingRevoked: (jti: string) => Promise<
    | {
        deviceId: string
        clientType: IWalnutAdminClientType
      }
    | undefined
  >
}

/**
 * Origin/CSRF 的「原生刷新通道」证明：header/body RT + 合法 x-device-id + RT 行 native clientType，
 * **允许已撤销 RT**（revoked 行的 40102+revokeReason 原因回显依赖 origin 放行；不签发 token，
 * 随后 JwtRefreshGuard 仍按 40102 拒绝）。cookie 通道 / 未知 RT / 非 native / 缺或错设备 → false。
 * 仅 AuthRequestOriginGuard 消费（不改变 CapGuard 的 `verifiedNative` 语义）。
 */
export async function isNativeRefreshChannelRequest(
  request: IWalnutAdminExpressRequest,
  resolver?: INativeRefreshChannelResolver,
): Promise<boolean> {
  if (resolver === undefined) return false

  const jti = getWalnutAdminNativeRefreshTokenJti(request)
  if (jti === undefined) return false

  const deviceId = getWalnutAdminHeaderDeviceId(request)
  if (deviceId === undefined || !isValidDeviceId(deviceId)) return false

  try {
    const owner = await resolver.getRefreshSessionOwnerIncludingRevoked(jti.jti)
    if (owner === undefined) return false
    return owner.deviceId === deviceId && isNativeClientType(owner.clientType)
  } catch {
    return false
  }
}
