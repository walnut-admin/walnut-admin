import type { EntityManager } from 'typeorm'
import { randomUUID } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { DataSource } from 'typeorm'
import { PolicyModeEntity } from '../entity/policy-mode.entity'
import { PolicyRevisionEntity } from '../entity/policy-revision.entity'
import { PolicyValueEntity } from '../entity/policy-value.entity'

export interface IAppendRevisionInput {
  id?: string
  kind: string
  policyKey: string
  scope: Record<string, unknown>
  scopeKey: string
  before: unknown
  after: unknown
  actorId: string | null
  actorName: string | null
  reason: string
  mode: 'enforce' | 'observe'
  effectiveAt: Date
  expiresAt: Date | null
  version: number
}

export interface IListRevisionQuery {
  policyKey?: string
  scopeKey?: string
  kind?: string
  actorId?: string
  from?: Date
  to?: Date
  limit: number
  offset: number
}

export interface IUpsertModeInput {
  policyKey: string
  scopeKey: string
  scope: Record<string, unknown>
  mode: 'enforce' | 'observe'
  reason: string
  expiresAt: Date | null
  expectedVersion: number
  updatedBy: string | null
}

export interface IUpsertValueInput {
  policyKey: string
  value: unknown
  expectedVersion: number
  updatedBy: string | null
}

/**
 * Policy Center 数据访问层（Repository 形态）：
 * - 权威值 sys_policy_value / append-only sys_policy_revision / 模式 sys_policy_mode
 * - 兼容回读旧 app_setting（只读 + policy 更新时清理旧行，避免影子配置）
 * 所有写方法支持事务 em 透传；未传 em 时使用 DataSource.manager。
 */
@Injectable()
export class PolicyCenterRepositoryService {
  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
  ) {}

  private manager(em?: EntityManager): EntityManager {
    return em ?? this.dataSource.manager
  }

  // ── 权威值 ────────────────────────────────────────────────────────────────
  async findPolicyValue(policyKey: string, em?: EntityManager): Promise<PolicyValueEntity | null> {
    return this.manager(em).getRepository(PolicyValueEntity).findOne({ where: { policyKey } })
  }

  async listPolicyValues(em?: EntityManager): Promise<PolicyValueEntity[]> {
    return this.manager(em)
      .getRepository(PolicyValueEntity)
      .find({ order: { policyKey: 'ASC' } })
  }

  /** expectedVersion=0 表示行不存在（缺行插入）；并发插入撞唯一键由调用方转 40003 */
  async upsertPolicyValue(
    input: IUpsertValueInput,
    em?: EntityManager,
  ): Promise<PolicyValueEntity | null> {
    const repo = this.manager(em).getRepository(PolicyValueEntity)
    if (input.expectedVersion === 0) {
      try {
        await repo.insert({
          id: randomUUID(),
          policyKey: input.policyKey,
          value: input.value as never,
          version: 1,
          updatedBy: input.updatedBy,
        })
      } catch (error) {
        if (isUniqueViolation(error)) return null
        throw error
      }
      return this.findPolicyValue(input.policyKey, em)
    }

    const result = await repo
      .createQueryBuilder()
      .update(PolicyValueEntity)
      .set({
        value: input.value as never,
        version: () => 'version + 1',
        updatedBy: input.updatedBy,
        updatedAt: () => 'now()',
      })
      .where('policy_key = :policyKey AND version = :expectedVersion', {
        policyKey: input.policyKey,
        expectedVersion: input.expectedVersion,
      })
      .execute()

    if ((result.affected ?? 0) === 0) return null
    return this.findPolicyValue(input.policyKey, em)
  }

  /** Policy Center 更新权威值后删除旧 app_setting 行（避免影子配置 / 兼容回读歧义） */
  async deleteLegacyAppSetting(policyKey: string, em?: EntityManager): Promise<void> {
    const manager = this.manager(em)
    if (typeof manager.query !== 'function') return
    await manager.query('DELETE FROM app_setting WHERE setting_key = $1', [policyKey])
  }

  async listLegacyAppSettings(
    em?: EntityManager,
  ): Promise<Array<{ settingKey: string; settingValue: string }>> {
    const manager = this.manager(em)
    if (typeof manager.query !== 'function') return []
    const rows = await manager.query<Array<{ setting_key?: unknown; setting_value?: unknown }>>(
      'SELECT setting_key, setting_value FROM app_setting',
    )
    return rows
      .filter(
        (row): row is { setting_key: string; setting_value: string } =>
          typeof row.setting_key === 'string' && typeof row.setting_value === 'string',
      )
      .map((row) => ({ settingKey: row.setting_key, settingValue: row.setting_value }))
  }

  async findLegacyAppSettingRaw(policyKey: string, em?: EntityManager): Promise<string | null> {
    const manager = this.manager(em)
    if (typeof manager.query !== 'function') return null
    const rows = await manager.query<Array<{ setting_value?: unknown }>>(
      'SELECT setting_value FROM app_setting WHERE setting_key = $1 LIMIT 1',
      [policyKey],
    )
    const raw = rows[0]?.setting_value
    return typeof raw === 'string' ? raw : raw === undefined ? null : String(raw)
  }

  // ── 版本历史 ──────────────────────────────────────────────────────────────
  async appendRevision(
    input: IAppendRevisionInput,
    em?: EntityManager,
  ): Promise<PolicyRevisionEntity> {
    const repo = this.manager(em).getRepository(PolicyRevisionEntity)
    const entity = repo.create({
      id: input.id ?? randomUUID(),
      kind: input.kind,
      policyKey: input.policyKey,
      scope: input.scope,
      scopeKey: input.scopeKey,
      before: input.before ?? null,
      after: input.after ?? null,
      actorId: input.actorId,
      actorName: input.actorName,
      reason: input.reason,
      mode: input.mode,
      effectiveAt: input.effectiveAt,
      expiresAt: input.expiresAt,
      version: input.version,
    })
    await repo.save(entity)
    return entity
  }

  async findRevisionById(id: string, em?: EntityManager): Promise<PolicyRevisionEntity | null> {
    return this.manager(em).getRepository(PolicyRevisionEntity).findOne({ where: { id } })
  }

  async listRevisions(
    query: IListRevisionQuery,
    em?: EntityManager,
  ): Promise<{ rows: PolicyRevisionEntity[]; total: number }> {
    const repo = this.manager(em).getRepository(PolicyRevisionEntity)
    const qb = repo
      .createQueryBuilder('r')
      .orderBy('r.created_at', 'DESC')
      .addOrderBy('r.version', 'DESC')

    if (query.policyKey !== undefined) {
      qb.andWhere('r.policy_key = :policyKey', { policyKey: query.policyKey })
    }
    if (query.scopeKey !== undefined) {
      qb.andWhere('r.scope_key = :scopeKey', { scopeKey: query.scopeKey })
    }
    if (query.kind !== undefined) {
      qb.andWhere('r.kind = :kind', { kind: query.kind })
    }
    if (query.actorId !== undefined) {
      qb.andWhere('r.actor_id = :actorId', { actorId: query.actorId })
    }
    if (query.from !== undefined) {
      qb.andWhere('r.created_at >= :from', { from: query.from })
    }
    if (query.to !== undefined) {
      qb.andWhere('r.created_at <= :to', { to: query.to })
    }

    const total = await qb.clone().getCount()
    const rows = await qb.skip(query.offset).take(query.limit).getMany()
    return { rows, total }
  }

  // ── 模式（observe / enforce）──────────────────────────────────────────────
  async findPolicyMode(
    policyKey: string,
    scopeKey: string,
    em?: EntityManager,
  ): Promise<PolicyModeEntity | null> {
    return this.manager(em)
      .getRepository(PolicyModeEntity)
      .findOne({ where: { policyKey, scopeKey } })
  }

  async listPolicyModes(policyKey?: string, em?: EntityManager): Promise<PolicyModeEntity[]> {
    const repo = this.manager(em).getRepository(PolicyModeEntity)
    return repo.find({
      ...(policyKey === undefined ? {} : { where: { policyKey } }),
      order: { policyKey: 'ASC', scopeKey: 'ASC' },
    })
  }

  async upsertPolicyMode(
    input: IUpsertModeInput,
    em?: EntityManager,
  ): Promise<PolicyModeEntity | null> {
    const repo = this.manager(em).getRepository(PolicyModeEntity)
    if (input.expectedVersion === 0) {
      try {
        await repo.insert({
          policyKey: input.policyKey,
          scopeKey: input.scopeKey,
          scope: input.scope as never,
          mode: input.mode,
          reason: input.reason,
          expiresAt: input.expiresAt,
          version: 1,
          updatedBy: input.updatedBy,
        })
      } catch (error) {
        if (isUniqueViolation(error)) return null
        throw error
      }
      return this.findPolicyMode(input.policyKey, input.scopeKey, em)
    }

    const result = await repo
      .createQueryBuilder()
      .update(PolicyModeEntity)
      .set({
        mode: input.mode,
        reason: input.reason,
        expiresAt: input.expiresAt,
        scope: input.scope as never,
        version: () => 'version + 1',
        updatedBy: input.updatedBy,
        updatedAt: () => 'now()',
      })
      .where('policy_key = :policyKey AND scope_key = :scopeKey AND version = :expectedVersion', {
        policyKey: input.policyKey,
        scopeKey: input.scopeKey,
        expectedVersion: input.expectedVersion,
      })
      .execute()

    if ((result.affected ?? 0) === 0) return null
    return this.findPolicyMode(input.policyKey, input.scopeKey, em)
  }
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { code?: unknown; driverError?: { code?: unknown } }
  return candidate.code === '23505' || candidate.driverError?.code === '23505'
}
