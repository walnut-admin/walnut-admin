import type {
  INativeSignKeyIssued,
  INativeSignKeyRecord,
  INativeSignKeyVerifyInput,
} from './native-sign.service'
import { Injectable } from '@nestjs/common'
import { AppTechCacheService } from '@walnut-server/cache'
import { AuthSessionService } from '../session/session.service'
import { NATIVE_SIGN_CHANNEL_MINIAPP, NativeSignService } from './native-sign.service'

/**
 * app realm per-session 签名密钥（D-MP-4 / M1）：miniapp 与 C 端 APP（mobile-app）
 * 共用本服务。K3 起算法与 Redis 记录下沉到 `NativeSignService`（参数化通道），
 * 本类只是 app realm 通道的薄适配 —— 构造签名不变、方法逐一委派、键前缀 / 记录
 * 形状 / 撤销语义与 K2 完全一致。不做 SignFree：app realm 策略 `require_sign=true`
 * 不降级。
 */
@Injectable()
export class MiniAppSignService {
  private readonly native: NativeSignService

  constructor(cacheService: AppTechCacheService, authSessionService: AuthSessionService) {
    this.native = new NativeSignService(
      cacheService,
      authSessionService,
      NATIVE_SIGN_CHANNEL_MINIAPP,
    )
  }

  /** 签发 signKey（key 由会话根密钥的 hash 派生 —— 调用前会话必须已创建） */
  async issue(payload: {
    userId: string
    deviceId: string
    sessionId: string
    ttlSeconds: number
  }): Promise<INativeSignKeyIssued> {
    return this.native.issue(payload)
  }

  /** 校验 `X-Sign`（失败返回 false，由 SignGuard 统一 40112） */
  async verify(input: INativeSignKeyVerifyInput): Promise<boolean> {
    return this.native.verify(input)
  }

  /** 撤销单个 signKey */
  async revoke(signKeyId: string, sessionId?: string): Promise<void> {
    return this.native.revoke(signKeyId, sessionId)
  }

  /** 按会话撤销全部 signKey */
  async revokeForSession(sessionId: string): Promise<number> {
    return this.native.revokeForSession(sessionId)
  }
}

// 兼容既有 import 面（签名类型仍从这里取）
export type { INativeSignKeyIssued, INativeSignKeyRecord, INativeSignKeyVerifyInput }
