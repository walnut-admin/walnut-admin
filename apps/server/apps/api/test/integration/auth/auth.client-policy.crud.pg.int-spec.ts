import type { INestApplication } from '@nestjs/common'
import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import type { DataSource } from 'typeorm'
import {
  AuthClientPolicyAdminService,
  AuthClientPolicyRepositoryService,
  AuthClientPolicyService,
} from '@walnut-server/auth'
import { DBTransactionHooksStore } from '@walnut-server/db'
import {
  WalnutAdminExceptionDataStale,
  WalnutAdminExceptionRequestDataError,
} from '@walnut-server/exceptions/base/400'
import { ClientType } from '@walnut/contract'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createIntegrationApp, getWalnutPgAdminDataSource } from '../helpers/create-integration-app'

/**
 * 策略管理面真实 PG 判据（R2 批次 A）：
 * - 乐观锁 UPDATE 的 version+1 / updated_at / affected=0；
 * - after-commit 缓存失效（事务回滚时不得失效）；
 * - upsert 插入显式 NULL（继承），不是 DDL 默认值。
 */

const CLIENT_TYPE = ClientType.ADMIN_DESKTOP

function actor(ct: 'admin-web' | 'admin-desktop' = 'admin-web'): IWalnutAdminAccessTokenPayload {
  return {
    userName: 'it-policy-crud',
    userId: '00000000-0000-4000-8000-0000000000c1',
    roleIds: [],
    roleNames: ['developer'],
    currentRole: null,
    roleMode: 'combinable',
    currentRoleName: 'developer',
    realm: 'admin',
    ct,
    mfaSetup: true,
    mfaVerified: true,
  }
}

describe('auth_client_policy 管理面（真实 PG）', () => {
  let app: INestApplication
  let pgDataSource: DataSource
  let repo: AuthClientPolicyRepositoryService
  let policyService: AuthClientPolicyService
  let adminService: AuthClientPolicyAdminService

  async function resetRows(): Promise<void> {
    // 策略表是全局配置：删掉本 spec 可能改过的行，再按 当前基线重种 8 行
    // （配置全 NULL 继承；八行全部启用；app×Web 已启用）。
    await pgDataSource.query('DELETE FROM auth_client_policy')
    // 行版本重新从 1 开始；清除 Policy Center revision，避免 (kind, key, scope, version)
    // 唯一键与上一轮提交的 revision 相撞。
    await pgDataSource.query(
      "DELETE FROM sys_policy_revision WHERE policy_key = 'auth.client-policy'",
    )
    await pgDataSource.query(
      `INSERT INTO auth_client_policy
         (realm, client_type, allow_concurrent, share_token, max_sessions, on_new_login,
          replace_scope, absolute_ttl_seconds, require_device, require_sign,
          require_cap, require_mfa, allowed_login_channels, require_mfa_setup, status, version)
       VALUES
         ('admin', 'admin-web', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
         ('admin', 'admin-desktop', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
         ('admin', 'miniapp', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
         ('admin', 'mobile-app', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
         ('app', 'admin-web', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
         ('app', 'admin-desktop', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
         ('app', 'miniapp', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
         ('app', 'mobile-app', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1)`,
    )
    // 179349（小程序微信）的显式档位：本批不拥有、但要恢复成集成库基线
    await pgDataSource.query(
      `UPDATE auth_client_policy
          SET on_new_login = 'replace'
        WHERE realm = 'app' AND client_type = 'miniapp'`,
    )
    policyService.invalidate()
  }

  beforeAll(async () => {
    app = await createIntegrationApp()
    pgDataSource = getWalnutPgAdminDataSource(app)
    repo = app.get(AuthClientPolicyRepositoryService)
    policyService = app.get(AuthClientPolicyService)
    adminService = app.get(AuthClientPolicyAdminService)
  })

  afterEach(async () => {
    await resetRows()
  })

  afterAll(async () => {
    await app.close()
  })

  it('repo 乐观锁 UPDATE：version+1、updated_at 变化、同版本第二次 affected=0', async () => {
    const before = await repo.findByRealmAndClientType('admin', CLIENT_TYPE)
    expect(before).not.toBeNull()
    const beforeVersion = before!.version
    const beforeUpdatedAt = before!.updatedAt.getTime()

    const updated = await repo.updateByRealmAndClientTypeWithVersion(
      'admin',
      CLIENT_TYPE,
      { maxSessions: 7 },
      beforeVersion,
    )
    expect(updated).not.toBeNull()
    expect(updated!.version).toBe(beforeVersion + 1)
    expect(updated!.maxSessions).toBe(7)
    expect(updated!.updatedAt.getTime()).toBeGreaterThanOrEqual(beforeUpdatedAt)

    const stale = await repo.updateByRealmAndClientTypeWithVersion(
      'admin',
      CLIENT_TYPE,
      { maxSessions: 8 },
      beforeVersion,
    )
    expect(stale).toBeNull()
  })

  it('写后 after-commit 失效缓存：同一 service 实例立即读到新值', async () => {
    // 先读一次把当前值（默认 5）放进 60s 缓存
    expect((await policyService.resolveByClientType(CLIENT_TYPE)).maxSessions).toBe(5)

    const current = await repo.findByRealmAndClientType('admin', CLIENT_TYPE)
    const view = await adminService.update(
      'admin',
      CLIENT_TYPE,
      { maxSessions: 8 },
      current!.version,
      'integration cache invalidation',
      actor(),
    )

    expect(view.version).toBe(current!.version + 1)
    expect((await policyService.resolveByClientType(CLIENT_TYPE)).maxSessions).toBe(8)
  })

  it('事务回滚不失效缓存：after-commit 钩子只在提交后执行', async () => {
    const current = await repo.findByRealmAndClientType('admin', CLIENT_TYPE)

    // 先建立缓存（默认 5）
    expect((await policyService.resolveByClientType(CLIENT_TYPE)).maxSessions).toBe(5)

    const runner = pgDataSource.createQueryRunner()
    await runner.connect()
    await runner.startTransaction()

    const hooks: Array<() => Promise<void>> = []

    try {
      await DBTransactionHooksStore.run(hooks, async () => {
        await adminService.update(
          'admin',
          CLIENT_TYPE,
          { maxSessions: 9 },
          current!.version,
          'rollback should not invalidate',
          actor(),
          runner.manager,
        )
      })

      expect(hooks).toHaveLength(1)
      // 事务内回滚前：缓存仍是旧值（钩子未执行）
      expect((await policyService.resolveByClientType(CLIENT_TYPE)).maxSessions).toBe(5)
    } finally {
      await runner.rollbackTransaction()
      await runner.release()
    }

    // 回滚后仍未执行钩子 → 缓存保持旧值，DB 也未变
    expect((await policyService.resolveByClientType(CLIENT_TYPE)).maxSessions).toBe(5)
    const row = await repo.findByRealmAndClientType('admin', CLIENT_TYPE)
    expect(row!.maxSessions).toBeNull()
  })

  it('事务提交后执行钩子：缓存失效、审计事件发出', async () => {
    // 用 fake audit 捕获事件，避免依赖全局 AuthAuditService 单例计数
    const audit = { emit: vi.fn() }
    const service = new AuthClientPolicyAdminService(policyService, repo, audit as never)

    const current = await repo.findByRealmAndClientType('admin', CLIENT_TYPE)
    expect((await policyService.resolveByClientType(CLIENT_TYPE)).maxSessions).toBe(5)

    const runner = pgDataSource.createQueryRunner()
    await runner.connect()
    await runner.startTransaction()

    const hooks: Array<() => Promise<void>> = []

    try {
      await DBTransactionHooksStore.run(hooks, async () => {
        await service.update(
          'admin',
          CLIENT_TYPE,
          { maxSessions: 6 },
          current!.version,
          'commit should invalidate cache',
          actor(),
          runner.manager,
        )
      })
      await runner.commitTransaction()
    } finally {
      await runner.release()
    }

    // 模拟 WalnutTxInterceptor 的 after-commit 执行
    for (const hook of hooks) {
      await hook()
    }

    expect((await policyService.resolveByClientType(CLIENT_TYPE)).maxSessions).toBe(6)
    expect(audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'policy_update',
        clientType: CLIENT_TYPE,
        reason: 'commit should invalidate cache',
      }),
    )
  })

  it('缺行 upsert：显式 NULL 继承，不落 DDL 默认值', async () => {
    await pgDataSource.query(
      'DELETE FROM auth_client_policy WHERE realm = $1 AND client_type = $2',
      ['admin', CLIENT_TYPE],
    )
    policyService.invalidate()

    const view = await adminService.update(
      'admin',
      CLIENT_TYPE,
      { maxSessions: 3 },
      0,
      'upsert with inherited defaults',
      actor(),
    )

    expect(view).toMatchObject({ maxSessions: 3, version: 1, status: true })

    const row = await repo.findByRealmAndClientType('admin', CLIENT_TYPE)
    expect(row).toMatchObject({
      maxSessions: 3,
      allowConcurrent: null,
      shareToken: null,
      onNewLogin: null,
      replaceScope: null,
      absoluteTtlSeconds: null,
      requireDevice: null,
      requireSign: null,
      requireCap: null,
      requireMfa: null,
      allowedLoginChannels: null,
      requireMfaSetup: null,
      status: true,
      version: 1,
    })
  })

  it('自锁保护并发：同时停用两个 admin 端，恰一路被拒（跨行 FOR UPDATE 串行化）', async () => {
    await resetRows()
    // admin realm 现在有四个端（K7c 启用 miniapp / mobile-app）。先停用两个原生端，
    // 让「至少保留一个 admin 端」的判定回到 web / desktop 两个候选；否则它们是额外
    // 可用端，并发停用 web + desktop 会被分别放行。
    await pgDataSource.query(
      `UPDATE auth_client_policy SET status = false
        WHERE client_type IN ('miniapp', 'mobile-app')`,
    )

    const desktop = await repo.findByRealmAndClientType('admin', ClientType.ADMIN_DESKTOP)
    const web = await repo.findByRealmAndClientType('admin', ClientType.ADMIN_WEB)
    expect(desktop?.status).toBe(true)
    expect(web?.status).toBe(true)

    const runnerA = pgDataSource.createQueryRunner()
    const runnerB = pgDataSource.createQueryRunner()
    await runnerA.connect()
    await runnerB.connect()

    try {
      await runnerA.startTransaction()
      // A（admin-web 请求端）停用 admin-desktop：事务内完成，但不提交
      await adminService.updateStatus(
        'admin',
        ClientType.ADMIN_DESKTOP,
        false,
        desktop!.version,
        'race disable desktop',
        actor('admin-web'),
        runnerA.manager,
      )

      await runnerB.startTransaction()
      // B（admin-desktop 请求端）并发停用 admin-web：必须阻塞在 realm 行锁上；
      // A 提交后 B 重读到「desktop 已停用」→ 40099，否则两个端同时被停用（管理面自锁）。
      const bPromise = adminService.updateStatus(
        'admin',
        ClientType.ADMIN_WEB,
        false,
        web!.version,
        'race disable web',
        actor('admin-desktop'),
        runnerB.manager,
      )
      bPromise.catch(() => undefined)

      const probe = await Promise.race([
        bPromise.then(
          () => 'settled' as const,
          () => 'settled' as const,
        ),
        new Promise<'blocked'>((resolve) => setTimeout(resolve, 300, 'blocked')),
      ])
      expect(probe, 'B 必须阻塞在 realm 行锁上（无跨行锁时会立刻成功）').toBe('blocked')

      await runnerA.commitTransaction()

      await expect(bPromise).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    } finally {
      if (runnerA.isTransactionActive) await runnerA.rollbackTransaction()
      if (runnerB.isTransactionActive) await runnerB.rollbackTransaction()
      await runnerA.release()
      await runnerB.release()
    }

    const afterDesktop = await repo.findByRealmAndClientType('admin', ClientType.ADMIN_DESKTOP)
    const afterWeb = await repo.findByRealmAndClientType('admin', ClientType.ADMIN_WEB)
    expect(afterDesktop?.status).toBe(false)
    expect(afterWeb?.status).toBe(true)
  })

  it('缺行 upsert 真并发：两事务同 expectedVersion=0 撞唯一键，恰一成功、另一 40003（R2-12）', async () => {
    await pgDataSource.query(
      'DELETE FROM auth_client_policy WHERE realm = $1 AND client_type = $2',
      ['admin', CLIENT_TYPE],
    )
    policyService.invalidate()

    const runnerA = pgDataSource.createQueryRunner()
    const runnerB = pgDataSource.createQueryRunner()
    await runnerA.connect()
    await runnerB.connect()

    try {
      await runnerA.startTransaction()
      await adminService.update(
        'admin',
        CLIENT_TYPE,
        { maxSessions: 4 },
        0,
        'upsert race a',
        actor(),
        runnerA.manager,
      )

      await runnerB.startTransaction()
      const bPromise = adminService.update(
        'admin',
        CLIENT_TYPE,
        { maxSessions: 5 },
        0,
        'upsert race b',
        actor(),
        runnerB.manager,
      )
      bPromise.catch(() => undefined)

      const probe = await Promise.race([
        bPromise.then(
          () => 'settled' as const,
          () => 'settled' as const,
        ),
        new Promise<'blocked'>((resolve) => setTimeout(resolve, 300, 'blocked')),
      ])
      expect(probe, 'B 必须阻塞在唯一索引上（无真并发时不会看到等待）').toBe('blocked')

      await runnerA.commitTransaction()

      await expect(bPromise).rejects.toBeInstanceOf(WalnutAdminExceptionDataStale)
    } finally {
      if (runnerA.isTransactionActive) await runnerA.rollbackTransaction()
      if (runnerB.isTransactionActive) await runnerB.rollbackTransaction()
      await runnerA.release()
      await runnerB.release()
    }

    const row = await repo.findByRealmAndClientType('admin', CLIENT_TYPE)
    expect(row).toMatchObject({ maxSessions: 4, version: 1 })
  })
})
