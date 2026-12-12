import type { Type } from '@nestjs/common'
import { Injectable, SetMetadata } from '@nestjs/common'

/**
 * OPAQUE 口令登录专用限流的元数据键（**独立于** guards 的 `THROTTLE_SERVICE_KEY`）。
 *
 * 不能复用全局 `WalnutAdminDecoratorThrottle`：全局 `WalnutAdminGuardThrottler` 也读
 * 同一个键，会把登录限流套到 realIp 维度 —— 多账号共用出口 IP（登录矩阵 / NAT）会被
 * 误伤。专用键只由 `AuthOpaqueLoginThrottleGuard` 读取。
 */
export const AUTH_OPAQUE_LOGIN_THROTTLE_SERVICE_KEY = Symbol('AUTH_OPAQUE_LOGIN_THROTTLE_SERVICE')

/** 专用限流装饰器：只写专用元数据，不写全局 guard 读的 `THROTTLE_SERVICE_KEY`。 */
export function AuthOpaqueLoginThrottle(service: Type<IWalnutAdminThrottleConfigProvider>) {
  return SetMetadata(AUTH_OPAQUE_LOGIN_THROTTLE_SERVICE_KEY, service)
}

/**
 * `login/start`：10 次 / 60s。这一步只做 OPAQUE handshake，不做凭据校验（口令错误在
 * finish 才可判定）；放宽到 10 次避免同一目标用户在改密/多设备等场景被自己的 handshake
 * 计数误伤。真正的账号维度失败锁定只在 `login/finish`。
 */
@Injectable()
export class AuthOpaqueLoginStartSettingService implements IWalnutAdminThrottleConfigProvider {
  async getThrottleLimit() {
    return 10
  }

  async getThrottleTtl() {
    return 60
  }
}

/**
 * `login/finish`：4 次 / 60s，与 reauth 同档（签名验算面）。
 * tracker 由 `AuthOpaqueLoginThrottleGuard` 覆写为 `userName + realIp`（换 deviceId
 * 不重置、不把多账号并进同一 IP 桶）；账号维度的失败锁定在 security 的
 * `SecurityRiskFailedLoginService`，本限流只压请求速率。
 */
@Injectable()
export class AuthOpaqueLoginSettingService implements IWalnutAdminThrottleConfigProvider {
  async getThrottleLimit() {
    return 4
  }

  async getThrottleTtl() {
    return 60
  }
}
