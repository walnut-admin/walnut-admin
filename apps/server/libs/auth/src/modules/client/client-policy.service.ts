import type { IWalnutAdminAuthClientPolicyChangedEvent } from '@walnut-server/const/app/event'
import type {
  IWalnutAdminClientPolicy,
  IWalnutAdminClientPolicyFieldSources,
  IWalnutAdminClientPolicyOnNewLogin,
  IWalnutAdminClientPolicyReplaceScope,
  IWalnutAdminClientPolicySource,
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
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
  isValidAllowedLoginChannels,
  isWalnutAdminClientType,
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

/**
 * 端级策略读取：逐字段优先级 行值 > 内置默认（NULL = 继承），来源记入 sources。
 * 策略键只有 clientType 一维；默认值由 `@walnut/contract` 的静态策略声明 /
 * Policy Center 提供。进程内缓存 60s → 行 → 内置默认；表/查询失败回落默认并记
 * error，不阻断登录。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-r2-policy-management-plan.md
 */
@Injectable()
export class AuthClientPolicyService
  implements OnApplicationBootstrap, OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(AuthClientPolicyService.name)
  private readonly cache = new Map<string, IClientPolicyCacheEntry>()
  /** 同一 (clientType, 字段) 的非法值只记一次，避免每请求刷日志 */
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

  /** 按 clientType 读策略（缓存命中不查库） */
  async resolve(clientType: IWalnutAdminClientType): Promise<IWalnutAdminClientPolicy> {
    return (await this.resolveWithMeta(clientType)).policy
  }

  /**
   * 带读取元数据的策略解析（K3）：`readFailed` / `source` / `version` 与生效策略
   * **同一次读取**返回，供 `AuthPolicyService` 判定「策略读取成功」这一条件。
   * 缓存命中同样返回元数据（不额外查库）；读表失败与 `resolve` 共用同一套兜底
   * （回落内置默认），但调用方必须看 `readFailed` 决定是否信任策略开关。
   */
  async resolveWithMeta(clientType: IWalnutAdminClientType): Promise<IWalnutAdminClientPolicyMeta> {
    return this.resolveWithMetaInternal(clientType)
  }

  private async resolveWithMetaInternal(
    clientType: IWalnutAdminClientType,
  ): Promise<IWalnutAdminClientPolicyMeta> {
    const key = clientType
    const now = Date.now()
    const cached = this.cache.get(key)

    if (cached && cached.expiresAt > now) {
      this.authMetrics?.recordPolicyCache('hit')
      return cached.meta
    }

    const { resolved, readFailed } = await this.resolveWithSourcesInternal(clientType)
    // 一次 lookup 只产生一条样本：读表异常已在 loadRow 记过 error，不能再叠一个 miss。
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
    clientType: IWalnutAdminClientType,
    em?: EntityManager,
  ): Promise<IWalnutAdminClientPolicyResolved> {
    return (await this.resolveWithSourcesInternal(clientType, em)).resolved
  }

  /**
   * 管理面 / 诊断 / simulate 的控制面读腿：返回生效视图的同时带上读取元数据。
   * 决策执行面仍用 `resolveWithMeta`；这里避免 DB 读失败被吞成「默认策略」后
   * 被 Policy Center 当成 `readFailed:false` 的真实配置展示 / 模拟。
   */
  async resolveWithSourcesMeta(
    clientType: IWalnutAdminClientType,
    em?: EntityManager,
  ): Promise<{ resolved: IWalnutAdminClientPolicyResolved; readFailed: boolean }> {
    return this.resolveWithSourcesInternal(clientType, em)
  }

  /**
   * 解析主逻辑 + `readFailed` 内部信号：`resolve` 用它避免「读表异常」再叠一条
   * `policy_cache{result="miss"}`（一次 lookup 恰好一条样本）；公开读腿不外露该信号。
   */
  private async resolveWithSourcesInternal(
    clientType: IWalnutAdminClientType,
    em?: EntityManager,
  ): Promise<{ resolved: IWalnutAdminClientPolicyResolved; readFailed: boolean }> {
    const { row, readFailed } = await this.loadRow(clientType, em)
    const base = this.resolveFromRow(row, clientType)

    return {
      resolved: {
        policy: base.policy,
        sources: base.sources,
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
  resolveInheritedPolicy(clientType: IWalnutAdminClientType): IWalnutAdminClientPolicy {
    return this.resolveFromRow(null, clientType).policy
  }

  /**
   * 返回全部生效视图（管理列表 / 启动诊断）；顺序真源是 contract 的 ClientTypeList
   * （与矩阵 / seed / DTO 同序），不用 Object.values(ClientType) 以免常量定义形态变化时漂移。
   */
  async listEffectivePolicies(): Promise<IWalnutAdminClientPolicyResolved[]> {
    const result: IWalnutAdminClientPolicyResolved[] = []

    for (const clientType of ClientTypeList) {
      result.push(await this.resolveWithSources(clientType))
    }

    return result
  }

  /** 同 `listEffectivePolicies`，但每个 scope 保留 `readFailed`，供控制面判断是否可信。 */
  async listEffectivePoliciesMeta(): Promise<
    Array<{ resolved: IWalnutAdminClientPolicyResolved; readFailed: boolean }>
  > {
    const result: Array<{ resolved: IWalnutAdminClientPolicyResolved; readFailed: boolean }> = []

    for (const clientType of ClientTypeList) {
      result.push(await this.resolveWithSourcesMeta(clientType))
    }

    return result
  }

  /**
   * 该端策略是否允许 token 跨端共享（`share_token=true` 且策略启用；默认 false，
   * 只放宽 ct 不一致）。F-04：读失败（`readFailed=true`）不能当允许共享 ——
   * fail-closed 返回 false；调用方已更早用 `resolveWithMeta` 把读失败收敛为 40122。
   */
  async isShareTokenAllowed(clientType: IWalnutAdminClientType) {
    const meta = await this.resolveWithMeta(clientType)
    if (meta.readFailed) {
      return false
    }
    return meta.policy.status && meta.policy.shareToken
  }

  /**
   * 绝对上限（秒）：行内显式值优先，否则按 clientType 契约默认
   * （web / desktop 7d，miniapp / mobile-app 30d）。
   */
  resolveEffectiveAbsoluteTtl(policy: IWalnutAdminClientPolicy): number {
    if (
      typeof policy.absoluteTtlSeconds === 'number' &&
      Number.isInteger(policy.absoluteTtlSeconds) &&
      policy.absoluteTtlSeconds > 0
    ) {
      return policy.absoluteTtlSeconds
    }

    return DefaultAbsoluteTtlSeconds[policy.clientType]
  }

  async resolveAbsoluteTtlSeconds(policy: IWalnutAdminClientPolicy): Promise<number> {
    return this.resolveEffectiveAbsoluteTtl(policy)
  }

  /** 清缓存（配置写入 after-commit / 测试；key = clientType，与 resolve 同源） */
  invalidate(clientType?: IWalnutAdminClientType) {
    if (clientType !== undefined && isWalnutAdminClientType(clientType)) {
      this.cache.delete(clientType)
      return
    }

    this.cache.clear()
  }

  /**
   * 清本进程缓存并广播到其他实例（R2 写路径 after-commit 的唯一出口）。
   * 本进程立即生效；远端订阅 `event.auth.client_policy.changed` 后同样清 Map，
   * 下一次 resolve 回源 DB —— 没有总线时远端最多等 60s TTL。
   */
  invalidateAndPublish(clientType?: IWalnutAdminClientType): void {
    this.invalidate(clientType)

    // 载荷与本地失效粒度一致：非法 / 缺省 clientType 按整表失效。
    const payload =
      clientType !== undefined && isWalnutAdminClientType(clientType) ? { clientType } : {}
    this.eventBus?.emit('auth.client_policy.changed', payload)
  }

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
    const { clientType } = payload

    if (typeof clientType === 'string' && isWalnutAdminClientType(clientType)) {
      this.invalidate(clientType)
      return
    }

    this.invalidate()
  }

  /**
   * 读库：读取 clientType 对应的策略行。只有「本端行读取失败」才标记 readFailed
   * 走 fail-closed。失败均按受控兜底处理，不阻断登录。
   */
  private async loadRow(
    clientType: IWalnutAdminClientType,
    em?: EntityManager,
  ): Promise<{
    row: AuthClientPolicyEntity | null
    readFailed: boolean
  }> {
    try {
      const row = await this.repo.findByClientType(clientType, em)
      return { row, readFailed: false }
    } catch (error) {
      this.authMetrics?.recordPolicyCache('error')
      this.logger.error(
        `Failed to read auth_client_policy (${clientType}), falling back to built-in defaults: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return { row: null, readFailed: true }
    }
  }

  /** 行（或缺失）→ 逐字段生效值 + sources（策略键只有 clientType 一维） */
  private resolveFromRow(
    row: AuthClientPolicyEntity | null,
    clientType: IWalnutAdminClientType,
  ): { policy: IWalnutAdminClientPolicy; sources: IWalnutAdminClientPolicyFieldSources } {
    const defaults = createDefaultClientPolicy(clientType)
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
      // F-03：非法值不得回落宽松默认；按 fail-closed 要求 MFA。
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
      fallback: DefaultAbsoluteTtlSeconds[clientType],
    })
    const allowedLoginChannels = this.resolveAllowedLoginChannelsField({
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
    clientType: IWalnutAdminClientType
    rowPresent: boolean
    rowValue: unknown
    fallback: readonly IWalnutAdminLoginChannel[]
  }): IClientPolicyFieldResolution<readonly IWalnutAdminLoginChannel[]> {
    const { clientType, rowPresent, rowValue, fallback } = params

    if (rowPresent && rowValue !== null && rowValue !== undefined) {
      if (isValidAllowedLoginChannels(rowValue)) {
        return {
          value: resolveAllowedLoginChannelsForClient(clientType, rowValue),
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
}

/** `resolveWithSources` 的返回形态（管理面 + 诊断共用） */
export interface IWalnutAdminClientPolicyResolved {
  policy: IWalnutAdminClientPolicy
  sources: IWalnutAdminClientPolicyFieldSources
  raw: AuthClientPolicyEntity | null
  version: number
  updatedAt: Date | null
}
