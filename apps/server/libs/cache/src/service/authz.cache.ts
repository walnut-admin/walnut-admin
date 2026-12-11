import type { IWalnutAdminAuthzVersionBumpedEvent } from '@walnut-server/const/app/event'
import type { IWalnutAdminTokenTtl } from '../token-ttl.port'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { runAfterCommit } from '@walnut-server/db'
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
 * 全端登出、改名）→ `bumpVersion`（INCR；**不** SCAN 删快照）。旧 AT 的 `av` 落后 ⇒
 * 下一次请求 40120；刷新后新 AT 用实时 DB 重建快照。
 *
 * Redis 形态：
 * - `AUTH:USER:VERSION:<userId>` 纯整数（无 TTL）。**键丢失的真实语义**：读回 0，等价于
 *   「该用户从未被 bump 过」—— 携带 `av > 0` 的旧 AT 会全部 40120（fail-closed），
 *   携带 `av = 0` / 无 `av` 的 AT（从未 bump 的用户，或滚动发布窗口的旧 AT）仍能通过。
 *   这不是「误放」：该路径的可信状态本来就是版本 0，不存在被降级掉的更高版本。
 *   注意 Redis **连接错误不会被兜底成 0**（`getNumber` 直接抛出），因此不会把故障
 *   静默转成「全员版本 0」。
 * - `AUTH:USER:VERSION:GLOBAL` 全局授权世代（AUTHZ-02）：`app.functional.role` 设置
 *   变更时 INCR；`getVersion` = user + global，全员旧 AT 立即失效。
 * - `AUTH:USER:AUTHZ:<userId>:<av>` JSON 快照，TTL = AT 有效期（与 token 同寿命）。
 *
 * P2 收口（2026-12-11）：**用户级授权快照只有一个键**（旧的 `AUTH:USER:LIVE:<userId>`
 * 与设计中的 `AUTH:USER:ROLES:<userId>:<av>` 形态合并到本键）。JWT strategy 读角色面，
 * `AuthorizationProvider` 读角色 + 权限面（`permissions` 缺省时由 provider 派生并回写）；
 * 键带 `av`，版本变更后旧键不可达，不需要按用户维护第二份角色快照。
 */
export interface IWalnutAdminAuthzLiveSnapshot {
  /** 快照对应的授权版本号 */
  av: number
  roleIds: string[]
  roleNames: string[]
  roleMode: string
  /** `app.functional.role` 解析后的有效 roleMode（provider 派生权限时使用；缺省重算） */
  effectiveRoleMode?: string
  currentRole: string | null
  currentRoleName: string
  mfaSetup: boolean
  /** 账号域（权限域隔离；缺省按 admin） */
  realm?: string
  /**
   * 权限串（provider 派生后回写）。**缺省 = 尚未派生**（登录/刷新只写角色面）；
   * `[]` 是有效值（无权限），不能与缺省混同。
   */
  permissions?: string[]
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
    // P2 收口（2026-12-11）：版本 INCR 后通知实时面（socket 层断开该用户已建立连接）。
    // 可选注入：EventEmitterModule 在 api / worker 都由 AppTechCoreModule 带上；
    // 纯单测可只构造前两个参数（不装 emitter 时事件面静默跳过）。
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  private getVersionKey(userId: string) {
    return `${WalnutAdminConstAppCacheKeys.AUTH_USER_VERSION}:${userId}`
  }

  private getLiveSnapshotKey(userId: string, av: number) {
    return `${WalnutAdminConstAppCacheKeys.AUTH_USER_AUTHZ}:${userId}:${av}`
  }

  /**
   * 全局授权世代键（AUTHZ-02）：`app.functional.role` 等「影响所有用户 effective
   * 语义」的设置变更只 INCR 这一把键，`getVersion` 返回 user + global 之和 ——
   * 全部旧 AT 下一次请求即 40120，不需要 SCAN 清逐个用户的快照。
   */
  private getGlobalVersionKey() {
    return `${WalnutAdminConstAppCacheKeys.AUTH_USER_VERSION}:GLOBAL`
  }

  /**
   * @description 当前授权版本（用户维度 + 全局世代）。
   *
   * 键不存在 = 0（从未 bump 过）：这是初值，不是「读失败兜底」—— Redis 连接
   * 错误会原样抛出（`getNumber` 不 catch），不会把一次故障伪装成「全员版本 0」。
   *
   * 加法是单调的：任一维度 INCR 都会让旧 AT 的 `av` 落后。用户维度变更只影响本人；
   * 全局维度变更（AUTHZ-02 的 effective role 设置）让全员旧 AT 失效。
   */
  async getVersion(userId: string): Promise<number> {
    const [userVersion, globalVersion] = await Promise.all([
      this.cacheService.getNumber(this.getVersionKey(userId)),
      this.cacheService.getNumber(this.getGlobalVersionKey()),
    ])

    return userVersion + globalVersion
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
   * @description 授权输入已变更：版本 +1（快照键带 av，旧键 TTL 自然回收）
   *
   * P1（性能/事件复审）：
   * - **不再**按用户 `delByPattern(AUTH:USER:AUTHZ:<user>:*)` —— 快照键内嵌 av，版本
   *   INCR 后旧键不可达，TTL（= AT 有效期）自然回收；大角色批量 bump 时每次 SCAN
   *   会把 Redis 打满。正确性由「键含 av」保证，不依赖删除。
   * - socket 踢人事件走 `runAfterCommit`：事务内 bump（角色/改密/登出路径）必须等
   *   DB 提交后再断开实时连接，避免回滚后误踢；无事务上下文时 runAfterCommit
   *   立即执行（纯单测 / cron 行为不变）。
   */
  async bumpVersion(userId: string): Promise<number> {
    const version = await this.cacheService.incr(this.getVersionKey(userId))
    this.logger.log(`Authz version bumped: userId=${userId}, version=${version}`)

    // P2 收口：旧 AT 在 HTTP 面已 40120，但已建立的 socket 连接不会再发 HTTP 请求 ——
    // 通知实时面按 userId 主动断开，避免「权限已收、实时事件照收」。
    // best-effort：监听器异常由 event-emitter 隔离，不影响版本失效本身。
    await runAfterCommit(async () => {
      this.eventEmitter?.emit(WalnutAdminConstAppEvent.AUTH_AUTHZ_VERSION_BUMPED, {
        userId,
        version,
      } satisfies IWalnutAdminAuthzVersionBumpedEvent)
    })

    return version
  }

  /**
   * @description 全局授权世代 +1（AUTHZ-02）
   *
   * 用于 `app.functional.role` 这类「不改任何一行的 membership、但改变所有用户
   * effective roleMode」的设置：INCR 全局键后 `getVersion`（user + global）对全员
   * 变化，旧 AT 下一次请求即 40120，旧快照键带旧 av 不可达。无 SCAN、无 N 次写。
   *
   * `version` 返回全局维度的新值（调用方一般不看；事件面按 userId 踢人不适用全局）。
   */
  async bumpGlobalVersion(): Promise<number> {
    const version = await this.cacheService.incr(this.getGlobalVersionKey())
    this.logger.log(`Authz global version bumped: version=${version}`)
    return version
  }

  /**
   * @description 写入实时快照（登录/刷新签发 AT 时调用；TTL 与 AT 同寿命）
   */
  async setLiveSnapshot(userId: string, snapshot: IWalnutAdminAuthzLiveSnapshot): Promise<void> {
    await this.cacheService.set(this.getLiveSnapshotKey(userId, snapshot.av), snapshot, {
      t: WalnutAdminConstAppCacheType.AUTH,
      ttl: this.tokenService.getAccessTokenExpireSeconds(),
    })
  }

  /**
   * @description 读实时快照；缺失返回 null（由调用方回退 AT payload：滚动发布窗口
   * 里的旧 AT 还没有快照，但版本校验仍然生效）。
   *
   * `av` 缺省按 0（旧调用方 / 从未 bump 的用户）：键内嵌版本，读不到新版本的旧键。
   */
  async getLiveSnapshot(
    userId: string,
    av: number = 0,
  ): Promise<IWalnutAdminAuthzLiveSnapshot | null> {
    const snapshot = await this.cacheService.get<IWalnutAdminAuthzLiveSnapshot>(
      this.getLiveSnapshotKey(userId, av),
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
