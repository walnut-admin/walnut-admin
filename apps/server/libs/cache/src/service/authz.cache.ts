import type { IWalnutAdminTokenTtl } from '../token-ttl.port'
import { Inject, Injectable, Logger } from '@nestjs/common'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { AppTechCacheService } from '../cache.service'
import { WALNUT_ADMIN_TOKEN_TTL } from '../token-ttl.port'

/**
 * 授权实时快照 —— P0-2 / P0-5。
 *
 * 这是「以实时 membership 为准」的落地形态：登录与刷新时从**数据库实时读出的角色**
 * 组装快照（不是 AT 里可能过期的旧角色），JWT strategy 校验版本号后把快照覆盖回
 * `request.user`，权限/角色/MFA 守卫因此都读同一份 live 数据。
 *
 * 失效链：任何授权输入变化（角色整组替换、角色授权/停用、用户禁用/软删、改密、
 * 全端登出）→ `bumpVersion`（INCR + 删快照）。旧 AT 的 `av` 落后 ⇒ 下一次请求 40120；
 * 刷新后新 AT 用实时 DB 重建快照。
 *
 * Redis 形态：
 * - `AUTH:USER:VERSION:<userId>` 纯整数（无 TTL；键丢失时按 0 处理，旧 AT 只会被更严格
 *   地拒绝，不会误放行）；
 * - `AUTH:USER:LIVE:<userId>` JSON 快照，TTL = AT 有效期（与 token 同寿命）。
 */
export interface IWalnutAdminAuthzLiveSnapshot {
  /** 快照对应的授权版本号 */
  av: number
  roleIds: string[]
  roleNames: string[]
  roleMode: string
  currentRole: string | null
  currentRoleName: string
  mfaSetup: boolean
}

export interface IWalnutAdminAuthzMetricsSnapshot {
  versionChecks: number
  versionCurrent: number
  versionStale: number
  liveSnapshotHits: number
  liveSnapshotMisses: number
}

@Injectable()
export class AppTechCacheAuthzService {
  private readonly logger = new Logger(AppTechCacheAuthzService.name)

  private readonly metrics: IWalnutAdminAuthzMetricsSnapshot = {
    versionChecks: 0,
    versionCurrent: 0,
    versionStale: 0,
    liveSnapshotHits: 0,
    liveSnapshotMisses: 0,
  }

  /** 每 N 次版本检查打一行汇总（日志型指标；无指标后端时的最小可观测实现） */
  private readonly metricsLogEvery = 500

  constructor(
    private readonly cacheService: AppTechCacheService,
    @Inject(WALNUT_ADMIN_TOKEN_TTL) private readonly tokenService: IWalnutAdminTokenTtl,
  ) {}

  private getVersionKey(userId: string) {
    return `${WalnutAdminConstAppCacheKeys.AUTH_USER_VERSION}:${userId}`
  }

  private getLiveSnapshotKey(userId: string) {
    return `${WalnutAdminConstAppCacheKeys.AUTH_USER_LIVE}:${userId}`
  }

  /**
   * @description 当前授权版本（未写过 = 0；Redis 抖动时同样按 0，只会误拒不会误放）
   */
  async getVersion(userId: string): Promise<number> {
    return this.cacheService.getNumber(this.getVersionKey(userId))
  }

  /**
   * @description 比对 AT 里的 `av` 与实时版本 —— 不等即视为 token 失效
   *
   * 旧 AT 没有 `av`（滚动发布窗口）按 0 处理：只要该用户从未被 bump 过就继续有效，
   * 一旦发生过任何授权变更，旧 AT 立即被拒。
   */
  async isVersionCurrent(userId: string, tokenVersion: number | undefined): Promise<boolean> {
    const current = await this.getVersion(userId)
    const valid = (tokenVersion ?? 0) === current

    this.metrics.versionChecks += 1
    if (valid) {
      this.metrics.versionCurrent += 1
    } else {
      this.metrics.versionStale += 1
      this.logger.warn(
        `Authz version stale: userId=${userId}, tokenVersion=${tokenVersion ?? 0}, currentVersion=${current}`,
      )
    }

    if (this.metrics.versionChecks % this.metricsLogEvery === 0) {
      this.logger.log(
        `[AuthzMetrics] ${JSON.stringify({
          ...this.metrics,
          staleRate:
            this.metrics.versionChecks === 0
              ? 0
              : Number((this.metrics.versionStale / this.metrics.versionChecks).toFixed(4)),
        })}`,
      )
    }

    return valid
  }

  /**
   * @description 授权输入已变更：版本 +1 并删掉实时快照（在事务提交后调用）
   */
  async bumpVersion(userId: string): Promise<number> {
    const version = await this.cacheService.incr(this.getVersionKey(userId))
    await this.cacheService.del(this.getLiveSnapshotKey(userId))
    this.logger.log(`Authz version bumped: userId=${userId}, version=${version}`)
    return version
  }

  /**
   * @description 写入实时快照（登录/刷新签发 AT 时调用；TTL 与 AT 同寿命）
   */
  async setLiveSnapshot(userId: string, snapshot: IWalnutAdminAuthzLiveSnapshot): Promise<void> {
    await this.cacheService.set(this.getLiveSnapshotKey(userId), snapshot, {
      t: WalnutAdminConstAppCacheType.AUTH,
      ttl: this.tokenService.getAccessTokenExpireSeconds(),
    })
  }

  /**
   * @description 读实时快照；缺失返回 null（由调用方回退 AT payload：滚动发布窗口
   * 里的旧 AT 还没有快照，但版本校验仍然生效）
   */
  async getLiveSnapshot(userId: string): Promise<IWalnutAdminAuthzLiveSnapshot | null> {
    const snapshot = await this.cacheService.get<IWalnutAdminAuthzLiveSnapshot>(
      this.getLiveSnapshotKey(userId),
    )

    if (snapshot === null) {
      this.metrics.liveSnapshotMisses += 1
      return null
    }

    this.metrics.liveSnapshotHits += 1
    return snapshot
  }

  /**
   * @description 指标快照（单测 / 诊断用；生产可观测面是上面周期性打印的
   * `[AuthzMetrics]` 结构化日志 —— 本仓尚无 Prometheus 端点，先以日志型指标落地）
   */
  getMetricsSnapshot(): IWalnutAdminAuthzMetricsSnapshot {
    return { ...this.metrics }
  }
}
