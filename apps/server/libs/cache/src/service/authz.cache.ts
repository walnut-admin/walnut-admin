import type { IWalnutAdminAuthzVersionBumpedEvent } from '@walnut-server/const/app/event'
import type { IAuthMetricSource } from '@walnut-server/observability'
import type { RoleModeType } from '@walnut/contract'
import type { IWalnutAdminTokenTtl } from '../token-ttl.port'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { runAfterCommit } from '@walnut-server/db'
import { AuthEventBusService, AuthMetricsService } from '@walnut-server/observability'
import { retryAsync } from '@walnut-server/utils'
import { AppTechCacheService } from '../cache.service'
import { WALNUT_ADMIN_TOKEN_TTL } from '../token-ttl.port'

/**
 * 授权实时快照 —— /。
 * 这是「以实时 membership 为准」的落地形态：登录与刷新时从**数据库实时读出的角色**组装快照（不是 AT 里可能过期的旧角色），JWT strategy 校验版本号后把快照覆盖回 `request.user`，权限/角色/MFA 守卫因此都读同一份 live 数据。
 * 失效链：任何授权输入变化（角色整组替换、角色授权/停用、用户禁用/软删、改密、全端登出、改名）→ `bumpVersion`（INCR；**不** SCAN 删快照）。旧 AT 的 `av` 落后 ⇒ 下一次请求 40120；刷新后新 AT 用实时 DB 重建快照。
 * `app.functional.role` 等**配置**变更走 `invalidateAllAuthzSnapshots`（只清快照、不动版本）：旧 AT 仍有效，下一请求按新 roleMode 重算，不强制重登。
 * Redis 形态：
 * `AUTH:USER:VERSION:<userId>` 纯整数（无 TTL）。**键丢失的真实语义**：读回 0，等价于「该用户从未被 bump 过」—— 携带 `av > 0` 的旧 AT 会全部 40120（fail-closed），携带 `av = 0` / 无 `av` 的 AT（从未 bump 的用户，或滚动发布窗口的旧 AT）仍能通过。这不是「误放」：该路径的可信状态本来就是版本 0，不存在被降级掉的更高版本。注意 Redis **连接错误不会被兜底成 0**（`getNumber` 直接抛出），因此不会把故障静默转成「全员版本 0」。`AUTH:USER:AUTHZ:<userId>:<av>` JSON 快照，TTL = AT 有效期（与 token 同寿命）。
 * 收口：**用户级授权快照只有一个键**（旧的 `AUTH:USER:LIVE:<userId>` 与设计中的 `AUTH:USER:ROLES:<userId>:<av>` 形态合并到本键）。JWT strategy 读角色面，`AuthorizationProvider` 读角色 + 权限面（`permissions` 缺省时由 provider 派生并回写）；
 * 键带 `av`，版本变更后旧键不可达，不需要按用户维护第二份角色快照。
 */
export interface IWalnutAdminAuthzLiveSnapshot {
  /** 快照对应的授权版本号 */
  av: number
  /**
   * 快照写入时的全局授权世代（`AUTH:USER:AUTHZ_GEN`）。
   * 菜单/权限内容变更会 bump 世代 + 全清快照；读写两侧比对世代，堵住
   * 「全清后并发回写旧派生值」的窗口。缺省按 0（滚动发布窗口 / 旧键兼容）。
   */
  generation?: number
  roleIds: string[]
  /**
   * 角色名：`sys_role.role_name` 全局唯一但允许自定义角色
   * —— 内置角色用 `Role` 常量比较，自定义角色是任意 string。
   */
  roleNames: string[]
  /** 用户行 `sys_user.role_mode`（CHECK `ck_user_role_mode` 封闭为两值） */
  roleMode: RoleModeType
  /** `app.functional.role` 解析后的有效 roleMode（provider 派生权限时使用；缺省重算） */
  effectiveRoleMode?: RoleModeType
  currentRole: string | null
  /** 当前角色名（同 `roleNames`：可能是自定义角色名） */
  currentRoleName: string
  mfaSetup: boolean
  /** 有效选择中是否含 super 角色（provider 首次派生后回写；缺省 = 尚未派生） */
  hasSuper?: boolean
  /** 有效选择是否全为只读角色（provider 首次派生后回写；缺省 = 尚未派生） */
  readOnlyOnly?: boolean
  /** 全部启用绑定角色任一 require_mfa（provider 首次派生后回写；缺省 = 尚未派生） */
  requiresMfa?: boolean
  /** 有效选择中的只读角色 id（provider 首次派生后回写；缺省 = 尚未派生） */
  readOnlyRoleIds?: string[]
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
    // 收口：版本 INCR 后通知实时面（socket 层断开该用户已建立连接）。
    // 可选注入：EventEmitterModule 在 api / worker 都由 AppTechCoreModule 带上；
    // 纯单测可只构造前两个参数（不装 emitter 时事件面静默跳过）。
    @Optional() private readonly eventEmitter?: EventEmitter2,
    // R3-B0：版本失配计数（HTTP / WS 同一内核，source 由调用方传）。
    // @Optional：纯单测只构造前两个参数。
    @Optional() private readonly authMetrics?: AuthMetricsService,
    // R3-B1：跨实例事件总线（本地 emit + Redis publish）；未装配时回落 eventEmitter。
    @Optional() private readonly eventBus?: AuthEventBusService,
  ) {}

  private getVersionKey(userId: string) {
    return `${WalnutAdminConstAppCacheKeys.AUTH_USER_VERSION}:${userId}`
  }

  private getLiveSnapshotKey(userId: string, av: number) {
    return `${WalnutAdminConstAppCacheKeys.AUTH_USER_AUTHZ}:${userId}:${av}`
  }

  private getGenerationKey() {
    return WalnutAdminConstAppCacheKeys.AUTH_USER_AUTHZ_GENERATION
  }

  /**
   * @description 读授权快照全局世代。缺失按 0（从未发生过菜单/权限内容变更）；
   * Redis 异常返回 null —— 读路径跳过世代比对（降级为旧行为），写路径不写世代
   * （读侧会按 0 校验，宁可 miss 重算也不把未知世代固化成有效快照）。
   */
  async getGeneration(): Promise<number | null> {
    try {
      return await this.cacheService.getNumber(this.getGenerationKey())
    } catch (error) {
      this.logger.warn('read authz generation failed; generation check skipped', error)
      return null
    }
  }

  /**
   * @description 全局世代 +1（菜单/权限内容变更走此通道）。
   * 失败重试；仍失败则抛出 —— 调用方（after-commit 失效入口）必须记录/降级，
   * 不得静默吞掉。INCR 幂等方向安全：多 bump 只是让旧快照更快不可达。
   */
  async bumpGeneration(): Promise<number> {
    return retryAsync(async () => this.cacheService.incr(this.getGenerationKey()), {
      attempts: 3,
      delayMs: 25,
      onError: (error, attempt) => {
        this.logger.warn(
          `bump authz generation failed (attempt ${attempt})`,
          error instanceof Error ? error.message : error,
        )
      },
    })
  }

  /**
   * @description 当前授权版本（**只看用户维度**）。
   * 键不存在 = 0（从未 bump 过）：这是初值，不是「读失败兜底」—— Redis 连接错误会原样抛出（`getNumber` 不 catch），不会把一次故障伪装成「全员版本 0」。
   * `app.functional.role`（effective roleMode 来源）是**配置收紧/放宽**，不是账号安全事件 —— 它不 INCR 版本、不强制全员重登；写路径改为清掉用户授权快照（`invalidateAllAuthzSnapshots`），下一请求快照 miss 后按新配置重算。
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
  async isVersionCurrent(
    userId: string,
    tokenVersion: number | undefined,
    source: IAuthMetricSource = 'http',
  ): Promise<boolean> {
    const current = await this.getVersion(userId)
    const valid = (tokenVersion ?? 0) === current

    this.metrics.versionChecks += 1
    if (valid) {
      this.metrics.versionCurrent += 1
    } else {
      this.metrics.versionStale += 1
      this.authMetrics?.recordAuthzVersionMismatch({ source })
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
   * （性能/事件复审）：
   * **不再**按用户 `delByPattern(AUTH:USER:AUTHZ:<user>:*)` —— 快照键内嵌 av，版本 INCR 后旧键不可达，TTL（= AT 有效期）自然回收；大角色批量 bump 时每次 SCAN 会把 Redis 打满。正确性由「键含 av」保证，不依赖删除。
   * socket 踢人事件走 `runAfterCommit`：事务内 bump（角色/改密/登出路径）必须等 DB 提交后再断开实时连接，避免回滚后误踢；无事务上下文时 runAfterCommit 立即执行（纯单测 / cron 行为不变）。
   */
  async bumpVersion(userId: string): Promise<number> {
    const version = await this.cacheService.incr(this.getVersionKey(userId))
    this.logger.log(`Authz version bumped: userId=${userId}, version=${version}`)

    // 收口：旧 AT 在 HTTP 面已 40120，但已建立的 socket 连接不会再发 HTTP 请求 ——
    // 通知实时面按 userId 主动断开，避免「权限已收、实时事件照收」。
    // best-effort：监听器异常由 event-emitter 隔离，不影响版本失效本身。
    await runAfterCommit(async () => {
      const payload = { userId, version } satisfies IWalnutAdminAuthzVersionBumpedEvent

      if (this.eventBus !== undefined) {
        this.eventBus.emit('auth.authz.version.bumped', payload)
        return
      }

      this.eventEmitter?.emit(WalnutAdminConstAppEvent.AUTH_AUTHZ_VERSION_BUMPED, payload)
    })

    return version
  }

  /**
   * **DB 提交后**再 INCR 版本：事务内 bump 会出现「新 av + 未提交旧数据」窗口，并发请求
   * 用旧 membership 计算却写到新 av 键上。失败重试 3 次并记录 error（不静默吞掉）；
   * 仍失败时旧 AT 可能继续有效，但不把已提交的写请求变成 500。
   */
  async bumpVersionAfterCommit(userId: string): Promise<void> {
    await runAfterCommit(async () => {
      try {
        await retryAsync(async () => this.bumpVersion(userId), {
          attempts: 3,
          delayMs: 25,
          onError: (error, attempt) => {
            this.logger.warn(
              `Authz version bump failed after commit: userId=${userId}, attempt=${attempt}`,
              error instanceof Error ? error.message : error,
            )
          },
        })
      } catch (error) {
        this.logger.error(
          `Authz version bump FAILED after retries: userId=${userId}; stale AT may remain valid until the next authorization change`,
          error instanceof Error ? error.message : error,
        )
      }
    })
  }

  /**
   * 先 bump 全局世代再全清用户快照：并发计算在清理前读到旧世代，回写快照带旧世代，
   * 读侧比对后一律 miss。bump 失败重试并记录 error，但不阻断全清。
   * 配置/菜单内容变更低频，一次 SCAN 可接受；不要接到每次角色变更上。
   */
  async invalidateAllAuthzSnapshots(): Promise<number> {
    try {
      await this.bumpGeneration()
    } catch (error) {
      this.logger.error(
        'Authz generation bump failed; concurrent snapshot write-back may survive one clear',
        error instanceof Error ? error.message : error,
      )
    }

    const deleted = await this.cacheService.delByPattern(
      `${WalnutAdminConstAppCacheKeys.AUTH_USER_AUTHZ}:*`,
    )
    this.logger.log(
      `Authz snapshots invalidated (functional role setting changed): ${deleted.length} keys`,
    )
    return deleted.length
  }

  /**
   * 调用方未显式携带 `generation` 时补读当前世代；Provider 在 DB 计算前捕获的世代
   * 用来挡住「计算期间菜单/权限内容变更」的并发回写。世代不可读时不写字段。
   */
  async setLiveSnapshot(userId: string, snapshot: IWalnutAdminAuthzLiveSnapshot): Promise<void> {
    let toWrite = snapshot

    if (snapshot.generation === undefined) {
      const generation = await this.getGeneration()
      if (generation !== null) {
        toWrite = { ...snapshot, generation }
      }
    }

    await this.cacheService.set(this.getLiveSnapshotKey(userId, snapshot.av), toWrite, {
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

    // 全局世代比对：菜单/权限内容变更后，清理前并发写回的旧派生快照不得再被读。
    // 世代不可读（Redis 抖动）时降级为旧行为：版本 + key 内嵌 av 仍保证撤销语义。
    const generation = await this.getGeneration()
    if (generation !== null && (snapshot.generation ?? 0) !== generation) {
      this.logger.warn(
        `Ignore stale authz snapshot: userId=${userId}, av=${av}, snapshotGeneration=${snapshot.generation ?? 0}, currentGeneration=${generation}`,
      )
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
