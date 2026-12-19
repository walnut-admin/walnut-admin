import type { IWalnutAdminAuthClientPolicyChangedEvent } from '@walnut-server/const/app/event'
import type {
  IWalnutAdminClientPolicy,
  IWalnutAdminClientPolicyFieldSources,
  IWalnutAdminClientPolicyOnNewLogin,
  IWalnutAdminClientPolicyReplaceScope,
  IWalnutAdminClientPolicySource,
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
  IWalnutAdminRealm,
} from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { OnEvent } from '@nestjs/event-emitter'
import { AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT } from '@walnut-server/const/app/auth'
import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { AuthEventBusService, AuthMetricsService } from '@walnut-server/observability'
import {
  CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_MAX_SESSIONS_MAX,
  CLIENT_POLICY_MAX_SESSIONS_MIN,
  CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS,
  ClientPolicyOnNewLogin,
  ClientPolicyReplaceScope,
  ClientPolicySource,
  ClientTypeList,
  createDefaultClientPolicy,
  DefaultAbsoluteTtlSeconds,
  getRealmByClientType,
  isBrowserClientType,
  isValidAllowedLoginChannels,
  isWalnutAdminClientType,
  isWalnutAdminRealm,
  REALM_POLICY,
  RealmList,
  resolveAllowedLoginChannelsForClient,
} from '@walnut/contract'
import { formatClientPolicyDiagnostics } from './client-policy.diagnostics'
import { AuthClientPolicyEntity } from './entity/client-policy.entity'
import { AuthClientPolicyRepositoryService } from './repo/client-policy.repo.service'

/** 进程内缓存时长：策略改一行最多 60s 生效（登录/刷新各一次索引查询，缓存避免放大） */
const POLICY_CACHE_TTL_MS = 60_000

/** 单字段解析结果：生效值 + 来源 */
interface IClientPolicyFieldResolution<T> {
  value: T
  source: IWalnutAdminClientPolicySource
}

/**
 * 策略读取元数据（K3）：与生效策略同一次读取返回，**只给决策层消费**。
 * `readFailed` 表示行读取失败（已回落内置默认）；`source` 是整条策略的来源；
 * `version` 是行版本（无行为 0）。
 */
export interface IWalnutAdminClientPolicyMeta {
  policy: IWalnutAdminClientPolicy
  readFailed: boolean
  source: IWalnutAdminClientPolicySource
  version: number
}

interface IClientPolicyCacheEntry {
  meta: IWalnutAdminClientPolicyMeta
  expiresAt: number
}

/** 同 realm 地板的累加器（显式类型避免 reduce 把 onNewLogin 窄成 'allow'） */
interface IClientPolicyRealmFloor {
  allowConcurrent: boolean
  maxSessions: number
  onNewLogin: IWalnutAdminClientPolicyOnNewLogin
  absoluteTtlSeconds: number
  allowedLoginChannels: readonly IWalnutAdminLoginChannel[] | null
  requireDevice: boolean
  requireSign: boolean
  requireCap: boolean
  requireMfa: boolean
  requireMfaSetup: boolean
}

/**
 * 端级策略读取：逐字段优先级 行值 > 内置默认（NULL = 继承），来源记入 sources。
 * `AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*` 的 env 兜底层已移除；
 * 默认值由 `@walnut/contract` 的静态策略声明 / Policy Center 提供。
 * 进程内缓存 60s → 行 → 内置默认；表/查询失败回落默认并记 error，不阻断登录。
 * K7b 起策略键是 `(realm, clientType)`：realm 是账号域，由调用方显式传入；
 * `resolveByClientType` 只保留给诊断 / 管理兼容。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-r2-policy-management-plan.md
 */
@Injectable()
export class AuthClientPolicyService
  implements OnApplicationBootstrap, OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(AuthClientPolicyService.name)
  private readonly cache = new Map<string, IClientPolicyCacheEntry>()
  /** 同一 (clientType, 字段, 来源) 的非法值只记一次，避免每请求刷日志 */
  private readonly loggedInvalid = new Set<string>()
  private unregisterReconnect: (() => void) | null = null

  constructor(
    private readonly configService: ConfigService,
    private readonly repo: AuthClientPolicyRepositoryService,
    // R3-B0：policy 缓存命中 / 未命中 / 读失败（表缺失等）计数。
    // @Optional：纯单测只构造前两个参数，不装观测模块时静默跳过。
    @Optional() private readonly authMetrics?: AuthMetricsService,
    // R3-B1：跨实例失效（after-commit 写路径 emit；订阅端清本进程 Map）。
    @Optional() private readonly eventBus?: AuthEventBusService,
  ) {}

  onModuleInit(): void {
    // 总线重连后可能漏过失效事件：清空全部 60s 缓存，下一次 resolve 回源 DB
    this.unregisterReconnect =
      this.eventBus?.registerReconnectHandler(() => {
        this.invalidate()
      }) ?? null
  }

  onModuleDestroy(): void {
    this.unregisterReconnect?.()
    this.unregisterReconnect = null
  }

  /** 启动时打印每端生效值 + 来源（表/查询失败不阻断启动） */
  async onApplicationBootstrap(): Promise<void> {
    try {
      const entries = await this.listEffectivePolicies()
      this.logger.log(
        `[AuthClientPolicy] ${formatClientPolicyDiagnostics(
          entries.map((entry) =>
            Object.assign({}, entry, {
              effectiveAbsoluteTtlSeconds: this.resolveEffectiveAbsoluteTtl(entry.policy),
            }),
          ),
        )}`,
      )
    } catch (error) {
      this.logger.error(
        `Failed to print auth_client_policy diagnostics at bootstrap: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  /**
   * 旧 jti 重放的宽限期（秒）：窗口内按并发竞争处理（40102），窗口外才判 reuse。
   * 该同步方法保留代码默认 / 配置兜底；运行期 Policy Center auth.session.runtime 的
   * 消费接缝在 AuthRefreshSharedService.resolveReuseGraceSeconds（observe 不生效）。
   */
  getReuseGraceSeconds(): number {
    const value = this.configService.get<number>('auth.client.reuseGraceSeconds')
    return typeof value === 'number' && value >= 0 ? value : AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT
  }

  /** 按 `(realm, clientType)` 读策略（K7b；缓存命中不查库，key 含 realm） */
  async resolve(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
  ): Promise<IWalnutAdminClientPolicy> {
    return (await this.resolveWithMetaInternal(realm, clientType)).policy
  }

  /**
   * 仅诊断 / 管理面使用的历史兼容读腿：realm 由 clientType 的 legacy 映射给出。
   * **决策链不得调用**（登录 / 守卫 / 义务必须显式传账号 realm）。
   */
  async resolveByClientType(clientType: IWalnutAdminClientType) {
    return this.resolve(getRealmByClientType(clientType), clientType)
  }

  /**
   * 带读取元数据的策略解析（K3）：`readFailed` / `source` / `version` 与生效策略
   * **同一次读取**返回，供 `AuthPolicyService` 判定「策略读取成功」这一条件。
   * 缓存命中同样返回元数据（不额外查库）；读表失败与 `resolve` 共用同一套兜底
   * （回落内置默认），但调用方必须看 `readFailed` 决定是否信任策略开关。
   */
  async resolveWithMeta(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
  ): Promise<IWalnutAdminClientPolicyMeta> {
    return this.resolveWithMetaInternal(realm, clientType)
  }

  private async resolveWithMetaInternal(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
  ): Promise<IWalnutAdminClientPolicyMeta> {
    const key = `${realm}:${clientType}`
    const now = Date.now()
    const cached = this.cache.get(key)

    if (cached && cached.expiresAt > now) {
      this.authMetrics?.recordPolicyCache('hit')
      return cached.meta
    }

    const { resolved, readFailed } = await this.resolveWithSourcesInternal(realm, clientType)
    // 一次 lookup 只产生一条样本：读表异常已在 loadRows 记过 error，不能再叠一个 miss。
    if (!readFailed) {
      this.authMetrics?.recordPolicyCache('miss')
    }

    const meta: IWalnutAdminClientPolicyMeta = {
      policy: resolved.policy,
      readFailed,
      source: resolved.raw === null ? ClientPolicySource.DEFAULT : ClientPolicySource.ROW,
      version: resolved.version,
    }

    // BE-15：读表失败的结果（readFailed=true）不写入 60s 缓存 —— 否则一次瞬时 DB
    // 抖动会把 fail-closed 决策钉住整个 TTL；失败时同时清掉旧条目，下一次请求立即回源。
    // 恢复后首个成功读取重新进入缓存。
    if (readFailed) {
      this.cache.delete(key)
    } else {
      this.cache.set(key, {
        meta,
        expiresAt: now + POLICY_CACHE_TTL_MS,
      })
    }

    return meta
  }

  /**
   * 管理面 / 诊断读腿：不查进程内缓存（需要最新 version / updatedAt / sources），
   * 但返回的 policy 与 `resolve` 同一套解析逻辑。
   */
  async resolveWithSources(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
    em?: EntityManager,
  ): Promise<IWalnutAdminClientPolicyResolved> {
    return (await this.resolveWithSourcesInternal(realm, clientType, em)).resolved
  }

  /**
   * 管理面 / 诊断 / simulate 的控制面读腿：返回生效视图的同时带上读取元数据。
   * 决策执行面仍用 `resolveWithMeta`；这里避免 DB 读失败被吞成「默认策略」后
   * 被 Policy Center 当成 `readFailed:false` 的真实配置展示 / 模拟。
   */
  async resolveWithSourcesMeta(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
    em?: EntityManager,
  ): Promise<{ resolved: IWalnutAdminClientPolicyResolved; readFailed: boolean }> {
    return this.resolveWithSourcesInternal(realm, clientType, em)
  }

  /**
   * 解析主逻辑 + `readFailed` 内部信号：`resolve` 用它避免「读表异常」再叠一条
   * `policy_cache{result="miss"}`（一次 lookup 恰好一条样本）；公开读腿不外露该信号。
   */
  private async resolveWithSourcesInternal(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
    em?: EntityManager,
  ): Promise<{ resolved: IWalnutAdminClientPolicyResolved; readFailed: boolean }> {
    const { row, realmRows, readFailed } = await this.loadRows(realm, clientType, em)
    const base = this.resolveFromRow(row, realm, clientType)

    let policy = base.policy
    let sources = base.sources

    // clientType 是客户端自报的 —— 声明一个**没有配置行**的端会落到内置默认（可能更宽松）。
    // 地板只作用于这种未配置端：已配置端必须保留自己的档位（含 NULL → 默认继承）。
    if (row === null) {
      const floored = this.applyRealmFloor(base.policy, base.sources, realmRows)
      policy = floored.policy
      sources = floored.sources
    }

    // realm 安全下限是最后一道：admin 原生端的 MFA / device / sign 不允许被
    // 行值降档（floor 只能收紧，不能放宽）。
    const secured = this.applySecurityFloor(policy, sources)
    policy = secured.policy
    sources = secured.sources

    return {
      resolved: {
        policy,
        sources,
        raw: row,
        version: row?.version ?? 0,
        updatedAt: row?.updatedAt ?? null,
      },
      readFailed,
    }
  }

  /**
   * 不带 DB 行的「继承视图」：用于 PATCH `null` 时把字段解析成默认的生效值
   * （跨字段校验必须看到真实值，而不是把 NULL 当 false / 0）。
   */
  resolveInheritedPolicy(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
  ): IWalnutAdminClientPolicy {
    const inherited = this.resolveFromRow(null, realm, clientType)
    return this.applySecurityFloor(inherited.policy, inherited.sources).policy
  }

  /**
   * 按 `(realm, clientType)` 矩阵返回全部生效视图（管理列表 / 启动诊断）：
   * 同一 clientType 在 admin / app 两个域下分别可见（K7b 的 realm 维度）。
   */
  async listEffectivePolicies(): Promise<IWalnutAdminClientPolicyResolved[]> {
    const result: IWalnutAdminClientPolicyResolved[] = []

    for (const realm of RealmList) {
      // 顺序真源是 contract 的 ClientTypeList（与矩阵 / seed / DTO 同序），
      // 不用 Object.values(ClientType) 以免常量定义形态变化时漂移。
      for (const clientType of ClientTypeList) {
        result.push(await this.resolveWithSources(realm, clientType))
      }
    }

    return result
  }

  /** 同 `listEffectivePolicies`，但每个 scope 保留 `readFailed`，供控制面判断是否可信。 */
  async listEffectivePoliciesMeta(): Promise<
    Array<{ resolved: IWalnutAdminClientPolicyResolved; readFailed: boolean }>
  > {
    const result: Array<{ resolved: IWalnutAdminClientPolicyResolved; readFailed: boolean }> = []

    for (const realm of RealmList) {
      for (const clientType of ClientTypeList) {
        result.push(await this.resolveWithSourcesMeta(realm, clientType))
      }
    }

    return result
  }

  /**
   * 该端策略是否允许 token 跨端共享（`share_token=true` 且策略启用；默认 false，
   * 只放宽同 realm 的 ct 不一致）。F-04：读失败（`readFailed=true`）不能当允许共享
   * —— fail-closed 返回 false；调用方已更早用 `resolveWithMeta` 把读失败收敛为 40122。
   */
  async isShareTokenAllowed(realm: IWalnutAdminRealm, clientType: IWalnutAdminClientType) {
    const meta = await this.resolveWithMeta(realm, clientType)
    if (meta.readFailed) {
      return false
    }
    return meta.policy.status && meta.policy.shareToken
  }

  /**
   * 绝对上限（秒）：行内显式值优先，否则按 realm 契约默认（`REALM_POLICY`）。
   * 同步版本供管理视图 / 地板计算复用；异步版本保留既有调用面。
   */
  resolveEffectiveAbsoluteTtl(policy: IWalnutAdminClientPolicy): number {
    if (
      typeof policy.absoluteTtlSeconds === 'number' &&
      Number.isInteger(policy.absoluteTtlSeconds) &&
      policy.absoluteTtlSeconds > 0
    ) {
      return policy.absoluteTtlSeconds
    }

    return DefaultAbsoluteTtlSeconds[policy.realm]
  }

  async resolveAbsoluteTtlSeconds(policy: IWalnutAdminClientPolicy): Promise<number> {
    return this.resolveEffectiveAbsoluteTtl(policy)
  }

  /**
   * 登录入口的 clientType 允许集由端点 metadata + `RealmGuard` 判定；本服务只负责
   * DB 策略解析。
   */

  /** 清缓存（配置写入 after-commit / 测试；key = `realm:clientType`，与 resolve 同源） */
  invalidate(realm?: IWalnutAdminRealm, clientType?: IWalnutAdminClientType) {
    if (
      realm !== undefined &&
      isWalnutAdminRealm(realm) &&
      clientType !== undefined &&
      isWalnutAdminClientType(clientType)
    ) {
      this.cache.delete(`${realm}:${clientType}`)
      return
    }

    if (realm !== undefined && isWalnutAdminRealm(realm)) {
      const prefix = `${realm}:`
      for (const key of this.cache.keys()) {
        if (key.startsWith(prefix)) {
          this.cache.delete(key)
        }
      }
      return
    }

    this.cache.clear()
  }

  /**
   * 清本进程缓存并广播到其他实例（R2 写路径 after-commit 的唯一出口）。
   * 本进程立即生效；远端订阅 `event.auth.client_policy.changed` 后同样清 Map，
   * 下一次 resolve 回源 DB —— 没有总线时远端最多等 60s TTL。
   */
  invalidateAndPublish(realm?: IWalnutAdminRealm, clientType?: IWalnutAdminClientType): void {
    this.invalidate(realm, clientType)

    // 载荷与本地失效粒度一致：只传 realm 时远端也只清该域全部端（不再退化成整表）。
    const payload =
      clientType !== undefined && realm !== undefined
        ? { realm, clientType }
        : realm !== undefined
          ? { realm }
          : {}
    this.eventBus?.emit('auth.client_policy.changed', payload)
  }

  /**
   * 跨实例策略失效：缺省 / 非法 clientType 都按「整表失效」保守处理（宁可多清一次，
   * 不可漏清导致远端继续用旧策略 60s）。
   */
  /**
   * Policy Center 策略变更事件：client-policy 的 mode / 管理面经策略中心写入时清缓存；
   * 其他策略族不影响端级策略行。缺省 key 保守按整表失效处理。
   */
  @OnEvent(WalnutAdminConstAppEvent.AUTH_POLICY_CHANGED)
  handlePolicyCenterChanged(payload?: { key?: unknown }): void {
    const key = typeof payload?.key === 'string' ? payload.key : undefined
    if (key === undefined || key === 'auth.client-policy') {
      this.invalidate()
    }
  }

  @OnEvent(WalnutAdminConstAppEvent.AUTH_CLIENT_POLICY_CHANGED)
  handleClientPolicyChanged(payload: IWalnutAdminAuthClientPolicyChangedEvent): void {
    const { realm, clientType } = payload

    if (clientType !== undefined && isWalnutAdminClientType(clientType)) {
      if (realm !== undefined && isWalnutAdminRealm(realm)) {
        this.invalidate(realm, clientType)
        return
      }

      // 旧版事件只有 clientType：保守地按整表失效（宁可多清一次）。
      this.invalidate()
      return
    }

    if (realm !== undefined && isWalnutAdminRealm(realm)) {
      this.invalidate(realm)
      return
    }

    this.invalidate()
  }

  /**
   * 读库：`(realm, clientType)` 行 + 同 realm 行（后者只给缺失端的 realm floor 用）。
   * 两次读分离开口：realm 行读取失败不得丢掉已读到的 policy 行（否则会回落默认，
   * 可能比该端显式配置更宽松）；只有「本端行读取失败」或「无行且 floor 读失败」才标记
   * readFailed 走 fail-closed。失败均按受控兜底处理，不阻断登录。
   */
  private async loadRows(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
    em?: EntityManager,
  ): Promise<{
    row: AuthClientPolicyEntity | null
    realmRows: AuthClientPolicyEntity[]
    readFailed: boolean
  }> {
    let row: AuthClientPolicyEntity | null = null
    try {
      row = await this.repo.findByRealmAndClientType(realm, clientType, em)
    } catch (error) {
      this.authMetrics?.recordPolicyCache('error')
      this.logger.error(
        `Failed to read auth_client_policy (${realm}:${clientType}), falling back to built-in defaults: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return { row: null, realmRows: [] as AuthClientPolicyEntity[], readFailed: true }
    }

    try {
      const realmRows = await this.repo.findByRealm(realm, em)
      return { row, realmRows, readFailed: false }
    } catch (error) {
      const readFailed = row === null
      if (readFailed) {
        this.authMetrics?.recordPolicyCache('error')
      }
      this.logger.error(
        `Failed to read realm-floor rows for auth_client_policy (${realm}); ` +
          `${row === null ? 'falling back to built-in defaults' : 'keeping policy row'}: ${
            error instanceof Error ? error.message : String(error)
          }`,
      )
      return { row, realmRows: [], readFailed }
    }
  }

  /** 行（或缺失）→ 逐字段生效值 + sources（realm 是显式维度，不再由 ct 推导） */
  private resolveFromRow(
    row: AuthClientPolicyEntity | null,
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
  ): { policy: IWalnutAdminClientPolicy; sources: IWalnutAdminClientPolicyFieldSources } {
    const defaults = createDefaultClientPolicy(realm, clientType)
    const rowPresent = row !== null
    const bool = (value: boolean) => typeof value === 'boolean'

    const allowConcurrent = this.resolveField<boolean>({
      clientType,
      field: 'allowConcurrent',
      rowPresent,
      rowValue: row?.allowConcurrent ?? null,
      isValid: bool,
      fallback: defaults.allowConcurrent,
    })
    const shareToken = this.resolveField<boolean>({
      clientType,
      field: 'shareToken',
      rowPresent,
      rowValue: row?.shareToken ?? null,
      isValid: bool,
      fallback: defaults.shareToken,
    })
    const maxSessions = this.resolveField<number>({
      clientType,
      field: 'maxSessions',
      rowPresent,
      rowValue: row?.maxSessions ?? null,
      // 行值 0 / 负数 / 非整数 / 超上限 = 非法（与 DTO / contract 常量同一区间）
      isValid: (value) =>
        Number.isInteger(value) &&
        value >= CLIENT_POLICY_MAX_SESSIONS_MIN &&
        value <= CLIENT_POLICY_MAX_SESSIONS_MAX,
      fallback: defaults.maxSessions,
    })
    const onNewLogin = this.resolveField<IWalnutAdminClientPolicyOnNewLogin>({
      clientType,
      field: 'onNewLogin',
      rowPresent,
      rowValue: row?.onNewLogin ?? null,
      isValid: (value) => Object.values(ClientPolicyOnNewLogin).includes(value),
      fallback: defaults.onNewLogin,
    })
    const replaceScope = this.resolveField<IWalnutAdminClientPolicyReplaceScope>({
      clientType,
      field: 'replaceScope',
      rowPresent,
      rowValue: row?.replaceScope ?? null,
      isValid: (value) => Object.values(ClientPolicyReplaceScope).includes(value),
      fallback: defaults.replaceScope,
    })
    const requireDevice = this.resolveField<boolean>({
      clientType,
      field: 'requireDevice',
      rowPresent,
      rowValue: row?.requireDevice ?? null,
      isValid: bool,
      fallback: defaults.requireDevice,
    })
    const requireSign = this.resolveField<boolean>({
      clientType,
      field: 'requireSign',
      rowPresent,
      rowValue: row?.requireSign ?? null,
      isValid: bool,
      fallback: defaults.requireSign,
    })
    const requireCap = this.resolveField<boolean>({
      clientType,
      field: 'requireCap',
      rowPresent,
      rowValue: row?.requireCap ?? null,
      isValid: bool,
      fallback: defaults.requireCap,
    })
    const requireMfa = this.resolveField<boolean>({
      clientType,
      field: 'requireMfa',
      rowPresent,
      rowValue: row?.requireMfa ?? null,
      isValid: bool,
      fallback: defaults.requireMfa,
      // F-03：非法值不得回落宽松默认（admin-web 默认 false）；按 fail-closed 要求 MFA。
      invalidValue: true,
    })
    const absoluteTtl = this.resolveField<number>({
      clientType,
      field: 'absoluteTtlSeconds',
      rowPresent,
      rowValue: row?.absoluteTtlSeconds ?? null,
      // 行值 NULL 是「继承」而不是非法；与非整数 / 0 / 59 / 超上限 = 非法（与 DTO 同一区间）
      isValid: (value) =>
        Number.isInteger(value) &&
        value >= CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS &&
        value <= CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
      fallback: DefaultAbsoluteTtlSeconds[realm],
    })
    const allowedLoginChannels = this.resolveAllowedLoginChannelsField({
      realm,
      clientType,
      rowPresent,
      rowValue: row?.allowedLoginChannels ?? null,
      fallback: defaults.allowedLoginChannels,
    })
    const requireMfaSetup = this.resolveField<boolean>({
      clientType,
      field: 'requireMfaSetup',
      rowPresent,
      rowValue: row?.requireMfaSetup ?? null,
      // 无 env 兜底：行值 > 默认（来源只可能 row / default / invalid）
      isValid: bool,
      fallback: defaults.requireMfaSetup,
      // F-03：非法值按 fail-closed 要求先完成 MFA 绑定。
      invalidValue: true,
    })

    const sources: IWalnutAdminClientPolicyFieldSources = {
      allowConcurrent: allowConcurrent.source,
      shareToken: shareToken.source,
      maxSessions: maxSessions.source,
      onNewLogin: onNewLogin.source,
      replaceScope: replaceScope.source,
      absoluteTtlSeconds: absoluteTtl.source,
      allowedLoginChannels: allowedLoginChannels.source,
      requireDevice: requireDevice.source,
      requireSign: requireSign.source,
      requireCap: requireCap.source,
      requireMfa: requireMfa.source,
      requireMfaSetup: requireMfaSetup.source,
      status: rowPresent ? ClientPolicySource.ROW : ClientPolicySource.DEFAULT,
    }

    return {
      policy: {
        realm,
        clientType,
        allowConcurrent: allowConcurrent.value,
        shareToken: shareToken.value,
        maxSessions: maxSessions.value,
        onNewLogin: onNewLogin.value,
        replaceScope: replaceScope.value,
        // 运行时轻量类型保持「行值或 null」；生效 TTL 由 resolveEffectiveAbsoluteTtl 另算
        absoluteTtlSeconds:
          absoluteTtl.source === ClientPolicySource.ROW ? absoluteTtl.value : null,
        allowedLoginChannels: allowedLoginChannels.value,
        requireDevice: requireDevice.value,
        requireSign: requireSign.value,
        requireCap: requireCap.value,
        requireMfa: requireMfa.value,
        requireMfaSetup: requireMfaSetup.value,
        status: rowPresent ? row.status : defaults.status,
      },
      sources,
    }
  }

  /**
   * allowed_login_channels：NULL 继承静态默认；显式数组只允许收窄。
   * F-03：非法行值不再回落静态默认（那会把原本只开 OTP 的端扩成全部通道），改为
   * 空数组 = 全部通道关闭（fail-closed），source 仍标 `invalid` 便于诊断。
   */
  private resolveAllowedLoginChannelsField(params: {
    realm: IWalnutAdminRealm
    clientType: IWalnutAdminClientType
    rowPresent: boolean
    rowValue: unknown
    fallback: readonly IWalnutAdminLoginChannel[]
  }): IClientPolicyFieldResolution<readonly IWalnutAdminLoginChannel[]> {
    const { realm, clientType, rowPresent, rowValue, fallback } = params

    if (rowPresent && rowValue !== null && rowValue !== undefined) {
      if (isValidAllowedLoginChannels(rowValue)) {
        return {
          value: resolveAllowedLoginChannelsForClient(realm, clientType, rowValue),
          source: ClientPolicySource.ROW,
        }
      }

      this.logInvalid(clientType, 'allowedLoginChannels', rowValue)
      return { value: [], source: ClientPolicySource.INVALID }
    }

    return { value: fallback, source: ClientPolicySource.DEFAULT }
  }

  /** 单字段解析：行值 > 默认；行值非法时用 `invalidValue`（缺省回落默认）并把 source 记为 `invalid` */
  private resolveField<T>(params: {
    clientType: IWalnutAdminClientType
    field: string
    rowPresent: boolean
    rowValue: T | null
    isValid: (value: T) => boolean
    fallback: T
    /** 安全敏感字段的 fail-closed 值；未提供时沿用旧行为回落 `fallback` */
    invalidValue?: T
  }): IClientPolicyFieldResolution<T> {
    const { clientType, field, rowPresent, rowValue, isValid, fallback, invalidValue } = params

    if (rowPresent && rowValue !== null) {
      if (isValid(rowValue)) {
        return { value: rowValue, source: ClientPolicySource.ROW }
      }

      this.logInvalid(clientType, field, rowValue)
      return {
        value: invalidValue === undefined ? fallback : invalidValue,
        source: ClientPolicySource.INVALID,
      }
    }

    return { value: fallback, source: ClientPolicySource.DEFAULT }
  }

  private logInvalid(clientType: IWalnutAdminClientType, field: string, value?: unknown) {
    const key = `${clientType}:${field}:${String(value ?? '')}`
    if (this.loggedInvalid.has(key)) return
    this.loggedInvalid.add(key)

    // 不打印值本身（配置值虽是安全配置，但避免把运维误填的敏感串带进日志）
    this.logger.error(
      `[AuthClientPolicy] invalid row value for ${clientType}.${field}; falling back`,
    )
  }

  /**
   * realm 安全下限（K7b）的最后一道：admin 原生载体的 MFA / device / sign 一旦被
   * 行值置 false，这里强制拉回 true（floor 只能收紧，不能放宽）。
   * 浏览器 admin-web / admin-desktop 保持既有档位（对二者零变化）。
   */
  private applySecurityFloor(
    policy: IWalnutAdminClientPolicy,
    sources: IWalnutAdminClientPolicyFieldSources,
  ): {
    policy: IWalnutAdminClientPolicy
    sources: IWalnutAdminClientPolicyFieldSources
  } {
    const realmPolicy = REALM_POLICY[policy.realm]

    if (realmPolicy === undefined) {
      return { policy, sources }
    }

    const secured = { ...policy }
    const nextSources = { ...sources }
    let changed = false

    // admin 原生载体：MFA / device / sign 不允许被行值或 env 降档（浏览器保持既有档位）
    if (!isBrowserClientType(policy.clientType)) {
      const floor = realmPolicy.securityFloor

      for (const field of ['requireDevice', 'requireSign', 'requireMfa'] as const) {
        if (floor[field] && !secured[field]) {
          secured[field] = true
          // 生效值来自 contract floor，不是行值：source 记 default 提醒运维「行里的 false 没生效」
          nextSources[field] = ClientPolicySource.DEFAULT
          changed = true
        }
      }
    }

    // admin 域默认要求绑定 MFA（mfaSetupRequired=true 是域下限，行值不能降）
    if (realmPolicy.mfaSetupRequired && !secured.requireMfaSetup) {
      secured.requireMfaSetup = true
      nextSources.requireMfaSetup = ClientPolicySource.DEFAULT
      changed = true
    }

    if (!changed) {
      return { policy, sources }
    }

    this.logger.warn(
      `[AuthClientPolicy] realm=${policy.realm} ${policy.clientType} below security floor; ` +
        `floor fields forced tighter`,
    )

    return { policy: secured, sources: nextSources }
  }

  /**
   * 「不弱于同 realm 最严配置」地板。
   * 只作用于**没有该端行**的端；已配置端必须保留自身档位（含 NULL → 默认继承）。
   * floor 计算前先把 NULL 字段解析成非空值（NULL 不能当 false / 0），
   * 再做 min / max / OR 合并。
   */
  private applyRealmFloor(
    base: IWalnutAdminClientPolicy,
    baseSources: IWalnutAdminClientPolicyFieldSources,
    realmRows: AuthClientPolicyEntity[],
  ): {
    policy: IWalnutAdminClientPolicy
    sources: IWalnutAdminClientPolicyFieldSources
  } {
    const rows = realmRows.filter(
      (row) => row.status && row.realm === base.realm && isWalnutAdminClientType(row.clientType),
    )

    if (rows.length === 0) {
      return { policy: base, sources: baseSources }
    }

    const strictestLogin = (
      left: IWalnutAdminClientPolicyOnNewLogin,
      right: IWalnutAdminClientPolicyOnNewLogin,
    ) => {
      const rank = { allow: 0, replace: 1, reject: 2 } as const
      return rank[right] > rank[left] ? right : left
    }

    const floor = rows
      .map((row) => this.resolveFromRow(row, row.realm, row.clientType).policy)
      .reduce<IClientPolicyRealmFloor>(
        (acc, policy) => ({
          allowConcurrent: acc.allowConcurrent && policy.allowConcurrent,
          maxSessions: Math.min(acc.maxSessions, policy.maxSessions),
          onNewLogin: strictestLogin(acc.onNewLogin, policy.onNewLogin),
          absoluteTtlSeconds: Math.min(
            acc.absoluteTtlSeconds,
            this.resolveEffectiveAbsoluteTtl(policy),
          ),
          allowedLoginChannels:
            acc.allowedLoginChannels === null
              ? policy.allowedLoginChannels
              : acc.allowedLoginChannels.filter((channel) =>
                  policy.allowedLoginChannels.includes(channel),
                ),
          requireDevice: acc.requireDevice || policy.requireDevice,
          requireSign: acc.requireSign || policy.requireSign,
          requireCap: acc.requireCap || policy.requireCap,
          requireMfa: acc.requireMfa || policy.requireMfa,
          requireMfaSetup: acc.requireMfaSetup || policy.requireMfaSetup,
        }),
        {
          allowConcurrent: true,
          maxSessions: Number.POSITIVE_INFINITY,
          onNewLogin: ClientPolicyOnNewLogin.ALLOW,
          absoluteTtlSeconds: Number.POSITIVE_INFINITY,
          allowedLoginChannels: null,
          requireDevice: false,
          requireSign: false,
          requireCap: false,
          requireMfa: false,
          requireMfaSetup: false,
        },
      )

    const baseTtl = this.resolveEffectiveAbsoluteTtl(base)

    const policy: IWalnutAdminClientPolicy = {
      ...base,
      allowConcurrent: base.allowConcurrent && floor.allowConcurrent,
      maxSessions: Math.min(base.maxSessions, floor.maxSessions),
      onNewLogin: strictestLogin(base.onNewLogin, floor.onNewLogin),
      // replace_scope 不作为地板维度（scope 是操作范围，不是强弱档位）
      replaceScope: base.replaceScope,
      absoluteTtlSeconds:
        floor.absoluteTtlSeconds < baseTtl ? floor.absoluteTtlSeconds : base.absoluteTtlSeconds,
      allowedLoginChannels:
        floor.allowedLoginChannels === null
          ? base.allowedLoginChannels
          : base.allowedLoginChannels.filter((channel) =>
              floor.allowedLoginChannels!.includes(channel),
            ),
      requireDevice: base.requireDevice || floor.requireDevice,
      requireSign: base.requireSign || floor.requireSign,
      requireCap: base.requireCap || floor.requireCap,
      requireMfa: base.requireMfa || floor.requireMfa,
      requireMfaSetup: base.requireMfaSetup || floor.requireMfaSetup,
    }

    // 地板把哪个字段收紧了，就把它的 source 标成 realm-floor（值来自同 realm 另一行，
    // 不是本端显式配置；UI 据此区分「显式 / 域下限 / 默认」）。
    const sources: IWalnutAdminClientPolicyFieldSources = { ...baseSources }
    if (policy.allowConcurrent !== base.allowConcurrent)
      sources.allowConcurrent = ClientPolicySource.REALM_FLOOR
    if (policy.maxSessions !== base.maxSessions)
      sources.maxSessions = ClientPolicySource.REALM_FLOOR
    if (policy.onNewLogin !== base.onNewLogin) sources.onNewLogin = ClientPolicySource.REALM_FLOOR
    if (policy.absoluteTtlSeconds !== base.absoluteTtlSeconds)
      sources.absoluteTtlSeconds = ClientPolicySource.REALM_FLOOR
    if (policy.allowedLoginChannels.length !== base.allowedLoginChannels.length)
      sources.allowedLoginChannels = ClientPolicySource.REALM_FLOOR
    if (policy.requireDevice !== base.requireDevice)
      sources.requireDevice = ClientPolicySource.REALM_FLOOR
    if (policy.requireSign !== base.requireSign)
      sources.requireSign = ClientPolicySource.REALM_FLOOR
    if (policy.requireCap !== base.requireCap) sources.requireCap = ClientPolicySource.REALM_FLOOR
    if (policy.requireMfa !== base.requireMfa) sources.requireMfa = ClientPolicySource.REALM_FLOOR
    if (policy.requireMfaSetup !== base.requireMfaSetup)
      sources.requireMfaSetup = ClientPolicySource.REALM_FLOOR

    return { policy, sources }
  }
}

/** `resolveWithSources` 的返回形态（管理面 + 诊断共用） */
export interface IWalnutAdminClientPolicyResolved {
  policy: IWalnutAdminClientPolicy
  sources: IWalnutAdminClientPolicyFieldSources
  raw: AuthClientPolicyEntity | null
  version: number
  updatedAt: Date | null
}
