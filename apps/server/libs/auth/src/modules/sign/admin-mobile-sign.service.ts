import type {
  INativeSignKeyIssued,
  INativeSignKeyRecord,
  INativeSignKeyVerifyInput,
} from './native-sign.service'
import { Injectable } from '@nestjs/common'
import { AppTechCacheService } from '@walnut-server/cache'
import { AuthSessionService } from '../session/session.service'
import { NATIVE_SIGN_CHANNEL_ADMIN_MOBILE, NativeSignService } from './native-sign.service'

/**
 * admin-mobile per-session 签名密钥（M0b）。
 *
 * 与 `MiniAppSignService` 同构：算法 / Redis 记录形状 / 撤销语义全部复用
 * `NativeSignService`，本类只绑定 admin-mobile 通道前缀。签名原文的 UA 段由
 * SignGuard 按 AT `ct` 选择 `ADMIN_MOBILE_SIGN_UA`，与本通道一一对应。
 *
 * 不做 SignFree：admin-mobile 策略 `require_sign=true` 不降级。
 */
@Injectable()
export class AdminMobileSignService {
  private readonly native: NativeSignService

  constructor(cacheService: AppTechCacheService, authSessionService: AuthSessionService) {
    this.native = new NativeSignService(
      cacheService,
      authSessionService,
      NATIVE_SIGN_CHANNEL_ADMIN_MOBILE,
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

export type { INativeSignKeyIssued, INativeSignKeyRecord, INativeSignKeyVerifyInput }
