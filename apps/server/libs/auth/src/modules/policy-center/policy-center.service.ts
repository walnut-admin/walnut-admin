import type { OnModuleDestroy } from '@nestjs/common'
import type { IWalnutAdminConstAppCacheType } from '@walnut-server/const/app/cache'
import type {
  IWalnutAdminAccessTokenPayload,
  IWalnutAdminPolicyCenterCatalog,
  IWalnutAdminPolicyCenterDescriptor,
  IWalnutAdminPolicyCenterEffectiveItem,
  IWalnutAdminPolicyCenterEffectiveResponse,
  IWalnutAdminPolicyCenterMode,
  IWalnutAdminPolicyCenterScope,
  IWalnutAdminPolicyExceptionItem,
  IWalnutAdminPolicyExceptionResponse,
  IWalnutAdminPolicyModeView,
  IWalnutAdminPolicyRevisionDiff,
  IWalnutAdminPolicyRevisionListResponse,
  IWalnutAdminPolicyRevisionView,
  IWalnutAdminPolicySimulationResponse,
  IWalnutAdminPolicySimulationSample,
} from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { IWalnutAdminAuthCapabilitiesSettings } from '../admission/auth-policy.resolver'
import type { PolicyModeEntity } from './entity/policy-mode.entity'
import type { PolicyRevisionEntity } from './entity/policy-revision.entity'
import { AsyncLocalStorage } from 'node:async_hooks'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { AppTechCacheAppSettingsService, AppTechCacheAuthzService } from '@walnut-server/cache'
import {
  isWalnutAdminAuthAdmissionOverrideActive,
  WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES,
} from '@walnut-server/const/app/auth-admission-overrides'
import {
  WalnutAdminConstAppCacheType,
  WalnutAdminConstAppSettingKeys,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'
import { runAfterCommit } from '@walnut-server/db'
import {
  WalnutAdminExceptionDataStale,
  WalnutAdminExceptionInvalidID,
  WalnutAdminExceptionRequestDataError,
} from '@walnut-server/exceptions/base/400'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminExceptionServiceUnavailableDependencyDown } from '@walnut-server/exceptions/base/503'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { AuthEventBusService } from '@walnut-server/observability'
import {
  assertDefaultRoleAssignable,
  DataScopeService,
  isSafeDefaultRoleId,
  SysRoleRepoService,
} from '@walnut-server/system'
import {
  CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_MAX_SESSIONS_MAX,
  CLIENT_POLICY_MAX_SESSIONS_MIN,
  CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_REASON_MAX_LENGTH,
  CLIENT_POLICY_REASON_MIN_LENGTH,
  ClientPolicyOnNewLogin,
  ClientPolicyReplaceScope,
  ClientTypeList,
  isUuid,
  isValidAllowedLoginChannels,
  isWalnutAdminClientType,
  isWalnutAdminLoginChannel,
  isWalnutAdminRealm,
  LoginChannel,
  Realm,
  RealmList,
} from '@walnut/contract'
import { OtpType } from '@walnut/contract/identity'
import {
  resolveAuthCapabilities,
  resolveLoginEntry,
  resolveMfaDecision,
  resolveObligationDecision,
  resolveQrConfirmationDecision,
  resolveRegistration,
  toPolicySnapshot,
} from '../admission/auth-policy.resolver'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '../audit/auth-audit.service'
import { AuthClientPolicyAdminService } from '../client/client-policy-admin.service'
import { AuthClientPolicyService } from '../client/client-policy.service'
import { validateClientPolicyCandidate } from '../client/client-policy.validation'
import { isOtpProviderConfigured } from '../otp/otp-provider.config'
import { PolicyCenterRuntimeCache } from './policy-center-runtime.cache'
import {
  AUTH_OBSERVATION_THRESHOLD_DEFAULTS,
  evaluateObservationWindow,
  normalizeObservationThresholds,
} from './policy-center.observation'
import {
  canonicalPolicyJson,
  canonicalScopeKey,
  CLIENT_POLICY_REALM_CLIENT_PAIRS,
  isPreviewObservePolicyFamily,
  MIGRATED_APP_SETTING_POLICY_KEY_SET,
  normalizeFamilyValue,
  POLICY_CATALOG_DESCRIPTORS,
  POLICY_CATALOG_HASH,
  POLICY_CENTER_CATALOG_VERSION,
  POLICY_FAMILY_BY_KEY,
  policyValueHash,
  resolveBootstrapEnvFamily,
  STATIC_INVARIANT_VALUES,
} from './policy-center.registry'
import { PolicyCenterRepositoryService } from './repo/policy-center.repo.service'

const POLICY_CLIENT_KEY = 'auth.client-policy'
const REASON_MIN = CLIENT_POLICY_REASON_MIN_LENGTH
const REASON_MAX = CLIENT_POLICY_REASON_MAX_LENGTH

const CLIENT_POLICY_CONFIG_FIELDS = [
  'allowConcurrent',
  'shareToken',
  'maxSessions',
  'onNewLogin',
  'replaceScope',
  'absoluteTtlSeconds',
  'allowedLoginChannels',
  'requireDevice',
  'requireSign',
  'requireCap',
  'requireMfa',
  'requireMfaSetup',
] as const

const CLIENT_POLICY_DIFF_FIELDS = [...CLIENT_POLICY_CONFIG_FIELDS, 'status'] as const

export interface IPolicyCenterActor {
  userId: string
  userName?: string | null
  realm?: string | null
}

export interface IPolicyCenterEffectiveQuery {
  key?: string
  realm?: string
  clientType?: string
  /** 是否投影 client-policy 矩阵（APP:SETTING 投影等只读策略键时跳过，避免无谓解析） */
  includeClientPolicy?: boolean
}

export interface IPolicyCenterRevisionQuery {
  policyKey?: string
  scopeKey?: string
  kind?: string
  actorId?: string
  from?: string
  to?: string
  page?: number
  pageSize?: number
}

export interface IPolicyCenterFamilyUpdateInput {
  key: string
  value: unknown
  expectedVersion: number
  reason: string
  actor: IPolicyCenterActor
  em?: EntityManager
}

export interface IPolicyCenterModeUpdateInput {
  policyKey: string
  scope?: IWalnutAdminPolicyCenterScope
  mode: IWalnutAdminPolicyCenterMode
  expiresAt?: string | null
  reason: string
  expectedVersion: number
  actor: IPolicyCenterActor
  em?: EntityManager
}

export interface IPolicyCenterRollbackInput {
  revisionId: string
  target?: 'before' | 'after'
  expectedVersion: number
  reason: string
  actor: IPolicyCenterActor
  em?: EntityManager
}

export interface IPolicyCenterRevisionViewResult {
  revision: IWalnutAdminPolicyRevisionView
  effective?: IWalnutAdminPolicyCenterEffectiveItem
  mode?: IWalnutAdminPolicyModeView
}

interface ISimulateClientPolicyDraft {
  realm: string
  clientType: string
  patch: Record<string, unknown>
}

interface ISimulateLoginSample {
  realm: string
  clientType: string
  channel: string
}

interface ISimulateRegistrationSample {
  channel: string
  clientType: string
  newUserSignup: boolean
}

interface ISimulateObligationSample {
  realm: string
  clientType: string
  occurrence: 'cap' | 'sign' | 'device'
}

interface ISimulateMfaSample {
  realm: string
  clientType: string
  effectiveRoleNames: string[] | null
}

interface ISimulateQrSample {
  targetRealm: string | null
  allowedRealms: string[]
  confirmerRealm: string
  confirmerClientType: string
}

export interface IPolicyCenterSimulateInput {
  matrix?: boolean
  clientPolicies?: ISimulateClientPolicyDraft[]
  appSettings?: Array<{ key: string; value: unknown }>
  loginEntries?: ISimulateLoginSample[]
  registrations?: ISimulateRegistrationSample[]
  obligations?: ISimulateObligationSample[]
  mfa?: ISimulateMfaSample[]
  qrConfirmations?: ISimulateQrSample[]
  capabilities?: boolean
  /** 观察窗口事实样本（只读评估；需搭配 appSettings draft 才会产生差异样本） */
  observation?: {
    startedAt: string
    expiresAt?: string | null
    now?: string
    samples: number
    denyRate: number
  }
}

interface IResolvedPolicySnapshot {
  policy: ReturnType<typeof toPolicySnapshot> | null
  readFailed: boolean
  version: number
}

interface IModeResolution {
  configuredMode: IWalnutAdminPolicyCenterMode
  effectiveMode: IWalnutAdminPolicyCenterMode
  expiresAt: string | null
  expired: boolean
  version: number
  reason: string | null
  updatedAt: string | null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function actorNameOf(actor: IPolicyCenterActor): string {
  const name = actor.userName?.trim()
  return name !== undefined && name !== '' ? name : actor.userId
}

/** 投影重试退避（毫秒）：仅在装配事件总线的真实运行期启用；耗尽后保持 failClosed overlay */
const PROJECTION_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const

@Injectable()
export class PolicyCenterService implements OnModuleDestroy {
  private readonly logger = new Logger(PolicyCenterService.name)
  /** 无 mergeAppSettings 的测试/最小上下文：进程内串行读合并写，避免并发丢 key */
  private settingProjectionTail: Promise<void> = Promise.resolve()
  private readonly settingProjectionContext = new AsyncLocalStorage<boolean>()
  private readonly projectionRetryTimers = new Map<string, NodeJS.Timeout>()

  private async runSerializedSettingProjection<T>(fn: () => Promise<T>): Promise<T> {
    if (this.settingProjectionContext.getStore() === true) return fn()
    const run = this.settingProjectionTail.then(
      async () => this.settingProjectionContext.run(true, fn),
      async () => this.settingProjectionContext.run(true, fn),
    )
    this.settingProjectionTail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /**
   * 与 AppSettingRepositoryService.extractAppSettingIntoCache 共用同一把投影锁
   * （AppTechCacheAppSettingsService.runWithProjectionLock，Redis 跨实例 + 进程内串行）。
   * 未装配该方法的最小测试上下文退化为进程内串行（ALS 可重入）。
   */
  private async withSettingsProjectionLock<T>(fn: () => Promise<T>): Promise<T> {
    const cache = this.cacheAppSettingsService as AppTechCacheAppSettingsService & {
      runWithProjectionLock?: <R>(operation: () => Promise<R>) => Promise<R>
    }
    if (typeof cache.runWithProjectionLock === 'function') {
      return cache.runWithProjectionLock(async () => this.settingProjectionContext.run(true, fn))
    }
    return this.runSerializedSettingProjection(fn)
  }

  onModuleDestroy(): void {
    for (const timer of this.projectionRetryTimers.values()) clearTimeout(timer)
    this.projectionRetryTimers.clear()
  }

  private clearProjectionRetry(key: string): void {
    const timer = this.projectionRetryTimers.get(key)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.projectionRetryTimers.delete(key)
    }
  }

  private scheduleProjectionRetry(key: string, attempt: number): void {
    // 最小单测上下文无事件总线（无跨实例风险）：不挂后台定时器，避免测试进程残留
    if (this.eventBus === undefined) return
    const delay = PROJECTION_RETRY_DELAYS_MS[attempt]
    if (delay === undefined) {
      this.logger.error(
        `[PolicyCenter] APP:SETTING projection retry exhausted for ${key}; keeping fail-closed overlay`,
      )
      return
    }
    this.clearProjectionRetry(key)
    const timer = setTimeout(() => {
      this.projectionRetryTimers.delete(key)
      void this.refreshSingleSettingProjection(key, { suppressRetrySchedule: true })
        .then((projected) => {
          if (projected) {
            this.logger.warn(
              `[PolicyCenter] APP:SETTING projection for ${key} recovered on retry attempt ${attempt + 1}`,
            )
            return
          }
          this.scheduleProjectionRetry(key, attempt + 1)
        })
        .catch((error: unknown) => {
          this.logger.warn(
            `[PolicyCenter] APP:SETTING projection retry ${attempt + 1} failed for ${key}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
          this.scheduleProjectionRetry(key, attempt + 1)
        })
    }, delay)
    timer.unref?.()
    this.projectionRetryTimers.set(key, timer)
  }

  constructor(
    private readonly repo: PolicyCenterRepositoryService,
    private readonly clientPolicyService: AuthClientPolicyService,
    private readonly clientPolicyAdminService: AuthClientPolicyAdminService,
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
    private readonly authAudit: AuthAuditService,
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly cacheAuthzService?: AppTechCacheAuthzService,
    @Optional() private readonly dataScopeService?: DataScopeService,
    // defaultRole 完整判据（存在 / 启用 / admin realm / 非 safe role）与 app_setting 写通道共用。
    // 必须用具体类类型 + 显式 token：`Pick<...>` 会退化成 Object 元数据，Nest 无法解析注入。
    // AuthPolicyCenterModule 显式 import SysRoleRepoModule；纯单测未注入时退化为 safe-role 检查。
    @Optional()
    @Inject(SysRoleRepoService)
    private readonly roleRepoService?: SysRoleRepoService,
    @Optional() private readonly runtimeCache?: PolicyCenterRuntimeCache,
    @Optional() private readonly eventBus?: AuthEventBusService,
  ) {}

  private invalidateRuntimeCache(key?: string): void {
    this.runtimeCache?.invalidate(key)
  }

  // ── 目录 ──────────────────────────────────────────────────────────────────
  getCatalog(): IWalnutAdminPolicyCenterCatalog {
    return {
      version: POLICY_CENTER_CATALOG_VERSION,
      hash: POLICY_CATALOG_HASH,
      descriptors: POLICY_CATALOG_DESCRIPTORS,
    }
  }

  // ── 统一有效值读取 ────────────────────────────────────────────────────────
  async getEffective(
    query: IPolicyCenterEffectiveQuery = {},
    em?: EntityManager,
    actor?: IPolicyCenterActor,
  ): Promise<IWalnutAdminPolicyCenterEffectiveResponse> {
    if (actor !== undefined) this.assertAdminActor(actor)
    const now = new Date()
    const keyFilter =
      query.key !== undefined && query.key.trim() !== '' ? query.key.trim() : undefined
    const realmFilter =
      query.realm !== undefined && query.realm.trim() !== '' ? query.realm.trim() : undefined
    const clientTypeFilter =
      query.clientType !== undefined && query.clientType.trim() !== ''
        ? query.clientType.trim()
        : undefined

    let policyValues: Awaited<ReturnType<PolicyCenterRepositoryService['listPolicyValues']>> = []
    let policyValuesReadFailed = false
    try {
      policyValues = await this.repo.listPolicyValues(em)
    } catch (error) {
      policyValuesReadFailed = true
      this.logger.error(
        `[PolicyCenter] failed to read sys_policy_value (fail-closed): ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
    const policyValueByKey = new Map(policyValues.map((row) => [row.policyKey, row]))

    let modes: PolicyModeEntity[] = []
    let modesReadFailed = false
    try {
      modes = await this.repo.listPolicyModes(undefined, em)
    } catch (error) {
      modesReadFailed = true
      this.logger.warn(
        `[PolicyCenter] failed to read sys_policy_mode; preview families fail-closed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
    const modeByScope = new Map(modes.map((row) => [`${row.policyKey}:${row.scopeKey}`, row]))

    const items: IWalnutAdminPolicyCenterEffectiveItem[] = []
    const descriptors = POLICY_CATALOG_DESCRIPTORS.filter(
      (descriptor) => keyFilter === undefined || descriptor.key === keyFilter,
    )

    // 静态不变量 / 例外登记 / 客户端策略 / 环境只读 单独投影
    for (const descriptor of descriptors) {
      const key = descriptor.key
      if (key === POLICY_CLIENT_KEY) continue

      const mode = this.resolveModeForItem(descriptor, {}, modeByScope, now)
      if (Object.hasOwn(STATIC_INVARIANT_VALUES, key)) {
        const value = key === 'auth.admission-overrides' ? [] : STATIC_INVARIANT_VALUES[key]
        items.push(
          this.makeEffectiveItem({
            key,
            scope: {},
            value,
            source: key === 'app.crypto.hkdfInfo' ? 'contract' : 'contract',
            version: 0,
            readFailed: false,
            updatedAt: null,
            mode,
            note: null,
          }),
        )
        continue
      }

      if (key === 'auth.admission-overrides') {
        const overrides = Array.isArray(WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES)
          ? WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES
          : []
        items.push(
          this.makeEffectiveItem({
            key,
            scope: {},
            value: overrides,
            source: 'contract',
            version: 0,
            readFailed: false,
            updatedAt: null,
            mode,
            note: null,
          }),
        )
        continue
      }

      const envOnly = resolveBootstrapEnvFamily(key, (configKey) =>
        this.configService?.get<unknown>(configKey),
      )
      if (envOnly !== null) {
        items.push(
          this.makeEffectiveItem({
            key,
            scope: {},
            value: envOnly.value,
            source: envOnly.source,
            version: 0,
            readFailed: false,
            updatedAt: null,
            mode,
            note: null,
          }),
        )
        continue
      }

      const family = POLICY_FAMILY_BY_KEY.get(key)!
      const row = policyValueByKey.get(key)
      const item = this.buildValueFamilyItem({
        family,
        key,
        row,
        policyValuesReadFailed,
        modesReadFailed,
        mode,
      })
      items.push(item)
    }

    // client-policy 矩阵：每 (realm, clientType) 一项
    if (
      query.includeClientPolicy !== false &&
      (keyFilter === undefined || keyFilter === POLICY_CLIENT_KEY)
    ) {
      const clientDescriptor = POLICY_FAMILY_BY_KEY.get(POLICY_CLIENT_KEY)!
      for (const pair of CLIENT_POLICY_REALM_CLIENT_PAIRS) {
        if (realmFilter !== undefined && pair.realm !== realmFilter) continue
        if (clientTypeFilter !== undefined && pair.clientType !== clientTypeFilter) continue
        const scope = { realm: pair.realm, clientType: pair.clientType }
        const scopeKey = canonicalScopeKey(scope)
        const mode = this.resolveModeForItem(clientDescriptor.descriptor, scope, modeByScope, now)
        try {
          const { resolved, readFailed } = await this.clientPolicyService.resolveWithSourcesMeta(
            pair.realm,
            pair.clientType,
            em,
          )
          if (readFailed) {
            items.push(
              this.makeEffectiveItem({
                key: POLICY_CLIENT_KEY,
                scope,
                value: { status: false },
                source: 'read-failed',
                version: 0,
                readFailed: true,
                updatedAt: null,
                mode: this.forceEnforceMode(mode),
                note:
                  'client policy read failed (fail-closed): showing defaults would mask the ' +
                  'outage; execution path is also fail-closed',
                scopeKeyOverride: scopeKey,
              }),
            )
            continue
          }
          const value = {
            ...resolved.policy,
            version: resolved.version,
            updatedAt: resolved.updatedAt?.toISOString() ?? null,
            sources: resolved.sources,
          }
          items.push(
            this.makeEffectiveItem({
              key: POLICY_CLIENT_KEY,
              scope,
              value,
              source: 'client-policy',
              version: resolved.version,
              readFailed,
              updatedAt: resolved.updatedAt?.toISOString() ?? null,
              mode,
              note: null,
            }),
          )
        } catch (error) {
          this.logger.error(
            `[PolicyCenter] client policy read failed for ${pair.realm}:${pair.clientType}`,
            error instanceof Error ? error.message : String(error),
          )
          items.push(
            this.makeEffectiveItem({
              key: POLICY_CLIENT_KEY,
              scope,
              value: { status: false },
              source: 'read-failed',
              version: 0,
              readFailed: true,
              updatedAt: null,
              mode: this.forceEnforceMode(mode),
              note: `client policy read failed (fail-closed): ${
                error instanceof Error ? error.message : String(error)
              }`,
              scopeKeyOverride: scopeKey,
            }),
          )
        }
      }
    }

    return {
      catalogVersion: POLICY_CENTER_CATALOG_VERSION,
      catalogHash: POLICY_CATALOG_HASH,
      readFailed: items.some((item) => item.readFailed),
      items,
    }
  }

  private buildValueFamilyItem(input: {
    family: ReturnType<typeof POLICY_FAMILY_BY_KEY.get> & object
    key: string
    row: { value: unknown; version: number; updatedAt: Date } | undefined
    policyValuesReadFailed: boolean
    modesReadFailed: boolean
    mode: IModeResolution
  }): IWalnutAdminPolicyCenterEffectiveItem {
    const { family, key, row, policyValuesReadFailed, modesReadFailed } = input

    // 模式表读失败时预览族无法判断 observe/enforce：fail-closed 标记 readFailed，
    // 运行期回落 baseline，绝不把候选值当成 enforce 应用。
    if (modesReadFailed && isPreviewObservePolicyFamily(key)) {
      return this.makeEffectiveItem({
        key,
        scope: {},
        value: family.failClosedValue,
        source: 'read-failed',
        version: 0,
        readFailed: true,
        updatedAt: null,
        mode: this.forceEnforceMode(input.mode),
        note: 'policy mode storage read failed; fail-closed fallback',
      })
    }

    if (policyValuesReadFailed) {
      return this.makeEffectiveItem({
        key,
        scope: {},
        value: family.failClosedValue,
        source: 'read-failed',
        version: 0,
        readFailed: true,
        updatedAt: null,
        mode: this.forceEnforceMode(input.mode),
        note: 'policy center storage read failed; fail-closed fallback',
      })
    }

    if (row !== undefined) {
      const normalized = normalizeFamilyValue(family, row.value)
      if (normalized.ok) {
        return this.makeEffectiveItem({
          key,
          scope: {},
          value: normalized.value,
          source: 'policy-center',
          version: row.version,
          readFailed: false,
          updatedAt: row.updatedAt.toISOString(),
          mode: input.mode,
          note: null,
        })
      }
      return this.makeEffectiveItem({
        key,
        scope: {},
        value: family.failClosedValue,
        source: 'invalid',
        version: row.version,
        readFailed: false,
        updatedAt: row.updatedAt.toISOString(),
        mode: input.mode,
        note: `stored value invalid: ${normalized.issues.map((issue) => `${issue.path} ${issue.message}`).join('; ')}`,
      })
    }

    return this.makeEffectiveItem({
      key,
      scope: {},
      value: family.descriptor.defaultValue,
      source: 'default',
      version: 0,
      readFailed: false,
      updatedAt: null,
      mode: input.mode,
      note: null,
    })
  }

  private makeEffectiveItem(input: {
    key: string
    scope: IWalnutAdminPolicyCenterScope
    value: unknown
    source: IWalnutAdminPolicyCenterEffectiveItem['source']
    version: number
    readFailed: boolean
    updatedAt: string | null
    mode: IModeResolution
    note: string | null
    scopeKeyOverride?: string
  }): IWalnutAdminPolicyCenterEffectiveItem {
    const mode = input.mode
    return {
      key: input.key,
      scope: input.scope,
      value: input.value,
      source: input.source,
      version: input.version,
      readFailed: input.readFailed,
      updatedAt: input.updatedAt,
      valueHash: policyValueHash(input.value),
      mode: mode.effectiveMode,
      configuredMode: mode.configuredMode,
      modeExpiresAt: mode.expiresAt,
      modeExpired: mode.expired,
      note: input.note,
    }
  }

  private resolveModeForItem(
    descriptor: IWalnutAdminPolicyCenterDescriptor,
    scope: Record<string, unknown>,
    modeByScope: ReadonlyMap<string, PolicyModeEntity>,
    now: Date,
  ): IModeResolution {
    const fallback: IModeResolution = {
      configuredMode: 'enforce',
      effectiveMode: 'enforce',
      expiresAt: null,
      expired: false,
      version: 0,
      reason: null,
      updatedAt: null,
    }
    // 安全族 / 不变量恒 enforce：即使库里有历史 observe 行也不生效、不显示为 observe
    if (!isPreviewObservePolicyFamily(descriptor.key)) return fallback

    const scopeKey = canonicalScopeKey(scope)
    const row = modeByScope.get(`${descriptor.key}:${scopeKey}`)
    if (row === undefined) return fallback

    const expiresAt = row.expiresAt
    const expired =
      row.mode === 'observe' && (expiresAt === null || expiresAt.getTime() <= now.getTime())
    const configuredMode: IWalnutAdminPolicyCenterMode =
      row.mode === 'observe' ? 'observe' : 'enforce'
    const effectiveMode: IWalnutAdminPolicyCenterMode =
      configuredMode === 'observe' && !expired ? 'observe' : 'enforce'

    return {
      configuredMode,
      effectiveMode,
      expiresAt: expiresAt?.toISOString() ?? null,
      expired,
      version: row.version,
      reason: row.reason,
      updatedAt: row.updatedAt.toISOString(),
    }
  }

  private forceEnforceMode(mode: IModeResolution): IModeResolution {
    return { ...mode, effectiveMode: 'enforce' }
  }

  // ── 历史 / diff / 回滚 ────────────────────────────────────────────────────
  async listRevisions(
    query: IPolicyCenterRevisionQuery,
    actor?: IPolicyCenterActor,
  ): Promise<IWalnutAdminPolicyRevisionListResponse> {
    if (actor !== undefined) this.assertAdminActor(actor)
    const rawPage = query.page ?? 1
    const rawPageSize = query.pageSize ?? 50
    if (typeof rawPage !== 'number' || !Number.isInteger(rawPage)) {
      throw new WalnutAdminExceptionRequestDataError('page 必须是整数')
    }
    if (typeof rawPageSize !== 'number' || !Number.isInteger(rawPageSize)) {
      throw new WalnutAdminExceptionRequestDataError('pageSize 必须是整数')
    }
    const page = Math.max(1, rawPage)
    const pageSize = Math.min(200, Math.max(1, rawPageSize))
    const from = parseOptionalDate(query.from)
    const to = parseOptionalDate(query.to)
    const actorId = query.actorId !== undefined && query.actorId !== '' ? query.actorId : undefined
    if (actorId !== undefined && !isUuid(actorId)) {
      throw new WalnutAdminExceptionInvalidID()
    }
    const { rows, total } = await this.repo.listRevisions({
      ...(query.policyKey !== undefined && query.policyKey !== ''
        ? { policyKey: query.policyKey }
        : {}),
      ...(query.scopeKey !== undefined && query.scopeKey !== ''
        ? { scopeKey: query.scopeKey }
        : {}),
      ...(query.kind !== undefined && query.kind !== '' ? { kind: query.kind } : {}),
      ...(actorId !== undefined ? { actorId } : {}),
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
      limit: pageSize,
      offset: (page - 1) * pageSize,
    })
    return { data: rows.map((row) => this.toRevisionView(row)), total }
  }

  async getRevision(
    id: string,
    actor?: IPolicyCenterActor,
  ): Promise<IWalnutAdminPolicyRevisionView> {
    if (actor !== undefined) this.assertAdminActor(actor)
    // 非 uuid 直接按查无此条处理：避免把语法非法值送进 PG uuid 比较退化成 50000。
    if (!isUuid(id)) {
      throw new WalnutAdminExceptionDataNotFound()
    }
    const row = await this.repo.findRevisionById(id)
    if (row === null) {
      throw new WalnutAdminExceptionDataNotFound()
    }
    return this.toRevisionView(row)
  }

  private toRevisionView(row: PolicyRevisionEntity): IWalnutAdminPolicyRevisionView {
    return {
      id: row.id,
      kind: row.kind as IWalnutAdminPolicyRevisionView['kind'],
      policyKey: row.policyKey,
      scope: row.scope ?? {},
      before: row.before ?? null,
      after: row.after ?? null,
      actorId: row.actorId,
      actorName: row.actorName,
      reason: row.reason,
      mode: row.mode === 'observe' ? 'observe' : 'enforce',
      effectiveAt: row.effectiveAt.toISOString(),
      expiresAt: row.expiresAt?.toISOString() ?? null,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      diff: computeRevisionDiff(row.before, row.after),
    }
  }

  // ── 策略族值更新 ──────────────────────────────────────────────────────────
  async updateFamilyValue(
    input: IPolicyCenterFamilyUpdateInput,
  ): Promise<IPolicyCenterRevisionViewResult> {
    this.assertAdminActor(input.actor)
    this.assertReason(input.reason)
    const family = POLICY_FAMILY_BY_KEY.get(input.key)
    if (family === undefined) {
      throw new WalnutAdminExceptionRequestDataError(`未知策略族: ${input.key}`)
    }
    if (!family.valueEditable) {
      throw new WalnutAdminExceptionRequestDataError(
        `策略族 ${input.key} 不可通过策略中心更新（只读 / 专用端点）`,
      )
    }
    this.assertExpectedVersion(input.expectedVersion)

    const normalized = normalizeFamilyValue(family, input.value)
    if (!normalized.ok) {
      throw new WalnutAdminExceptionRequestDataError(
        normalized.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; '),
      )
    }
    await this.assertSpecialFamilyRules(input.key, normalized.value, input.em)

    const existing = await this.repo.findPolicyValue(input.key, input.em)
    const currentVersion = existing?.version ?? 0
    if (input.expectedVersion !== currentVersion) {
      throw new WalnutAdminExceptionDataStale(
        `expectedVersion=${input.expectedVersion}, current=${currentVersion}`,
      )
    }
    const beforeValue =
      existing === null
        ? family.descriptor.defaultValue
        : normalizeFamilyValue(family, existing.value).value
    const mode = await this.resolveActiveMode(input.key, {}, input.em)

    const updated = await this.repo.upsertPolicyValue(
      {
        policyKey: input.key,
        value: normalized.value,
        expectedVersion: currentVersion,
        updatedBy: input.actor.userId,
      },
      input.em,
    )
    if (updated === null) {
      throw new WalnutAdminExceptionDataStale(`concurrent update on ${input.key}`)
    }
    await this.repo.deleteLegacyAppSetting(input.key, input.em)

    const now = new Date()
    const revision = await this.repo.appendRevision(
      {
        kind: 'family-value',
        policyKey: input.key,
        scope: {},
        scopeKey: '{}',
        before: { value: beforeValue },
        after: { value: normalized.value },
        actorId: input.actor.userId,
        actorName: actorNameOf(input.actor),
        reason: input.reason.trim(),
        mode: mode.effectiveMode,
        effectiveAt: now,
        expiresAt: null,
        version: updated.version,
      },
      input.em,
    )

    await this.afterFamilyMutation({
      key: input.key,
      beforeValue,
      afterValue: normalized.value,
      version: updated.version,
      revisionId: revision.id,
      actor: input.actor,
      reason: input.reason.trim(),
      mode: mode.effectiveMode,
    })

    const effectiveResponse = await this.getEffective({ key: input.key }, input.em)
    return {
      revision: this.toRevisionView(revision),
      effective: effectiveResponse.items[0],
    }
  }

  /**
   * 内部系统写通道（无登录 actor 的后台写，如 IP 永久黑名单自动封禁）：
   * 与 `updateFamilyValue` 共用 schema 校验 / 专项校验（含 defaultRole）/ CAS / 删除 legacy 行 /
   * append-only revision / 缓存投影 / 角色世代失效；actor 记 null + actorName='system'，
   * 并发 CAS 冲突最多重试 5 次（读-改-写调用方常见竞态）。
   */
  async updateFamilyValueSystem(input: {
    key: string
    value: unknown
    reason: string
    em?: EntityManager
  }): Promise<IPolicyCenterRevisionViewResult> {
    this.assertReason(input.reason)
    const family = POLICY_FAMILY_BY_KEY.get(input.key)
    if (family === undefined) {
      throw new WalnutAdminExceptionRequestDataError(`未知策略族: ${input.key}`)
    }
    if (!family.valueEditable) {
      throw new WalnutAdminExceptionRequestDataError(
        `策略族 ${input.key} 不可通过策略中心更新（只读 / 专用端点）`,
      )
    }
    const normalized = normalizeFamilyValue(family, input.value)
    if (!normalized.ok) {
      throw new WalnutAdminExceptionRequestDataError(
        normalized.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; '),
      )
    }
    await this.assertSpecialFamilyRules(input.key, normalized.value, input.em)

    const systemActor: IPolicyCenterActor = {
      userId: 'system',
      userName: 'system',
      realm: 'admin',
    }
    const reason = input.reason.trim()

    for (let attempt = 0; attempt < 5; attempt++) {
      const existing = await this.repo.findPolicyValue(input.key, input.em)
      const currentVersion = existing?.version ?? 0
      const beforeValue =
        existing === null
          ? family.descriptor.defaultValue
          : normalizeFamilyValue(family, existing.value).value
      const mode = await this.resolveActiveMode(input.key, {}, input.em)

      const updated = await this.repo.upsertPolicyValue(
        {
          policyKey: input.key,
          value: normalized.value,
          expectedVersion: currentVersion,
          updatedBy: null,
        },
        input.em,
      )
      if (updated === null) continue

      await this.repo.deleteLegacyAppSetting(input.key, input.em)
      const revision = await this.repo.appendRevision(
        {
          kind: 'family-value',
          policyKey: input.key,
          scope: {},
          scopeKey: '{}',
          before: { value: beforeValue },
          after: { value: normalized.value },
          actorId: null,
          actorName: 'system',
          reason,
          mode: mode.effectiveMode,
          effectiveAt: new Date(),
          expiresAt: null,
          version: updated.version,
        },
        input.em,
      )
      await this.afterFamilyMutation({
        key: input.key,
        beforeValue,
        afterValue: normalized.value,
        version: updated.version,
        revisionId: revision.id,
        actor: systemActor,
        reason,
        mode: mode.effectiveMode,
      })
      const effectiveResponse = await this.getEffective({ key: input.key }, input.em)
      return {
        revision: this.toRevisionView(revision),
        effective: effectiveResponse.items[0],
      }
    }

    throw new WalnutAdminExceptionDataStale(`concurrent update on ${input.key} after retries`)
  }

  private async afterFamilyMutation(input: {
    key: string
    beforeValue: unknown
    afterValue: unknown
    version: number
    revisionId: string
    actor: IPolicyCenterActor
    reason: string
    mode: IWalnutAdminPolicyCenterMode
  }): Promise<void> {
    this.invalidateRuntimeCache(input.key)
    await runAfterCommit(async () => {
      await this.refreshAppSettingsProjection(input.key)
      // 跨实例运行期缓存 / client-policy 缓存失效（本地已在写前清）
      this.eventBus?.emit('auth.policy.changed', { key: input.key })
      await this.emitPolicyAudit({
        action: 'family-value-update',
        policyKey: input.key,
        version: input.version,
        mode: input.mode,
        revisionId: input.revisionId,
        actor: input.actor,
        reason: input.reason,
        before: input.beforeValue,
        after: input.afterValue,
      })
      if (input.key === WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE) {
        await this.dataScopeService?.bumpEpoch()
        await this.cacheAuthzService?.invalidateAllAuthzSnapshots()
      }
    })
  }

  private async writeAppSettingsProjection(updates: Record<string, string>): Promise<void> {
    const cacheService = this.cacheAppSettingsService as AppTechCacheAppSettingsService & {
      mergeAppSettings?: (
        entries: Record<string, string>,
        opt: { t: IWalnutAdminConstAppCacheType },
      ) => Promise<void>
    }
    if (typeof cacheService.mergeAppSettings === 'function') {
      await cacheService.mergeAppSettings(updates, { t: WalnutAdminConstAppCacheType.BUILT_IN })
      return
    }
    // 测试 / 最小上下文（未注入原子合并能力）：串行读-合并-写，仍只动本次 key
    await this.runSerializedSettingProjection(async () => {
      const current = await this.cacheAppSettingsService.getAppSettings()
      const merged =
        current !== null &&
        current !== undefined &&
        typeof current === 'object' &&
        !Array.isArray(current)
          ? { ...(current as Record<string, string>), ...updates }
          : updates
      await this.cacheAppSettingsService.setAppSettings(merged, {
        t: WalnutAdminConstAppCacheType.BUILT_IN,
      })
    })
  }

  /**
   * 重试耗尽 / 投影锁获取失败：绝不把旧的宽松值留在缓存 / 本地 memo 里 ——
   * 立即 fail-closed overlay + 失效广播 + 尽力直接写回 failClosed。
   */
  private async applyFailClosedSettingProjection(key: string, failClosed: unknown): Promise<void> {
    const cache = this.cacheAppSettingsService as AppTechCacheAppSettingsService & {
      applyFailClosedProjection?: (key: string, value: unknown) => Promise<boolean>
    }
    if (typeof cache.applyFailClosedProjection === 'function') {
      try {
        await cache.applyFailClosedProjection(key, failClosed)
      } catch (error) {
        this.logger.error(
          `[PolicyCenter] failed to apply fail-closed overlay for ${key}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
      return
    }
    const cacheWithInvalidate = this.cacheAppSettingsService as AppTechCacheAppSettingsService & {
      invalidateMemoForExternalCacheRemoval?: () => void
    }
    if (typeof cacheWithInvalidate.invalidateMemoForExternalCacheRemoval === 'function') {
      cacheWithInvalidate.invalidateMemoForExternalCacheRemoval()
    }
    this.eventBus?.emit('app.setting.changed', {
      keys: [key],
      failClosed: { [key]: failClosed },
    } as never)
  }

  private async refreshSingleSettingProjection(
    key: string,
    options: { suppressRetrySchedule?: boolean } = {},
  ): Promise<boolean> {
    const family = POLICY_FAMILY_BY_KEY.get(key)
    const failClosed = family?.failClosedValue ?? null
    let projected = false
    try {
      projected = await this.withSettingsProjectionLock(async () => {
        let value: unknown = failClosed
        try {
          const effective = await this.getEffective({ key, includeClientPolicy: false })
          const item = effective.items.find((entry) => entry.key === key)
          if (item !== undefined && item.value !== undefined) value = item.value
        } catch (error) {
          this.logger.error(
            `[PolicyCenter] failed to read effective value for ${key}; projecting failClosedValue: ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
          value = failClosed
        }

        let lastError: unknown = null
        const attempts = [value, value, value]
        if (failClosed !== value) attempts.push(failClosed)

        for (const [index, attemptValue] of attempts.entries()) {
          try {
            await this.writeAppSettingsProjection({ [key]: JSON.stringify(attemptValue) })
            if (index > 0) {
              this.logger.warn(
                `[PolicyCenter] APP:SETTING projection for ${key} recovered on attempt ${index + 1}`,
              )
            }
            this.clearProjectionRetry(key)
            return true
          } catch (error) {
            lastError = error
            this.logger.warn(
              `[PolicyCenter] APP:SETTING projection attempt ${index + 1} failed for ${key}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            )
          }
        }

        this.logger.error(
          `[PolicyCenter] failed to refresh APP:SETTING projection for ${key} after retries: ${
            lastError instanceof Error ? lastError.message : String(lastError)
          }`,
        )

        await this.applyFailClosedSettingProjection(key, failClosed)
        return false
      })
    } catch (error) {
      // 投影锁获取超时等异常也不能让旧宽松缓存继续生效
      this.logger.error(
        `[PolicyCenter] failed to project ${key} (lock/run error); applying failClosedValue: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      await this.applyFailClosedSettingProjection(key, failClosed)
      projected = false
    }

    if (!projected && options.suppressRetrySchedule !== true) {
      this.scheduleProjectionRetry(key, 0)
    }
    return projected
  }

  private async refreshAppSettingsProjection(key?: string): Promise<void> {
    if (key !== undefined) {
      // 非迁移策略族不属于 APP:SETTING 投影面（不触发全表读取 / client-policy 矩阵）
      if (!MIGRATED_APP_SETTING_POLICY_KEY_SET.has(key)) return
      await this.refreshSingleSettingProjection(key)
      return
    }

    await this.withSettingsProjectionLock(async () => {
      try {
        const legacy = await this.repo.listLegacyAppSettings()
        // 与启动期 AppSettingRepositoryService.extractAppSettingIntoCache 同口径：
        // 迁移键投影 Policy Center 有效值（权威行 > descriptor 默认值；读失败/非法值落
        // failClosedValue），保证刷新后仍包含所有迁移键、不把默认值丢回 undefined。
        const effective = await this.getEffective({ includeClientPolicy: false })
        const merged: Record<string, string> = {}
        for (const row of legacy) {
          // 迁移键以 Policy Center 为唯一真源：忽略旧 app_setting 行，只投影通用设置
          if (MIGRATED_APP_SETTING_POLICY_KEY_SET.has(row.settingKey)) continue
          merged[row.settingKey] = row.settingValue
        }
        // 非迁移策略族（client-policy / 静态矩阵等）不属于 APP:SETTING 投影面
        for (const item of effective.items) {
          if (!MIGRATED_APP_SETTING_POLICY_KEY_SET.has(item.key)) continue
          merged[item.key] = JSON.stringify(item.value)
        }
        await this.writeAppSettingsProjection(merged)
      } catch (error) {
        this.logger.error(
          `[PolicyCenter] failed to refresh APP:SETTING projection: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    })
  }

  // ── 模式（observe / enforce）──────────────────────────────────────────────
  async updateMode(input: IPolicyCenterModeUpdateInput): Promise<IPolicyCenterRevisionViewResult> {
    this.assertAdminActor(input.actor)
    this.assertReason(input.reason)
    this.assertExpectedVersion(input.expectedVersion)
    if (input.mode !== 'enforce' && input.mode !== 'observe') {
      throw new WalnutAdminExceptionRequestDataError('mode 必须是 enforce / observe')
    }
    const descriptor = POLICY_FAMILY_BY_KEY.get(input.policyKey)?.descriptor
    if (descriptor === undefined) {
      throw new WalnutAdminExceptionRequestDataError(`未知策略族: ${input.policyKey}`)
    }
    if (input.mode === 'observe' && !isPreviewObservePolicyFamily(input.policyKey)) {
      throw new WalnutAdminExceptionRequestDataError(
        `策略 ${input.policyKey}（${descriptor.boundaryClass} / ${descriptor.observeStrategy}）不允许 observe 模式（安全拒绝路径与不变量恒 enforce）`,
      )
    }
    const scope = this.validateModeScope(descriptor, input.scope)
    const expiresAt = this.resolveModeExpiry(input.mode, input.expiresAt)

    const scopeKey = canonicalScopeKey(scope)
    const existing = await this.repo.findPolicyMode(input.policyKey, scopeKey, input.em)
    const currentVersion = existing?.version ?? 0
    if (input.expectedVersion !== currentVersion) {
      throw new WalnutAdminExceptionDataStale(
        `expectedVersion=${input.expectedVersion}, current=${currentVersion}`,
      )
    }
    const before = {
      mode: existing?.mode ?? 'enforce',
      expiresAt: existing?.expiresAt?.toISOString() ?? null,
    }
    const updated = await this.repo.upsertPolicyMode(
      {
        policyKey: input.policyKey,
        scopeKey,
        scope,
        mode: input.mode,
        reason: input.reason.trim(),
        expiresAt,
        expectedVersion: currentVersion,
        updatedBy: input.actor.userId,
      },
      input.em,
    )
    if (updated === null) {
      throw new WalnutAdminExceptionDataStale(`concurrent mode update on ${input.policyKey}`)
    }

    const revision = await this.repo.appendRevision(
      {
        kind: 'mode',
        policyKey: input.policyKey,
        scope,
        scopeKey,
        before,
        after: { mode: input.mode, expiresAt: expiresAt?.toISOString() ?? null },
        actorId: input.actor.userId,
        actorName: actorNameOf(input.actor),
        reason: input.reason.trim(),
        mode: input.mode,
        effectiveAt: new Date(),
        expiresAt,
        version: updated.version,
      },
      input.em,
    )

    this.invalidateRuntimeCache(input.policyKey)
    await runAfterCommit(async () => {
      this.eventBus?.emit('auth.policy.changed', { key: input.policyKey })
      await this.emitPolicyAudit({
        action: 'mode-update',
        policyKey: input.policyKey,
        version: updated.version,
        mode: input.mode,
        revisionId: revision.id,
        actor: input.actor,
        reason: input.reason,
        before,
        after: { mode: input.mode, expiresAt: expiresAt?.toISOString() ?? null },
      })
    })

    return {
      revision: this.toRevisionView(revision),
      mode: this.toModeView(updated),
    }
  }

  private validateModeScope(
    descriptor: IWalnutAdminPolicyCenterDescriptor,
    scopeInput: IWalnutAdminPolicyCenterScope | undefined,
  ): Record<string, unknown> {
    if (descriptor.key === POLICY_CLIENT_KEY) {
      if (
        scopeInput === undefined ||
        !isWalnutAdminRealm(scopeInput.realm) ||
        !isWalnutAdminClientType(scopeInput.clientType)
      ) {
        throw new WalnutAdminExceptionRequestDataError(
          'auth.client-policy 的 mode scope 必须包含合法 realm + clientType',
        )
      }
      return { realm: scopeInput.realm, clientType: scopeInput.clientType }
    }
    if (scopeInput !== undefined && Object.keys(scopeInput).length > 0) {
      throw new WalnutAdminExceptionRequestDataError(
        `策略 ${descriptor.key} 仅支持 global 作用域（scope 必须为空）`,
      )
    }
    return {}
  }

  private resolveModeExpiry(
    mode: IWalnutAdminPolicyCenterMode,
    expiresAtInput: string | null | undefined,
  ): Date | null {
    if (mode === 'enforce') return null
    if (expiresAtInput === null || expiresAtInput === undefined || expiresAtInput.trim() === '') {
      throw new WalnutAdminExceptionRequestDataError('observe 模式必须提供 expiresAt')
    }
    const parsed = new Date(expiresAtInput)
    if (Number.isNaN(parsed.getTime())) {
      throw new WalnutAdminExceptionRequestDataError('expiresAt 不是合法 ISO 时间')
    }
    if (parsed.getTime() <= Date.now()) {
      throw new WalnutAdminExceptionRequestDataError('expiresAt 必须晚于当前时间')
    }
    return parsed
  }

  private toModeView(row: PolicyModeEntity): IWalnutAdminPolicyModeView {
    const now = Date.now()
    const expired =
      row.mode === 'observe' && (row.expiresAt === null || row.expiresAt.getTime() <= now)
    const configuredMode: IWalnutAdminPolicyCenterMode =
      row.mode === 'observe' ? 'observe' : 'enforce'
    return {
      policyKey: row.policyKey,
      scope: row.scope ?? {},
      configuredMode,
      effectiveMode: configuredMode === 'observe' && !expired ? 'observe' : 'enforce',
      expiresAt: row.expiresAt?.toISOString() ?? null,
      expired,
      version: row.version,
      reason: row.reason,
      updatedAt: row.updatedAt.toISOString(),
    }
  }

  private async resolveActiveMode(
    policyKey: string,
    scope: Record<string, unknown>,
    em?: EntityManager,
  ): Promise<IModeResolution> {
    const descriptor = POLICY_FAMILY_BY_KEY.get(policyKey)?.descriptor
    const fallback: IModeResolution = {
      configuredMode: 'enforce',
      effectiveMode: 'enforce',
      expiresAt: null,
      expired: false,
      version: 0,
      reason: null,
      updatedAt: null,
    }
    if (descriptor === undefined || !isPreviewObservePolicyFamily(policyKey)) return fallback
    try {
      const row = await this.repo.findPolicyMode(policyKey, canonicalScopeKey(scope), em)
      if (row === null) return fallback
      return this.resolveModeRow(row)
    } catch {
      return fallback
    }
  }

  private resolveModeRow(row: PolicyModeEntity): IModeResolution {
    const now = Date.now()
    const expired =
      row.mode === 'observe' && (row.expiresAt === null || row.expiresAt.getTime() <= now)
    const configuredMode: IWalnutAdminPolicyCenterMode =
      row.mode === 'observe' ? 'observe' : 'enforce'
    return {
      configuredMode,
      effectiveMode: configuredMode === 'observe' && !expired ? 'observe' : 'enforce',
      expiresAt: row.expiresAt?.toISOString() ?? null,
      expired,
      version: row.version,
      reason: row.reason,
      updatedAt: row.updatedAt.toISOString(),
    }
  }

  // ── 回滚 ──────────────────────────────────────────────────────────────────
  async rollback(input: IPolicyCenterRollbackInput): Promise<IPolicyCenterRevisionViewResult> {
    this.assertAdminActor(input.actor)
    this.assertReason(input.reason)
    this.assertExpectedVersion(input.expectedVersion)
    if (!isUuid(input.revisionId)) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    const revision = await this.repo.findRevisionById(input.revisionId, input.em)
    if (revision === null) {
      throw new WalnutAdminExceptionDataNotFound()
    }
    const target = input.target ?? 'before'
    const targetState = target === 'before' ? revision.before : revision.after
    if (targetState === null || targetState === undefined) {
      throw new WalnutAdminExceptionRequestDataError(
        `revision ${revision.id} 缺少 ${target} 状态，无法回滚`,
      )
    }

    if (revision.kind === 'client-policy') {
      return this.rollbackClientPolicy(revision, targetState, input)
    }
    if (revision.kind === 'mode') {
      return this.rollbackMode(revision, targetState, input)
    }
    return this.rollbackFamilyValue(revision, targetState, input)
  }

  private async rollbackClientPolicy(
    revision: PolicyRevisionEntity,
    targetState: unknown,
    input: IPolicyCenterRollbackInput,
  ): Promise<IPolicyCenterRevisionViewResult> {
    if (!isPlainObject(targetState)) {
      throw new WalnutAdminExceptionRequestDataError('client-policy revision 目标状态非法')
    }
    const realm = revision.scope.realm
    const clientType = revision.scope.clientType
    if (!isWalnutAdminRealm(realm) || !isWalnutAdminClientType(clientType)) {
      throw new WalnutAdminExceptionRequestDataError('client-policy revision scope 非法')
    }
    const current = await this.clientPolicyAdminService.read(realm, clientType, input.actor)
    if (current.version !== input.expectedVersion) {
      throw new WalnutAdminExceptionDataStale(
        `expectedVersion=${input.expectedVersion}, current=${current.version}`,
      )
    }
    const targetPolicy = (targetState.policy ?? targetState) as Record<string, unknown>
    const configPayload: Record<string, unknown> = {}
    for (const field of CLIENT_POLICY_DIFF_FIELDS) {
      if (!Object.hasOwn(targetPolicy, field)) continue
      const targetValue = targetPolicy[field]
      const currentValue = (current as unknown as Record<string, unknown>)[field]
      if (canonicalPolicyJson(targetValue) !== canonicalPolicyJson(currentValue)) {
        configPayload[field] = targetValue
      }
    }
    const targetStatus =
      typeof targetPolicy.status === 'boolean' ? targetPolicy.status : current.status
    let expectedVersion = input.expectedVersion
    let latestRevisionId: string | null = null

    if (targetStatus !== current.status) {
      const statusResult = await this.clientPolicyAdminService.updateStatus(
        realm,
        clientType,
        targetStatus,
        expectedVersion,
        input.reason.trim(),
        input.actor as unknown as IWalnutAdminAccessTokenPayload,
        input.em,
      )
      expectedVersion = statusResult.version
      latestRevisionId = await this.findLatestClientRevisionId(realm, clientType, input.em)
    }
    if (Object.keys(configPayload).length > 0) {
      const updateResult = await this.clientPolicyAdminService.update(
        realm,
        clientType,
        configPayload,
        expectedVersion,
        input.reason.trim(),
        input.actor as unknown as IWalnutAdminAccessTokenPayload,
        input.em,
      )
      expectedVersion = updateResult.version
      latestRevisionId = await this.findLatestClientRevisionId(realm, clientType, input.em)
    }
    if (latestRevisionId === null) {
      throw new WalnutAdminExceptionRequestDataError('回滚目标状态与当前状态一致，无需回滚')
    }
    const newRevision = await this.repo.findRevisionById(latestRevisionId, input.em)
    if (newRevision === null) throw new WalnutAdminExceptionDataNotFound()
    const effective = await this.getEffective(
      { key: POLICY_CLIENT_KEY, realm, clientType },
      input.em,
    )
    return {
      revision: this.toRevisionView(newRevision),
      effective: effective.items[0],
    }
  }

  private async findLatestClientRevisionId(
    realm: string,
    clientType: string,
    em?: EntityManager,
  ): Promise<string | null> {
    const { rows } = await this.repo.listRevisions(
      {
        policyKey: POLICY_CLIENT_KEY,
        scopeKey: canonicalScopeKey({ realm: realm as never, clientType: clientType as never }),
        kind: 'client-policy',
        limit: 1,
        offset: 0,
      },
      em,
    )
    return rows[0]?.id ?? null
  }

  private async rollbackMode(
    revision: PolicyRevisionEntity,
    targetState: unknown,
    input: IPolicyCenterRollbackInput,
  ): Promise<IPolicyCenterRevisionViewResult> {
    if (!isPlainObject(targetState)) {
      throw new WalnutAdminExceptionRequestDataError('mode revision 目标状态非法')
    }
    const mode = targetState.mode
    const expiresAtRaw = targetState.expiresAt
    if (mode !== 'enforce' && mode !== 'observe') {
      throw new WalnutAdminExceptionRequestDataError('mode revision 目标 mode 非法')
    }
    const descriptor = POLICY_FAMILY_BY_KEY.get(revision.policyKey)?.descriptor
    if (descriptor === undefined || !isPreviewObservePolicyFamily(revision.policyKey)) {
      throw new WalnutAdminExceptionRequestDataError(
        `策略 ${revision.policyKey} 不允许 observe / mode 回滚（恒 enforce）`,
      )
    }
    return this.updateMode({
      policyKey: revision.policyKey,
      scope: revision.scope,
      mode,
      expiresAt: typeof expiresAtRaw === 'string' ? expiresAtRaw : null,
      reason: input.reason,
      expectedVersion: input.expectedVersion,
      actor: input.actor,
      em: input.em,
    })
  }

  private async rollbackFamilyValue(
    revision: PolicyRevisionEntity,
    targetState: unknown,
    input: IPolicyCenterRollbackInput,
  ): Promise<IPolicyCenterRevisionViewResult> {
    const family = POLICY_FAMILY_BY_KEY.get(revision.policyKey)
    if (family === undefined) {
      throw new WalnutAdminExceptionRequestDataError(`未知策略族: ${revision.policyKey}`)
    }
    const targetValue =
      isPlainObject(targetState) && Object.hasOwn(targetState, 'value')
        ? targetState.value
        : targetState
    const normalized = normalizeFamilyValue(family, targetValue)
    if (!normalized.ok) {
      throw new WalnutAdminExceptionRequestDataError(
        normalized.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; '),
      )
    }
    return this.updateFamilyValue({
      key: revision.policyKey,
      value: normalized.value,
      expectedVersion: input.expectedVersion,
      reason: input.reason,
      actor: input.actor,
      em: input.em,
    })
  }

  // ── 限时例外视图 ──────────────────────────────────────────────────────────
  listExceptions(now: Date = new Date()): IWalnutAdminPolicyExceptionResponse {
    const overrides = WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES
    const items: IWalnutAdminPolicyExceptionItem[] = overrides.map((entry, index) => {
      const active = isWalnutAdminAuthAdmissionOverrideActive(entry, now)
      return {
        kind: 'auth-admission-override',
        id: `${entry.method} ${entry.path} [${entry.clientTypes.join(',')}] #${index}`,
        owner: entry.owner,
        reason: entry.reason,
        expiresAt: entry.expiresAt,
        active,
        expired: !active,
        details: {
          method: entry.method,
          path: entry.path,
          clientTypes: [...entry.clientTypes],
          realmAny: entry.realmAny,
          nativeCapExempt: entry.nativeCapExempt,
          allowWithoutVerifiedDevice: entry.allowWithoutVerifiedDevice,
          adminNativeOnly: entry.adminNativeOnly ?? false,
          requiresSignAndMfa: entry.requiresSignAndMfa ?? false,
          requiresPolicyRequireCapOff: entry.requiresPolicyRequireCapOff ?? true,
        },
      }
    })
    return {
      items,
      expiredCount: items.filter((item) => item.expired).length,
      activeCount: items.filter((item) => item.active).length,
    }
  }

  // ── simulate / dry-run ────────────────────────────────────────────────────
  async simulate(
    input: IPolicyCenterSimulateInput,
    actor?: IPolicyCenterActor,
  ): Promise<IWalnutAdminPolicySimulationResponse> {
    if (actor !== undefined) this.assertAdminActor(actor)
    const basePolicies = new Map<string, IResolvedPolicySnapshot>()
    const draftPolicies = new Map<string, IResolvedPolicySnapshot>()
    const validationErrors: string[] = []
    const arrayInput = (value: unknown, label: string): unknown[] => {
      if (value === undefined) return []
      if (!Array.isArray(value)) {
        validationErrors.push(`${label} 必须是数组`)
        return []
      }
      return value
    }
    const assertPlainItems = (items: unknown[], label: string): void => {
      if (items.some((item) => !isPlainObject(item))) {
        validationErrors.push(`${label} 项必须是对象`)
      }
    }
    const clientPolicyInputs = arrayInput(input.clientPolicies, 'clientPolicies')
    const appSettingInputs = arrayInput(input.appSettings, 'appSettings')
    const loginEntryInputs = arrayInput(input.loginEntries, 'loginEntries')
    const registrationInputs = arrayInput(input.registrations, 'registrations')
    const obligationInputs = arrayInput(input.obligations, 'obligations')
    const mfaInputs = arrayInput(input.mfa, 'mfa')
    const qrInputs = arrayInput(input.qrConfirmations, 'qrConfirmations')
    assertPlainItems(clientPolicyInputs, 'clientPolicies')
    assertPlainItems(appSettingInputs, 'appSettings')
    assertPlainItems(loginEntryInputs, 'loginEntries')
    assertPlainItems(registrationInputs, 'registrations')
    assertPlainItems(obligationInputs, 'obligations')
    assertPlainItems(mfaInputs, 'mfa')
    assertPlainItems(qrInputs, 'qrConfirmations')

    // 嵌套字段类型校验：畸形输入返回受控 40099，而不是在 id / resolver 处抛 TypeError 变 50000。
    const assertStringField = (
      items: unknown[],
      label: string,
      field: string,
      optional = false,
    ): void => {
      for (const item of items) {
        if (!isPlainObject(item)) continue
        const value = item[field]
        if (optional && (value === undefined || value === null)) continue
        if (typeof value !== 'string') {
          validationErrors.push(`${label}.${field} 必须是字符串`)
        }
      }
    }
    const assertBooleanField = (items: unknown[], label: string, field: string): void => {
      for (const item of items) {
        if (!isPlainObject(item)) continue
        if (typeof item[field] !== 'boolean') {
          validationErrors.push(`${label}.${field} 必须是布尔值`)
        }
      }
    }
    for (const [inputs, label] of [
      [loginEntryInputs, 'loginEntries'],
      [registrationInputs, 'registrations'],
    ] as const) {
      assertStringField(inputs, label, 'clientType')
    }
    assertStringField(loginEntryInputs, 'loginEntries', 'realm')
    assertStringField(loginEntryInputs, 'loginEntries', 'channel')
    assertStringField(registrationInputs, 'registrations', 'channel')
    assertBooleanField(registrationInputs, 'registrations', 'newUserSignup')
    assertStringField(obligationInputs, 'obligations', 'realm')
    assertStringField(obligationInputs, 'obligations', 'clientType')
    for (const item of obligationInputs) {
      if (!isPlainObject(item)) continue
      if (item.occurrence !== 'cap' && item.occurrence !== 'sign' && item.occurrence !== 'device') {
        validationErrors.push('obligations.occurrence 必须是 cap / sign / device 之一')
      }
    }
    assertStringField(mfaInputs, 'mfa', 'realm')
    assertStringField(mfaInputs, 'mfa', 'clientType')
    for (const item of mfaInputs) {
      if (!isPlainObject(item)) continue
      const roleNames = item.effectiveRoleNames
      if (
        roleNames !== null &&
        (!Array.isArray(roleNames) || roleNames.some((name) => typeof name !== 'string'))
      ) {
        validationErrors.push('mfa.effectiveRoleNames 必须是字符串数组或 null')
      }
    }
    for (const item of qrInputs) {
      if (!isPlainObject(item)) continue
      if (item.targetRealm !== null && typeof item.targetRealm !== 'string') {
        validationErrors.push('qrConfirmations.targetRealm 必须是字符串或 null')
      }
      if (
        !Array.isArray(item.allowedRealms) ||
        item.allowedRealms.some((realm) => typeof realm !== 'string')
      ) {
        validationErrors.push('qrConfirmations.allowedRealms 必须是字符串数组')
      }
    }
    assertStringField(qrInputs, 'qrConfirmations', 'confirmerRealm')
    assertStringField(qrInputs, 'qrConfirmations', 'confirmerClientType')

    // 1) 读取基线 client-policy：读失败时不能用默认策略冒充 baseline（fail-closed），
    //    收集不可信 scope 后统一受控 50301 拒绝 simulate。
    const unreadableBaseScopes: string[] = []
    for (const pair of CLIENT_POLICY_REALM_CLIENT_PAIRS) {
      const mapKey = `${pair.realm}:${pair.clientType}`
      try {
        const { resolved, readFailed } = await this.clientPolicyService.resolveWithSourcesMeta(
          pair.realm,
          pair.clientType,
        )
        if (readFailed) {
          unreadableBaseScopes.push(mapKey)
          basePolicies.set(mapKey, {
            policy: null,
            readFailed: true,
            version: 0,
          })
          draftPolicies.set(mapKey, basePolicies.get(mapKey)!)
          continue
        }
        basePolicies.set(mapKey, {
          policy: toPolicySnapshot(resolved.policy),
          readFailed: false,
          version: resolved.version,
        })
      } catch {
        unreadableBaseScopes.push(mapKey)
        basePolicies.set(mapKey, {
          policy: null,
          readFailed: true,
          version: 0,
        })
      }
      draftPolicies.set(mapKey, basePolicies.get(mapKey)!)
    }
    if (unreadableBaseScopes.length > 0) {
      this.logger.error(
        `[PolicyCenter] simulate refused: client policy baseline read failed for ${unreadableBaseScopes.join(', ')} (fail-closed)`,
      )
      throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
    }

    // 2) 校验 + 应用 draft client policies
    for (const rawDraft of clientPolicyInputs) {
      if (!isPlainObject(rawDraft)) continue
      const realm = rawDraft.realm
      const clientType = rawDraft.clientType
      if (
        typeof realm !== 'string' ||
        typeof clientType !== 'string' ||
        !isWalnutAdminRealm(realm) ||
        !isWalnutAdminClientType(clientType)
      ) {
        validationErrors.push(`invalid client policy scope: ${String(realm)}/${String(clientType)}`)
        continue
      }
      if (rawDraft.patch !== undefined && !isPlainObject(rawDraft.patch)) {
        validationErrors.push(`${realm}:${clientType}.patch 必须是对象`)
        continue
      }
      const mapKey = `${realm}:${clientType}`
      const base = basePolicies.get(mapKey)
      if (base === undefined || base.policy === null) continue
      // 基线读取成功后才走到这里；二次读取仍带 meta，避免瞬时读失败把默认策略当成 draft 基底。
      const { resolved: baseResolved, readFailed: baseReadFailed } =
        await this.clientPolicyService.resolveWithSourcesMeta(realm, clientType)
      if (baseReadFailed) {
        this.logger.error(
          `[PolicyCenter] simulate refused: client policy draft baseline read failed for ${mapKey} (fail-closed)`,
        )
        throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
      }
      const inherited = this.clientPolicyService.resolveInheritedPolicy(realm, clientType)
      const candidate: Record<string, unknown> = { ...baseResolved.policy }
      for (const [field, value] of Object.entries(rawDraft.patch ?? {})) {
        if (field === 'status') {
          if (typeof value !== 'boolean') {
            validationErrors.push(`${mapKey}.status 必须是布尔值`)
            continue
          }
          candidate.status = value
          continue
        }
        if (!(CLIENT_POLICY_CONFIG_FIELDS as readonly string[]).includes(field)) {
          validationErrors.push(`${mapKey}.${field} 不是可模拟的端策略字段`)
          continue
        }
        if (value === null) {
          candidate[field] = (inherited as unknown as Record<string, unknown>)[field]
          continue
        }
        const fieldIssues = validateClientPolicyField(field, value)
        if (fieldIssues.length > 0) {
          validationErrors.push(...fieldIssues.map((issue) => `${mapKey}.${issue}`))
          continue
        }
        candidate[field] = value
      }
      const candidatePolicy = candidate as unknown as Parameters<
        typeof validateClientPolicyCandidate
      >[0]
      const crossIssues = validateClientPolicyCandidate(candidatePolicy)
      if (crossIssues.length > 0) {
        validationErrors.push(
          ...crossIssues.map((issue) => `${mapKey}.${issue.field}: ${issue.message}`),
        )
        continue
      }
      draftPolicies.set(mapKey, {
        policy: toPolicySnapshot(candidatePolicy),
        readFailed: false,
        version: Math.max(1, baseResolved.version),
      })
    }

    // 3) 校验 + 应用 draft app settings
    const effectiveBefore = await this.getEffective({})
    if (effectiveBefore.readFailed) {
      // 策略值 / 模式表读失败时 getEffective 返回的是 failClosedValue 兜底；dry-run 把
      // 兜底值当 baseline 会得出误导性的 before/after，同样 fail-closed 拒绝。
      this.logger.error(
        '[PolicyCenter] simulate refused: effective baseline read failed (fail-closed)',
      )
      throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
    }
    const effectiveByKey = new Map(effectiveBefore.items.map((item) => [item.key, item]))
    const draftAppSettings = new Map<string, unknown>()
    for (const rawDraft of appSettingInputs) {
      if (!isPlainObject(rawDraft)) continue
      const key = rawDraft.key
      if (typeof key !== 'string' || key.trim() === '') {
        validationErrors.push('appSettings.key 必须是非空字符串')
        continue
      }
      const family = POLICY_FAMILY_BY_KEY.get(key)
      if (family === undefined) {
        validationErrors.push(`未知策略族: ${key}`)
        continue
      }
      if (!family.valueEditable) {
        validationErrors.push(`策略族 ${key} 不可编辑，不能参与 simulate draft`)
        continue
      }
      const normalized = normalizeFamilyValue(family, rawDraft.value)
      if (!normalized.ok) {
        validationErrors.push(
          ...normalized.issues.map((issue) => `${issue.path}: ${issue.message}`),
        )
        continue
      }
      draftAppSettings.set(key, normalized.value)
    }

    if (validationErrors.length > 0) {
      throw new WalnutAdminExceptionRequestDataError(validationErrors.join('; '))
    }

    const samples: IWalnutAdminPolicySimulationSample[] = []
    const matrixEnabled = input.matrix !== false
    const policyInputOf = (
      map: Map<string, IResolvedPolicySnapshot>,
      realm: string,
      clientType: string,
    ) => {
      const entry = map.get(`${realm}:${clientType}`)
      if (entry === undefined) return null
      return entry.policy === null
        ? { policy: null, readFailed: true }
        : { policy: entry.policy, readFailed: entry.readFailed }
    }
    const versionOf = (
      map: Map<string, IResolvedPolicySnapshot>,
      realm: string,
      clientType: string,
    ) => {
      const entry = map.get(`${realm}:${clientType}`)
      return entry === undefined
        ? null
        : `${entry.policy === null ? 'read-failed' : 'client-policy'}:${entry.version}`
    }

    // client-policy 矩阵
    if (matrixEnabled || loginEntryInputs.length > 0) {
      const loginSamples =
        input.loginEntries !== undefined
          ? (loginEntryInputs as ISimulateLoginSample[])
          : matrixEnabled
            ? CLIENT_POLICY_REALM_CLIENT_PAIRS.flatMap((pair) =>
                Object.values(LoginChannel).map((channel) => ({
                  realm: pair.realm,
                  clientType: pair.clientType,
                  channel,
                })),
              )
            : []
      for (const sample of loginSamples) {
        if (
          !isWalnutAdminRealm(sample.realm) ||
          !isWalnutAdminClientType(sample.clientType) ||
          !isWalnutAdminLoginChannel(sample.channel)
        ) {
          samples.push({
            id: `login:${sample.realm}:${sample.clientType}:${sample.channel}`,
            kind: 'login-entry',
            input: { ...sample },
            before: { allow: false, reason: 'invalid_input' },
            after: { allow: false, reason: 'invalid_input' },
            changed: false,
            policyKey: POLICY_CLIENT_KEY,
            policyVersion: null,
            mode: null,
          })
          continue
        }
        const before = resolveLoginEntry({
          realm: sample.realm,
          clientType: sample.clientType,
          channel: sample.channel,
          policy: policyInputOf(basePolicies, sample.realm, sample.clientType),
        })
        const after = resolveLoginEntry({
          realm: sample.realm,
          clientType: sample.clientType,
          channel: sample.channel,
          policy: policyInputOf(draftPolicies, sample.realm, sample.clientType),
        })
        samples.push({
          id: `login:${sample.realm}:${sample.clientType}:${sample.channel}`,
          kind: 'login-entry',
          input: { ...sample },
          before,
          after,
          changed: canonicalPolicyJson(before) !== canonicalPolicyJson(after),
          policyKey: POLICY_CLIENT_KEY,
          policyVersion: versionOf(draftPolicies, sample.realm, sample.clientType),
          mode: null,
        })
      }
    }

    if (matrixEnabled || registrationInputs.length > 0) {
      const regSamples =
        input.registrations !== undefined
          ? (registrationInputs as ISimulateRegistrationSample[])
          : matrixEnabled
            ? ClientTypeList.flatMap((clientType) =>
                Object.values(LoginChannel).map((channel) => ({
                  channel,
                  clientType,
                  newUserSignup: true,
                })),
              )
            : []
      for (const sample of regSamples) {
        const before = resolveRegistration({
          channel: sample.channel as never,
          clientType: sample.clientType as never,
          newUserSignup: sample.newUserSignup,
          policy: {
            policy: policyInputOf(basePolicies, 'app', sample.clientType)?.policy ?? null,
            readFailed: policyInputOf(basePolicies, 'app', sample.clientType)?.readFailed ?? true,
          },
        })
        const after = resolveRegistration({
          channel: sample.channel as never,
          clientType: sample.clientType as never,
          newUserSignup: sample.newUserSignup,
          policy: {
            policy: policyInputOf(draftPolicies, 'app', sample.clientType)?.policy ?? null,
            readFailed: policyInputOf(draftPolicies, 'app', sample.clientType)?.readFailed ?? true,
          },
        })
        samples.push({
          id: `registration:${sample.channel}:${sample.clientType}:${String(sample.newUserSignup)}`,
          kind: 'registration',
          input: { ...sample },
          before,
          after,
          changed: canonicalPolicyJson(before) !== canonicalPolicyJson(after),
          policyKey: POLICY_CLIENT_KEY,
          policyVersion: versionOf(draftPolicies, 'app', sample.clientType),
          mode: null,
        })
      }
    }

    if (matrixEnabled || obligationInputs.length > 0) {
      const obSamples =
        input.obligations !== undefined
          ? (obligationInputs as ISimulateObligationSample[])
          : matrixEnabled
            ? CLIENT_POLICY_REALM_CLIENT_PAIRS.flatMap((pair) =>
                (['cap', 'sign', 'device'] as const).map((occurrence) => ({
                  realm: pair.realm,
                  clientType: pair.clientType,
                  occurrence,
                })),
              )
            : []
      for (const sample of obSamples) {
        const before = resolveObligationDecision({
          realm: sample.realm as never,
          clientType: sample.clientType as never,
          occurrence: sample.occurrence,
          policy: policyInputOf(basePolicies, sample.realm, sample.clientType),
        })
        const after = resolveObligationDecision({
          realm: sample.realm as never,
          clientType: sample.clientType as never,
          occurrence: sample.occurrence,
          policy: policyInputOf(draftPolicies, sample.realm, sample.clientType),
        })
        samples.push({
          id: `obligation:${sample.occurrence}:${sample.realm}:${sample.clientType}`,
          kind: `obligation-${sample.occurrence}`,
          input: { ...sample },
          before,
          after,
          changed: canonicalPolicyJson(before) !== canonicalPolicyJson(after),
          policyKey: POLICY_CLIENT_KEY,
          policyVersion: versionOf(draftPolicies, sample.realm, sample.clientType),
          mode: null,
        })
      }
    }

    if (matrixEnabled || mfaInputs.length > 0) {
      const mfaSamples =
        input.mfa !== undefined
          ? (mfaInputs as ISimulateMfaSample[])
          : matrixEnabled
            ? CLIENT_POLICY_REALM_CLIENT_PAIRS.flatMap((pair) => [
                { realm: pair.realm, clientType: pair.clientType, effectiveRoleNames: ['visitor'] },
              ])
            : []
      for (const sample of mfaSamples) {
        const before = resolveMfaDecision({
          realm: sample.realm as never,
          clientType: sample.clientType as never,
          effectiveRoleNames: sample.effectiveRoleNames,
          policy: policyInputOf(basePolicies, sample.realm, sample.clientType),
        })
        const after = resolveMfaDecision({
          realm: sample.realm as never,
          clientType: sample.clientType as never,
          effectiveRoleNames: sample.effectiveRoleNames,
          policy: policyInputOf(draftPolicies, sample.realm, sample.clientType),
        })
        samples.push({
          id: `mfa:${sample.realm}:${sample.clientType}:${(sample.effectiveRoleNames ?? ['null']).join(',')}`,
          kind: 'mfa',
          input: { ...sample },
          before,
          after,
          changed: canonicalPolicyJson(before) !== canonicalPolicyJson(after),
          policyKey: POLICY_CLIENT_KEY,
          policyVersion: versionOf(draftPolicies, sample.realm, sample.clientType),
          mode: null,
        })
      }
    }

    if (matrixEnabled || qrInputs.length > 0) {
      const qrSamples =
        input.qrConfirmations !== undefined
          ? (qrInputs as ISimulateQrSample[])
          : matrixEnabled
            ? [null, Realm.ADMIN, Realm.APP].flatMap((targetRealm) =>
                RealmList.flatMap((confirmerRealm) =>
                  ClientTypeList.map((confirmerClientType) => ({
                    targetRealm,
                    allowedRealms: [Realm.ADMIN, Realm.APP],
                    confirmerRealm,
                    confirmerClientType,
                  })),
                ),
              )
            : []
      for (const sample of qrSamples) {
        const before = resolveQrConfirmationDecision({
          targetRealm: sample.targetRealm as never,
          allowedRealms: sample.allowedRealms as never,
          confirmerRealm: sample.confirmerRealm as never,
          confirmerClientType: sample.confirmerClientType as never,
        })
        samples.push({
          id: `qr:${String(sample.targetRealm)}:${sample.confirmerRealm}:${sample.confirmerClientType}`,
          kind: 'qr-confirmation',
          input: { ...sample },
          before,
          after: before,
          changed: false,
          policyKey: 'auth.qr-confirm-matrix',
          policyVersion: 'contract:1',
          mode: 'enforce',
        })
      }
    }

    // app settings draft 样本
    for (const [key, draftValue] of draftAppSettings) {
      const beforeItem = effectiveByKey.get(key)
      const before = beforeItem?.value ?? null
      samples.push({
        id: `app-setting:${key}`,
        kind: 'app-setting',
        input: { key, value: draftValue },
        before,
        after: draftValue,
        changed: canonicalPolicyJson(before) !== canonicalPolicyJson(draftValue),
        policyKey: key,
        policyVersion: `policy-center:${beforeItem?.version ?? 0}`,
        mode: beforeItem?.mode ?? 'enforce',
      })
    }

    if (input.observation !== undefined && isPlainObject(input.observation)) {
      const observation = input.observation
      const thresholdKey = 'auth.observation.thresholds'
      const beforeItem = effectiveByKey.get(thresholdKey)
      const beforeThresholds = normalizeObservationThresholds(
        beforeItem?.value as Record<string, unknown> | undefined,
        AUTH_OBSERVATION_THRESHOLD_DEFAULTS,
      )
      const draftValue = draftAppSettings.get(thresholdKey)
      const afterThresholds =
        draftValue === undefined
          ? beforeThresholds
          : normalizeObservationThresholds(draftValue, AUTH_OBSERVATION_THRESHOLD_DEFAULTS)
      const beforeWindow = evaluateObservationWindow(observation, beforeThresholds)
      const afterWindow = evaluateObservationWindow(observation, afterThresholds)
      samples.push({
        id: 'observation-window',
        kind: 'observation-window',
        input: { ...observation },
        before: beforeWindow,
        after: afterWindow,
        changed: canonicalPolicyJson(beforeWindow) !== canonicalPolicyJson(afterWindow),
        policyKey: thresholdKey,
        policyVersion: `policy-center:${beforeItem?.version ?? 0}`,
        mode: beforeItem?.mode ?? 'enforce',
      })
    }

    if (input.capabilities === true) {
      // F-06：`configured` 与真实 `/auth/capabilities` 同源（AppAuthCapabilitiesService →
      // isOtpProviderConfigured）；缺凭据 / 未注入 ConfigService 时一律 false，不写死 true。
      const otpConfigured = {
        email: isOtpProviderConfigured(this.configService, OtpType.EMAIL),
        sms: isOtpProviderConfigured(this.configService, OtpType.SMS),
      }
      const beforeSettings = buildCapabilitiesSettings(
        new Map(effectiveBefore.items.map((item) => [item.key, item.value])),
        otpConfigured,
      )
      const afterValues = new Map(effectiveBefore.items.map((item) => [item.key, item.value]))
      for (const [key, value] of draftAppSettings) afterValues.set(key, value)
      const afterSettings = buildCapabilitiesSettings(afterValues, otpConfigured)
      for (const clientType of ClientTypeList) {
        const before = resolveCapabilitiesSafe(clientType, beforeSettings, basePolicies)
        const after = resolveCapabilitiesSafe(clientType, afterSettings, draftPolicies)
        samples.push({
          id: `capabilities:${clientType}`,
          kind: 'capabilities',
          input: { clientType },
          before,
          after,
          changed: canonicalPolicyJson(before) !== canonicalPolicyJson(after),
          policyKey: null,
          policyVersion: null,
          mode: null,
        })
      }
    }

    let allowedBefore = 0
    let allowedAfter = 0
    for (const sample of samples) {
      const beforeAllow = decisionAllowed(sample.before)
      const afterAllow = decisionAllowed(sample.after)
      if (beforeAllow !== null) allowedBefore += beforeAllow ? 1 : 0
      if (afterAllow !== null) allowedAfter += afterAllow ? 1 : 0
    }

    return {
      summary: {
        total: samples.length,
        changed: samples.filter((sample) => sample.changed).length,
        allowedBefore,
        allowedAfter,
        deniedDelta: allowedBefore - allowedAfter,
      },
      samples,
      validationErrors: [],
    }
  }

  // ── 审计 ──────────────────────────────────────────────────────────────────
  private async emitPolicyAudit(input: {
    action: string
    policyKey: string
    version: number
    mode: IWalnutAdminPolicyCenterMode
    revisionId: string
    actor: IPolicyCenterActor
    reason: string
    before: unknown
    after: unknown
  }): Promise<void> {
    this.authAudit.emit({
      type: WalnutAdminAuthAuditEvent.POLICY_UPDATE,
      outcome: 'success',
      actorId: input.actor.userId,
      reason: input.reason,
      meta: {
        source: 'policy-center',
        action: input.action,
        policyKey: input.policyKey,
        version: input.version,
        mode: input.mode,
        revisionId: input.revisionId,
        beforeHash: policyValueHash(input.before),
        afterHash: policyValueHash(input.after),
      },
    })
  }

  // ── 校验 helpers ──────────────────────────────────────────────────────────
  private assertAdminActor(actor: IPolicyCenterActor): void {
    // F-08：缺 realm / null 不得默认成 admin（默认拒绝；正常 HTTP 调用由已签发 AT 的
    // user.realm 传入，缺 realm 本身就是异常身份，应 40105 而不是放行成管理域）。
    if (actor.realm !== 'admin') {
      throw new WalnutAdminExceptionNoAccessPermission()
    }
  }

  private assertReason(reason: string): void {
    const trimmed = typeof reason === 'string' ? reason.trim() : ''
    if (trimmed.length < REASON_MIN || trimmed.length > REASON_MAX) {
      throw new WalnutAdminExceptionRequestDataError(
        `reason 必须是 ${REASON_MIN}..${REASON_MAX} 个非空白字符`,
      )
    }
  }

  private assertExpectedVersion(expectedVersion: number): void {
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
      throw new WalnutAdminExceptionRequestDataError('expectedVersion 必须是非负整数')
    }
  }

  private async assertSpecialFamilyRules(
    key: string,
    value: unknown,
    em?: EntityManager,
  ): Promise<void> {
    if (key === WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE && isPlainObject(value)) {
      if (this.roleRepoService !== undefined) {
        await assertDefaultRoleAssignable(value, this.roleRepoService, em)
        return
      }
      const defaultRole = value.defaultRole
      // 未装配角色仓库（纯单测）仍拒绝 safe role（UUID 归一后比较）
      if (typeof defaultRole === 'string' && isSafeDefaultRoleId(defaultRole)) {
        throw new WalnutAdminExceptionRequestDataError(
          'defaultRole 不能是 safe / root / developer 角色',
        )
      } else if (
        typeof defaultRole === 'string' &&
        WalnutAdminConstSafeRoleId.includes(defaultRole)
      ) {
        throw new WalnutAdminExceptionRequestDataError(
          'defaultRole 不能是 safe / root / developer 角色',
        )
      }
    }
  }
}

function validateClientPolicyField(field: string, value: unknown): string[] {
  switch (field) {
    case 'allowConcurrent':
    case 'shareToken':
    case 'requireDevice':
    case 'requireSign':
    case 'requireCap':
    case 'requireMfa':
    case 'requireMfaSetup':
      return typeof value === 'boolean' ? [] : [`${field} 必须是布尔值或 null`]
    case 'allowedLoginChannels':
      return isValidAllowedLoginChannels(value)
        ? []
        : ['allowedLoginChannels 必须是去重的 LoginChannel 枚举数组或 null']
    case 'maxSessions':
      return typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= CLIENT_POLICY_MAX_SESSIONS_MIN &&
        value <= CLIENT_POLICY_MAX_SESSIONS_MAX
        ? []
        : [
            `maxSessions 必须是 ${CLIENT_POLICY_MAX_SESSIONS_MIN}..${CLIENT_POLICY_MAX_SESSIONS_MAX} 的整数或 null`,
          ]
    case 'absoluteTtlSeconds':
      return typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS &&
        value <= CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS
        ? []
        : [
            `absoluteTtlSeconds 必须是 ${CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS}..${CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS} 的整数或 null`,
          ]
    case 'onNewLogin':
      return Object.values(ClientPolicyOnNewLogin).includes(value as never)
        ? []
        : ['onNewLogin 必须是 contract 枚举或 null']
    case 'replaceScope':
      return Object.values(ClientPolicyReplaceScope).includes(value as never)
        ? []
        : ['replaceScope 必须是 contract 枚举或 null']
    default:
      return [`${field} 不是可模拟字段`]
  }
}

function parseOptionalDate(value: string | undefined): Date | undefined {
  if (value === undefined || value.trim() === '') return undefined
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    throw new WalnutAdminExceptionRequestDataError(`非法日期: ${value}`)
  }
  return parsed
}

export function computeRevisionDiff(
  before: unknown,
  after: unknown,
): IWalnutAdminPolicyRevisionDiff {
  if (isPlainObject(before) && isPlainObject(after)) {
    const beforeKeys = Object.keys(before)
    const afterKeys = Object.keys(after)
    const addedFields = afterKeys.filter((key) => !Object.hasOwn(before, key))
    const removedFields = beforeKeys.filter((key) => !Object.hasOwn(after, key))
    const changedFields = [...new Set([...beforeKeys, ...afterKeys])].filter(
      (key) =>
        Object.hasOwn(before, key) &&
        Object.hasOwn(after, key) &&
        canonicalPolicyJson(before[key]) !== canonicalPolicyJson(after[key]),
    )
    return { changedFields, addedFields, removedFields }
  }
  if (canonicalPolicyJson(before) === canonicalPolicyJson(after)) {
    return { changedFields: [], addedFields: [], removedFields: [] }
  }
  return { changedFields: ['$'], addedFields: [], removedFields: [] }
}

function decisionAllowed(value: unknown): boolean | null {
  if (!isPlainObject(value)) return null
  if (typeof value.allow === 'boolean') return value.allow
  if (typeof value.requireMfa === 'boolean') return !value.requireMfa
  if (typeof value.requireSign === 'boolean') return !value.requireSign
  if (typeof value.requireDevice === 'boolean') return !value.requireDevice
  if (typeof value.requireCap === 'boolean') return !value.requireCap
  if (typeof value.required === 'boolean') return !value.required
  if (typeof value.consistent === 'boolean') return value.consistent
  return null
}

function toFlag(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value === 1
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    return normalized === '1' || normalized === 'true'
  }
  return false
}

function buildCapabilitiesSettings(
  values: ReadonlyMap<string, unknown>,
  otpConfigured: { email: boolean; sms: boolean },
): IWalnutAdminAuthCapabilitiesSettings {
  const read = (key: string) => {
    const value = values.get(key)
    return isPlainObject(value) ? value : {}
  }
  const email = read(WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL)
  const sms = read(WalnutAdminConstAppSettingKeys.APP_AUTH_PHONE)
  const opaque = read(WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE)
  const wechat = read(WalnutAdminConstAppSettingKeys.APP_AUTH_WECHAT)
  const google = read(WalnutAdminConstAppSettingKeys.APP_AUTH_GOOGLE)
  const github = read(WalnutAdminConstAppSettingKeys.APP_AUTH_GITHUB)
  const gitee = read(WalnutAdminConstAppSettingKeys.APP_AUTH_GITEE)
  const qrEnabled = toFlag(values.get(WalnutAdminConstAppSettingKeys.APP_AUTH_QR))

  return {
    otp: {
      email: {
        enabled: toFlag(email.authEnable),
        sendEnabled: toFlag(email.sendEnable),
        configured: otpConfigured.email,
        newUserSignup: toFlag(email.newUserSignup),
      },
      sms: {
        enabled: toFlag(sms.authEnable),
        sendEnabled: toFlag(sms.sendEnable),
        configured: otpConfigured.sms,
        newUserSignup: toFlag(sms.newUserSignup),
      },
    },
    opaque: { enabled: toFlag(opaque.authEnable) },
    qr: { enabled: qrEnabled },
    oauth: {
      providers: {
        google: toFlag(google.authEnable),
        github: toFlag(github.authEnable),
        gitee: toFlag(gitee.authEnable),
      },
    },
    wechat: { enabled: toFlag(wechat.authEnable) },
  }
}

function resolveCapabilitiesSafe(
  clientType: string,
  settings: IWalnutAdminAuthCapabilitiesSettings,
  policies: Map<string, IResolvedPolicySnapshot>,
) {
  const policyInput = (realm: 'admin' | 'app') => {
    const entry = policies.get(`${realm}:${clientType}`)
    if (entry === undefined || entry.policy === null) return { policy: null, readFailed: true }
    return { policy: entry.policy, readFailed: entry.readFailed }
  }
  return resolveAuthCapabilities({
    clientType: clientType as never,
    settings,
    policies: { admin: policyInput('admin'), app: policyInput('app') },
  })
}
