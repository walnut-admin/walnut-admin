import type {
  IWalnutAdminAccessTokenPayload,
  IWalnutAdminClientPolicy,
  IWalnutAdminClientPolicyAdminView,
  IWalnutAdminClientPolicyOnNewLogin,
  IWalnutAdminClientPolicyReplaceScope,
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
  IWalnutAdminRealm,
} from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { IWalnutAdminClientPolicyResolved } from './client-policy.service'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { runAfterCommit } from '@walnut-server/db'
import {
  WalnutAdminExceptionDataStale,
  WalnutAdminExceptionRequestDataError,
} from '@walnut-server/exceptions/base/400'
import { WalnutAdminExceptionServiceUnavailableDependencyDown } from '@walnut-server/exceptions/base/503'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import {
  CARRIER_REALM_CEILING,
  CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_MAX_SESSIONS_MAX,
  CLIENT_POLICY_MAX_SESSIONS_MIN,
  CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_REASON_MAX_LENGTH,
  CLIENT_POLICY_REASON_MIN_LENGTH,
  ClientPolicyOnNewLogin,
  ClientPolicyReplaceScope,
  ClientTypeList,
  DefaultClientType,
  isValidAllowedLoginChannels,
  isWalnutAdminClientType,
  isWalnutAdminRealm,
} from '@walnut/contract'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '../audit/auth-audit.service'
import { canonicalScopeKey } from '../policy-center/policy-center.registry'
import { PolicyCenterRepositoryService } from '../policy-center/repo/policy-center.repo.service'
import { AuthClientPolicyService } from './client-policy.service'
import { validateClientPolicyCandidate } from './client-policy.validation'
import { AuthClientPolicyEntity } from './entity/client-policy.entity'
import { AuthClientPolicyRepositoryService } from './repo/client-policy.repo.service'

type IWalnutAdminClientPolicyRealm = IWalnutAdminRealm

/** 读/写 actor 的最小结构（只需 realm；完整 AT payload 与 Policy Center actor 都兼容） */
interface IClientPolicyRealmActor {
  realm?: string | null
}

/** PATCH 可写的配置字段（`status` 走独立启停端点） */
export const CLIENT_POLICY_CONFIG_FIELDS = [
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

export type IClientPolicyConfigField = (typeof CLIENT_POLICY_CONFIG_FIELDS)[number]

/** 部分更新载荷：缺省（undefined）= 不动；`null` = 恢复继承 */
export interface IAuthClientPolicyUpdatePayload {
  allowConcurrent?: boolean | null
  shareToken?: boolean | null
  maxSessions?: number | null
  onNewLogin?: IWalnutAdminClientPolicyOnNewLogin | null
  replaceScope?: IWalnutAdminClientPolicyReplaceScope | null
  absoluteTtlSeconds?: number | null
  allowedLoginChannels?: IWalnutAdminLoginChannel[] | null
  requireDevice?: boolean | null
  requireSign?: boolean | null
  requireCap?: boolean | null
  requireMfa?: boolean | null
  requireMfaSetup?: boolean | null
}

interface IClientPolicyAuditInput {
  actor: IWalnutAdminAccessTokenPayload
  realm: IWalnutAdminRealm
  clientType: IWalnutAdminClientType
  reason: string
  fields: readonly string[]
  beforeVersion: number
  afterVersion: number
  status?: boolean
  revisionId?: string
}

/**
 * 端级策略管理面（R2 批次 A）。
 * - 读：复用 `AuthClientPolicyService.resolveWithSourcesMeta`（不直接查库，生效值与登录链同源；
 *   读失败时管理面返回 50301，不把默认策略当成可编辑的当前值）；
 * - 写：乐观锁（`expectedVersion`）+ reason + after-commit 缓存失效 + 审计；
 * - 缺行 upsert：`expectedVersion` 必须为 0，插入时**所有配置列显式为 NULL**（继承），
 *   不能依赖 DDL 默认值（否则未传字段会被固化成默认值，env 又永远不生效）；
 * - 安全：`status=false` 时允许降档 device/sign；在线端必须保持 device+sign；
 *   自锁保护（当前请求端 / 最后一个 admin 端不许停用）。
 */
@Injectable()
export class AuthClientPolicyAdminService {
  private readonly logger = new Logger(AuthClientPolicyAdminService.name)

  constructor(
    private readonly policyService: AuthClientPolicyService,
    private readonly repo: AuthClientPolicyRepositoryService,
    private readonly authAudit: AuthAuditService,
    @Optional() private readonly policyCenterRepo?: PolicyCenterRepositoryService,
  ) {}

  /** 读双腿同样在 service 层做 admin realm 校验（controller 已有 @RequireRealm，纵深防御） */
  async list(actor: IClientPolicyRealmActor): Promise<IWalnutAdminClientPolicyAdminView[]> {
    this.assertAdminRealmActor(actor)
    const resolved = await this.policyService.listEffectivePoliciesMeta()
    if (resolved.some((entry) => entry.readFailed)) {
      throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
    }
    return resolved.map((entry) => this.toAdminView(entry.resolved))
  }

  async read(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
    actor: IClientPolicyRealmActor,
  ): Promise<IWalnutAdminClientPolicyAdminView> {
    this.assertAdminRealmActor(actor)
    this.assertRealm(realm)
    this.assertClientType(clientType)
    return this.toAdminView(await this.resolveOrThrow(realm, clientType))
  }

  /** 部分更新（缺行 upsert）：expectedVersion 行存在时等于当前 version，缺行时必须为 0 */
  async update(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
    payload: IAuthClientPolicyUpdatePayload,
    expectedVersion: number,
    reason: string,
    actor: IWalnutAdminAccessTokenPayload,
    em?: EntityManager,
  ): Promise<IWalnutAdminClientPolicyAdminView> {
    this.assertRealm(realm)
    this.assertClientType(clientType)
    this.assertAdminRealmActor(actor)
    this.assertReason(reason)

    const explicitFields = CLIENT_POLICY_CONFIG_FIELDS.filter(
      (field) => Object.hasOwn(payload, field) && payload[field] !== undefined,
    )

    if (explicitFields.length === 0) {
      throw new WalnutAdminExceptionRequestDataError('至少需要一个配置字段（`null` = 恢复继承）')
    }

    const resolved = await this.resolveOrThrow(realm, clientType, em)
    this.assertExpectedVersion(resolved, expectedVersion)

    const inherited = this.policyService.resolveInheritedPolicy(realm, clientType)
    const candidate = this.buildCandidate(resolved.policy, inherited, payload, explicitFields)
    const dbPatch: Record<string, unknown> = {}

    for (const field of explicitFields) {
      const value = payload[field]
      this.assertFieldValue(field, value)
      dbPatch[field] = value ?? null
    }

    this.assertCrossFieldRules(candidate)

    const beforeVersion = resolved.version
    const afterVersion = await this.persist(resolved, dbPatch, expectedVersion, em)
    const afterResolved = await this.policyService.resolveWithSources(realm, clientType, em)
    const revisionId = await this.recordRevision({
      realm,
      clientType,
      before: resolved,
      after: afterResolved,
      beforeVersion,
      afterVersion,
      actor,
      reason,
      em,
    })

    await runAfterCommit(async () => {
      // R3-B1：本进程清缓存 + 广播其他实例（无总线时退化为各实例 60s TTL）
      this.policyService.invalidateAndPublish(realm, clientType)
      this.emitPolicyAudit({
        actor,
        realm,
        clientType,
        reason,
        fields: explicitFields,
        beforeVersion,
        afterVersion,
        ...(revisionId === undefined ? {} : { revisionId }),
      })
    })

    return this.toAdminView(afterResolved)
  }

  /** 启停（与 update 同一套版本检查 / 审计；额外做自锁保护） */
  async updateStatus(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
    status: boolean,
    expectedVersion: number,
    reason: string,
    actor: IWalnutAdminAccessTokenPayload,
    em?: EntityManager,
  ): Promise<IWalnutAdminClientPolicyAdminView> {
    this.assertRealm(realm)
    this.assertClientType(clientType)
    this.assertAdminRealmActor(actor)
    this.assertReason(reason)

    if (typeof status !== 'boolean') {
      throw new WalnutAdminExceptionRequestDataError('status 必须是布尔值')
    }

    const resolved = await this.resolveOrThrow(realm, clientType, em)
    this.assertExpectedVersion(resolved, expectedVersion)

    if (status === false) {
      await this.assertDisableAllowed(realm, clientType, actor, em)
    }

    const candidate: IWalnutAdminClientPolicy = { ...resolved.policy, status }
    this.assertCrossFieldRules(candidate)

    const beforeVersion = resolved.version
    const afterVersion = await this.persist(resolved, { status }, expectedVersion, em, status)
    const afterResolved = await this.policyService.resolveWithSources(realm, clientType, em)
    const revisionId = await this.recordRevision({
      realm,
      clientType,
      before: resolved,
      after: afterResolved,
      beforeVersion,
      afterVersion,
      actor,
      reason,
      em,
    })

    await runAfterCommit(async () => {
      // R3-B1：本进程清缓存 + 广播其他实例（无总线时退化为各实例 60s TTL）
      this.policyService.invalidateAndPublish(realm, clientType)
      this.emitPolicyAudit({
        actor,
        realm,
        clientType,
        reason,
        fields: ['status'],
        beforeVersion,
        afterVersion,
        status,
        ...(revisionId === undefined ? {} : { revisionId }),
      })
    })

    return this.toAdminView(afterResolved)
  }

  private async resolveOrThrow(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
    em?: EntityManager,
  ): Promise<IWalnutAdminClientPolicyResolved> {
    const { resolved, readFailed } = await this.policyService.resolveWithSourcesMeta(
      realm,
      clientType,
      em,
    )
    if (readFailed) {
      // 管理面不能把读失败时的默认策略当成可编辑的当前值（写入会基于错误 before）。
      throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
    }
    return resolved
  }

  private assertRealm(realm: string): asserts realm is IWalnutAdminRealm {
    if (!isWalnutAdminRealm(realm)) {
      throw new WalnutAdminExceptionRequestDataError(`未知的 realm: ${realm}`)
    }
  }

  private assertClientType(clientType: string): asserts clientType is IWalnutAdminClientType {
    if (!isWalnutAdminClientType(clientType)) {
      throw new WalnutAdminExceptionRequestDataError(`未知的 clientType: ${clientType}`)
    }
  }

  private assertAdminRealmActor(actor: IClientPolicyRealmActor) {
    // F-08：缺 realm / null 不得默认成 admin（默认拒绝）。
    if (actor.realm !== 'admin') {
      throw new WalnutAdminExceptionNoAccessPermission()
    }
  }

  private assertReason(reason: string) {
    const trimmed = typeof reason === 'string' ? reason.trim() : ''
    if (
      trimmed.length < CLIENT_POLICY_REASON_MIN_LENGTH ||
      trimmed.length > CLIENT_POLICY_REASON_MAX_LENGTH
    ) {
      throw new WalnutAdminExceptionRequestDataError(
        `reason 必须是 ${CLIENT_POLICY_REASON_MIN_LENGTH}..${CLIENT_POLICY_REASON_MAX_LENGTH} 个非空白字符`,
      )
    }
  }

  private assertExpectedVersion(
    resolved: IWalnutAdminClientPolicyResolved,
    expectedVersion: number,
  ) {
    const current = resolved.raw?.version ?? 0
    if (!Number.isInteger(expectedVersion) || expectedVersion !== current) {
      throw new WalnutAdminExceptionDataStale(
        `expectedVersion=${expectedVersion}, current=${current}`,
      )
    }
  }

  /** 候选值 = 当前生效值 + 显式字段（`null` 解析成 env / 默认，跨字段校验看真实值） */
  private buildCandidate(
    current: IWalnutAdminClientPolicy,
    inherited: IWalnutAdminClientPolicy,
    payload: IAuthClientPolicyUpdatePayload,
    explicitFields: readonly IClientPolicyConfigField[],
  ): IWalnutAdminClientPolicy {
    const candidate: IWalnutAdminClientPolicy = { ...current }
    const record = candidate as unknown as Record<string, unknown>

    for (const field of explicitFields) {
      const value = payload[field]
      record[field] = value === null ? inherited[field] : value
    }

    return candidate
  }

  private assertFieldValue(field: IClientPolicyConfigField, value: unknown) {
    if (value === null) return

    switch (field) {
      case 'allowConcurrent':
      case 'shareToken':
      case 'requireDevice':
      case 'requireSign':
      case 'requireCap':
      case 'requireMfa':
      case 'requireMfaSetup':
        if (typeof value !== 'boolean') {
          throw new WalnutAdminExceptionRequestDataError(`${field} 必须是布尔值或 null`)
        }
        return
      case 'allowedLoginChannels':
        if (!isValidAllowedLoginChannels(value)) {
          throw new WalnutAdminExceptionRequestDataError(
            'allowedLoginChannels 必须是去重的 LoginChannel 枚举数组或 null',
          )
        }
        return
      case 'maxSessions':
        if (
          typeof value !== 'number' ||
          !Number.isInteger(value) ||
          value < CLIENT_POLICY_MAX_SESSIONS_MIN ||
          value > CLIENT_POLICY_MAX_SESSIONS_MAX
        ) {
          throw new WalnutAdminExceptionRequestDataError(
            `maxSessions 必须是 ${CLIENT_POLICY_MAX_SESSIONS_MIN}..${CLIENT_POLICY_MAX_SESSIONS_MAX} 的整数或 null`,
          )
        }
        return
      case 'absoluteTtlSeconds':
        if (
          typeof value !== 'number' ||
          !Number.isInteger(value) ||
          value < CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS ||
          value > CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS
        ) {
          throw new WalnutAdminExceptionRequestDataError(
            `absoluteTtlSeconds 必须是 ${CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS}..` +
              `${CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS} 的整数或 null`,
          )
        }
        return
      case 'onNewLogin':
        if (!Object.values(ClientPolicyOnNewLogin).includes(value as never)) {
          throw new WalnutAdminExceptionRequestDataError('onNewLogin 必须是 contract 枚举或 null')
        }
        return
      case 'replaceScope':
        if (!Object.values(ClientPolicyReplaceScope).includes(value as never)) {
          throw new WalnutAdminExceptionRequestDataError('replaceScope 必须是 contract 枚举或 null')
        }
    }
  }

  private assertCrossFieldRules(candidate: IWalnutAdminClientPolicy) {
    const issues = validateClientPolicyCandidate(candidate)
    if (issues.length > 0) {
      throw new WalnutAdminExceptionRequestDataError(
        issues.map((issue) => `${issue.field}: ${issue.message}`).join('; '),
      )
    }
  }

  /** 自锁保护：不许停用当前请求端；admin realm 必须至少保留一个可用端（含未配置行默认启用） */
  private async assertDisableAllowed(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
    actor: IWalnutAdminAccessTokenPayload,
    em?: EntityManager,
  ) {
    const currentClientType = actor.ct ?? DefaultClientType
    if (realm === actor.realm && clientType === currentClientType) {
      throw new WalnutAdminExceptionRequestDataError('不能停用当前请求端')
    }

    // 跨行不变量（至少保留一个启用端）必须在行锁下判定：两个并发请求各停用一行时，
    // 行级 version 乐观锁互相看不见，只有 FOR UPDATE 才能把「检查 + 写入」串行化。
    const rows = await this.repo.findAllRows(em, { lock: true })

    // BE-15：判定必须覆盖**生效端全集**（已配置行状态 + 缺行默认启用）——
    // 缺行端 status 默认为 true，不能只数显式行，否则「只剩未配置端」会被误判成最后
    // 一个 admin 端而拒绝停用，或反过来漏掉真实启用的默认端。
    const explicitStatus = new Map<IWalnutAdminClientType, boolean>()
    for (const row of rows) {
      if (row.realm !== realm || !isWalnutAdminClientType(row.clientType)) continue
      explicitStatus.set(row.clientType, row.status !== false)
    }

    // REV-ARCH-08：候选端必须是能承载该 realm 的端（allowedRealms）；不能承载
    // app realm 的 admin-web/admin-desktop 缺行默认启用不能算成 app 可用端，否则
    // 最后一个 app 端被停用会被掩盖。
    const hasOtherEnabled = ClientTypeList.some((candidate) => {
      if (candidate === clientType) return false
      if (!CARRIER_REALM_CEILING[candidate]?.includes(realm)) return false
      return explicitStatus.get(candidate) ?? true
    })

    if (hasOtherEnabled) return

    if (realm === 'admin') {
      throw new WalnutAdminExceptionRequestDataError(
        '至少保留一个 admin realm 的端可用（拒绝停用最后一个 admin 端）',
      )
    }

    // app realm 只 warn：admin 管理面不会因为 app 端全停而自锁
    this.logger.warn(
      `[AuthClientPolicy] disabling the last app-realm endpoint '${clientType}' (allowed)`,
    )
  }

  /**
   * 写库：行存在走乐观锁 UPDATE；缺行走 INSERT（显式 NULL 配置 + status）。
   * @returns 写入后的 version
   */
  private async persist(
    resolved: IWalnutAdminClientPolicyResolved,
    dbPatch: Record<string, unknown>,
    expectedVersion: number,
    em?: EntityManager,
    status?: boolean,
  ): Promise<number> {
    const { realm, clientType } = resolved.policy

    if (resolved.raw !== null) {
      const updated = await this.repo.updateByRealmAndClientTypeWithVersion(
        realm,
        clientType,
        dbPatch,
        expectedVersion,
        em,
      )
      if (updated === null) {
        throw new WalnutAdminExceptionDataStale(
          `concurrent update on ${realm}:${clientType} (expectedVersion=${expectedVersion})`,
        )
      }
      return updated.version
    }

    // 缺行 upsert：未显式配置的列全部写 NULL（继承），不能依赖 DDL 默认值。
    const insertRow: Partial<AuthClientPolicyEntity> & {
      realm: IWalnutAdminRealm
      clientType: IWalnutAdminClientType
    } = {
      realm,
      clientType,
      status: status ?? true,
    }
    const insertRecord = insertRow as unknown as Record<string, unknown>

    for (const field of CLIENT_POLICY_CONFIG_FIELDS) {
      insertRecord[field] = dbPatch[field] ?? null
    }

    try {
      const inserted = await this.repo.insertPolicy(insertRow, em)
      if (inserted === null) {
        throw new WalnutAdminExceptionDataStale(`insert raced on ${clientType}`)
      }
      return inserted.version
    } catch (error) {
      if (error instanceof WalnutAdminExceptionDataStale) throw error
      if (isUniqueViolation(error)) {
        throw new WalnutAdminExceptionDataStale(`concurrent upsert on ${clientType}`)
      }
      throw error
    }
  }

  /** 追加 policy center revision（同一事务 em；未装配 repository 的纯单测跳过） */
  private async recordRevision(input: {
    realm: IWalnutAdminClientPolicyRealm
    clientType: IWalnutAdminClientType
    before: IWalnutAdminClientPolicyResolved
    after: IWalnutAdminClientPolicyResolved
    beforeVersion: number
    afterVersion: number
    actor: IWalnutAdminAccessTokenPayload
    reason: string
    em?: EntityManager
  }): Promise<string | undefined> {
    if (this.policyCenterRepo === undefined) return undefined
    const { realm, clientType } = input
    const scope = { realm, clientType }
    const scopeKey = canonicalScopeKey(scope)
    let mode: 'enforce' | 'observe' = 'enforce'
    try {
      const modeRow = await this.policyCenterRepo.findPolicyMode(
        'auth.client-policy',
        scopeKey,
        input.em,
      )
      if (
        modeRow !== null &&
        modeRow.mode === 'observe' &&
        modeRow.expiresAt !== null &&
        modeRow.expiresAt.getTime() > Date.now()
      ) {
        mode = 'observe'
      }
    } catch {
      mode = 'enforce'
    }
    const revision = await this.policyCenterRepo.appendRevision(
      {
        kind: 'client-policy',
        policyKey: 'auth.client-policy',
        scope,
        scopeKey,
        before: this.snapshotPolicy(input.before),
        after: this.snapshotPolicy(input.after),
        actorId: input.actor.userId,
        actorName: input.actor.userName ?? input.actor.userId,
        reason: input.reason.trim(),
        mode,
        effectiveAt: new Date(),
        expiresAt: null,
        version: input.afterVersion,
      },
      input.em,
    )
    return revision.id
  }

  private snapshotPolicy(resolved: IWalnutAdminClientPolicyResolved): Record<string, unknown> {
    return {
      ...resolved.policy,
      version: resolved.version,
      updatedAt: resolved.updatedAt?.toISOString() ?? null,
    }
  }

  private toAdminView(
    resolved: IWalnutAdminClientPolicyResolved,
  ): IWalnutAdminClientPolicyAdminView {
    return {
      ...resolved.policy,
      absoluteTtlSeconds: this.policyService.resolveEffectiveAbsoluteTtl(resolved.policy),
      version: resolved.version,
      updatedAt: resolved.updatedAt?.toISOString() ?? null,
      sources: resolved.sources,
    }
  }

  /** 审计事件（who / what / why / before-after version）；after-commit 调用 */
  private emitPolicyAudit(input: IClientPolicyAuditInput) {
    this.authAudit.emit({
      type: WalnutAdminAuthAuditEvent.POLICY_UPDATE,
      outcome: 'success',
      actorId: input.actor.userId,
      clientType: input.clientType,
      realm: input.realm,
      reason: input.reason,
      meta: {
        fields: [...input.fields],
        beforeVersion: input.beforeVersion,
        afterVersion: input.afterVersion,
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.revisionId === undefined ? {} : { revisionId: input.revisionId }),
      },
    })
  }
}

/** TypeORM / pg 的唯一键冲突（并发 upsert 竞争 → 40003） */
function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false

  const candidate = error as {
    code?: unknown
    driverError?: { code?: unknown }
  }

  return candidate.code === '23505' || candidate.driverError?.code === '23505'
}
