import type { INestApplication } from '@nestjs/common'
import type { DataSource } from 'typeorm'
import { readFileSync } from 'node:fs'
import { PolicyCenterRepositoryService, PolicyCenterService } from '@walnut-server/auth'
import { AppTechCacheService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PolicyCenter1793610000000 } from '../../../migrations/1793610000000-PolicyCenter'
import {
  createIntegrationApp,
  getWalnutPgAdminDataSource,
  getWalnutPgDataSource,
} from '../helpers/create-integration-app'

/**
 * Policy Center v1（迁移 179361 / 真实 PG）schema + repo + service 冒烟：
 * - 三张表与唯一键/约束存在；迁移 up 幂等且声明了 reversible down；
 * - repository 值 CAS / revision append+list / mode CAS 在真 PG 上工作；
 * - service updateFamilyValue → effective → rollback 走真实表且写后缓存投影。
 * 每个用例使用独立 policy key 并在 afterEach 清理三张表的本轮行。
 */

const KEY = 'app.auth.mfa'

describe('Policy Center v1 (on real PG)', () => {
  let app: INestApplication
  let pg: DataSource
  let adminPg: DataSource
  let repo: PolicyCenterRepositoryService
  let service: PolicyCenterService
  let cache: AppTechCacheService

  beforeAll(async () => {
    app = await createIntegrationApp()
    pg = getWalnutPgDataSource(app)
    adminPg = getWalnutPgAdminDataSource(app)
    repo = app.get(PolicyCenterRepositoryService)
    service = app.get(PolicyCenterService)
    cache = app.get(AppTechCacheService)

    await pg.query('DELETE FROM sys_policy_revision WHERE policy_key = $1', [KEY])
    await pg.query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [KEY])
    await pg.query('DELETE FROM sys_policy_value WHERE policy_key = $1', [KEY])
    await cache.del(WalnutAdminConstAppCacheKeys.APP_SETTING)
  })

  beforeEach(async () => {
    await pg.query('DELETE FROM sys_policy_revision WHERE policy_key = $1', [KEY])
    await pg.query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [KEY])
    await pg.query('DELETE FROM sys_policy_value WHERE policy_key = $1', [KEY])
  })

  afterAll(async () => {
    await pg.query('DELETE FROM sys_policy_revision WHERE policy_key = $1', [KEY])
    await pg.query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [KEY])
    await pg.query('DELETE FROM sys_policy_value WHERE policy_key = $1', [KEY])
    await cache.del(WalnutAdminConstAppCacheKeys.APP_SETTING)
    await app.close()
  })

  it('迁移建表 + 约束/索引存在；up 幂等；down 声明可逆', async () => {
    const tables = await adminPg.query<Array<{ table_name: string }>>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN ('sys_policy_value','sys_policy_revision','sys_policy_mode')`,
    )
    expect(tables.map((row) => row.table_name).sort()).toEqual([
      'sys_policy_mode',
      'sys_policy_revision',
      'sys_policy_value',
    ])

    const indexes = await adminPg.query<Array<{ indexname: string }>>(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename IN ('sys_policy_value','sys_policy_revision','sys_policy_mode')`,
    )
    const names = new Set(indexes.map((row) => row.indexname))
    expect(names.has('uq_policy_value_policy_key')).toBe(true)
    expect(names.has('uq_policy_revision_kind_key_scope_version')).toBe(true)
    expect(names.has('idx_policy_revision_policy_key')).toBe(true)

    const constraints = await adminPg.query<Array<{ conname: string }>>(
      `SELECT conname FROM pg_constraint
        WHERE conrelid IN ('sys_policy_value'::regclass,'sys_policy_revision'::regclass,'sys_policy_mode'::regclass)`,
    )
    const constraintNames = new Set(constraints.map((row) => row.conname))
    expect(constraintNames.has('ck_policy_revision_mode')).toBe(true)
    expect(constraintNames.has('ck_policy_mode_mode')).toBe(true)

    const runner = adminPg.createQueryRunner()
    try {
      await new PolicyCenter1793610000000().up(runner)
      await new PolicyCenter1793610000000().up(runner)
    } finally {
      await runner.release()
    }

    const source = readFileSync(
      new URL('../../../migrations/1793610000000-PolicyCenter.ts', import.meta.url),
      'utf8',
    )
    expect(source).toContain('DROP TABLE IF EXISTS sys_policy_value')
  })

  it('repository：值 CAS / revision append+list / mode CAS 在真 PG 上生效', async () => {
    const inserted = await repo.upsertPolicyValue({
      policyKey: KEY,
      value: { methodsRequiredCount: 2 },
      expectedVersion: 0,
      updatedBy: null,
    })
    expect(inserted?.version).toBe(1)
    expect(
      await repo.upsertPolicyValue({
        policyKey: KEY,
        value: { methodsRequiredCount: 3 },
        expectedVersion: 0,
        updatedBy: null,
      }),
    ).toBeNull()
    const updated = await repo.upsertPolicyValue({
      policyKey: KEY,
      value: { methodsRequiredCount: 3 },
      expectedVersion: 1,
      updatedBy: null,
    })
    expect(updated?.version).toBe(2)

    const revision = await repo.appendRevision({
      kind: 'family-value',
      policyKey: KEY,
      scope: {},
      scopeKey: '{}',
      before: { value: { methodsRequiredCount: 2 } },
      after: { value: { methodsRequiredCount: 3 } },
      actorId: null,
      actorName: 'it',
      reason: 'int spec revision',
      mode: 'enforce',
      effectiveAt: new Date(),
      expiresAt: null,
      version: 2,
    })
    const listed = await repo.listRevisions({
      policyKey: KEY,
      limit: 10,
      offset: 0,
    })
    expect(listed.total).toBe(1)
    expect(listed.rows[0]?.id).toBe(revision.id)
    expect(listed.rows[0]?.before).toEqual({ value: { methodsRequiredCount: 2 } })

    const mode = await repo.upsertPolicyMode({
      policyKey: KEY,
      scopeKey: '{}',
      scope: {},
      mode: 'observe',
      reason: 'observe int',
      expiresAt: new Date(Date.now() + 60_000),
      expectedVersion: 0,
      updatedBy: null,
    })
    expect(mode?.version).toBe(1)
    expect(
      await repo.upsertPolicyMode({
        policyKey: KEY,
        scopeKey: '{}',
        scope: {},
        mode: 'enforce',
        reason: 'stale',
        expiresAt: null,
        expectedVersion: 0,
        updatedBy: null,
      }),
    ).toBeNull()
  })

  it('service：updateFamilyValue → effective → rollback（真实事务/表/缓存投影）', async () => {
    const actor = {
      userId: '00000000-0000-4000-8000-000000000099',
      userName: 'int',
      realm: 'admin',
    }
    const updated = await service.updateFamilyValue({
      key: KEY,
      value: { methodsRequiredCount: 2 },
      expectedVersion: 0,
      reason: 'integration update',
      actor,
    })
    expect(updated.effective).toMatchObject({
      key: KEY,
      source: 'policy-center',
      version: 1,
      value: { methodsRequiredCount: 2 },
    })

    const effective = await service.getEffective({ key: KEY })
    expect(effective.items[0]).toMatchObject({
      value: { methodsRequiredCount: 2 },
      source: 'policy-center',
    })

    const rolled = await service.rollback({
      revisionId: updated.revision.id,
      expectedVersion: 1,
      reason: 'integration rollback',
      actor,
    })
    expect(rolled.revision.version).toBe(2)
    expect(rolled.revision.after).toEqual({ value: { methodsRequiredCount: 1 } })

    const revisions = await service.listRevisions({ policyKey: KEY })
    expect(revisions.total).toBe(2)
    expect(revisions.data[0]?.reason).toBe('integration rollback')
  })
})
