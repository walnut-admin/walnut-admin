import { Injectable } from '@nestjs/common'

/**
 * `POST /security/sign/challenge`（R2 PoP 第一步）的前置限流配置（SEC-5）。
 * 限流值：**20 次 / 60s / IP**（`tracker = req.realIp`，共享 Redis throttle 桶；键含 handler，
 * 独立于 device 4/60s、cap 4/60s）。超限统一 42900 + Retry-After（动态 ttl 同步 blockDuration）。
 * `/security/sign/*` 类级 SignFree：SignGuard 直接放行，Throttler 仍在控制器（RSA-OAEP + Redis
 * 写 challenge）之前生效；仅 challenge 挂桶（initial 有设备锁 + 一次性 challenge + PoP，
 * aes-key 依赖已登记公钥），避免正常握手重试被误伤。取 20 而非 4：一次握手只需 1 次 challenge，
 * 但需容忍重试 / 共享出口 IP；仍把匿名放大面限在 20 次/分钟/IP。
 * 详细依据见 Round8 SEC-5（docs request-security / 本任务报告）。
 */
@Injectable()
export class SecuritySignSettingService implements IWalnutAdminThrottleConfigProvider {
  /** 每 IP 60s 内允许的 sign/challenge 次数（含失败请求 —— Throttler 在 handler 之前计数） */
  static readonly CHALLENGE_THROTTLE_LIMIT = 20

  /** 限流窗口 / 封禁窗口（秒）：60s，与 blockDuration 同步（见 throttler.guard.ts） */
  static readonly CHALLENGE_THROTTLE_TTL_SECONDS = 60

  async getThrottleLimit() {
    return SecuritySignSettingService.CHALLENGE_THROTTLE_LIMIT
  }

  async getThrottleTtl() {
    return SecuritySignSettingService.CHALLENGE_THROTTLE_TTL_SECONDS
  }
}
