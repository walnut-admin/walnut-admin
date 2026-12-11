import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import type { SeedPermissionChainFixture } from '../helpers/seed-permissions'
import { randomUUID } from 'node:crypto'
import * as opaque from '@serenity-kit/opaque'
import { SysUserSharedService } from '@walnut-server/identity'
import { SystemPermissions } from '@walnut/contract'
import { DataScope } from '@walnut/contract/data-scope'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import {
  performHttpOpaqueLogin,
  registerRootUserFixture,
  WALNUT_DEFAULT_VISITOR_ROLE_UUID,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'
import { cleanupPermissionChainSeed, seedPermissionChainUser } from '../helpers/seed-permissions'

/**
 * 高角色/安全用户目标保护（真实 HTTP 全链）。
 *
 * 攻击面：持 `system:user:pass:update` + 数据权限 ALL 的非 root 管理员，若只按
 * 「描述符覆盖目标」判定，就能改/清 root 口令、重置 root 锁屏。统一判据
 * `DataScopeService.assertTargetUserProtected`：目标含 root/developer 或命中
 * safe user id → 仅 root 操作者可通过；自操作与普通目标不受影响。
 * 覆盖 OPAQUE 管理端改密 start/清密、锁屏重置、`SysUserCrudService.update`。
 */

describe('目标保护：非 root ALL 管理员不能操作 root 目标；root 操作者与普通目标不受影响', () => {
  let app: NestExpressApplication
  let actorClient: WalnutApiClient
  let rootClient: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []

  let actorFixture: SeedPermissionChainFixture
  let rootActorFixture: WalnutRootUserFixture
  let rootTargetFixture: WalnutRootUserFixture
  let normalTargetId = ''

  function registrationRequest(): string {
    return opaque.client.startRegistration({ password: `Target-${randomUUID()}#71` })
      .registrationRequest
  }

  async function updatePasswordStart(
    client: WalnutApiClient,
    targetId: string,
  ): Promise<{ code: number }> {
    const res = await client.root(
      'POST',
      client.apiPath('/auth/opaque/admin/password/update/start'),
      { id: targetId, start: registrationRequest() },
    )
    return { code: bodyOf(res).code }
  }

  beforeAll(async () => {
    app = await createApiApp()

    // 非 root 管理员：ALL 数据权限 + 口令管理 / 用户更新 / 锁屏重置权限点
    actorClient = await WalnutApiClient.create(app)
    deviceIds.push(actorClient.deviceId)
    actorFixture = await seedPermissionChainUser(app, actorClient.pgDataSource, {
      userNamePrefix: `p1-2-actor-${seed8}`,
      grantedPermissions: [
        SystemPermissions.USER.PASS.UPDATE,
        SystemPermissions.USER.PASS.CLEAR,
        SystemPermissions.USER.UPDATE,
        SystemPermissions.USER.DELETE,
        SystemPermissions.USER.LOCK.RESET,
      ],
      dataScope: DataScope.ALL,
    })
    actorClient.setAuth(await performHttpOpaqueLogin(actorClient, app, actorFixture))
    await actorClient.seedMfaVerifiedCache(actorFixture.userId)

    // root 操作者 + root 目标（两个独立用户，共用 seed root 角色行）
    rootClient = await WalnutApiClient.create(app)
    deviceIds.push(rootClient.deviceId)
    rootActorFixture = await registerRootUserFixture(
      app,
      rootClient.pgDataSource,
      `p1-2-root-actor-${seed8}`,
    )
    rootTargetFixture = await registerRootUserFixture(
      app,
      rootClient.pgDataSource,
      `p1-2-root-target-${seed8}`,
    )
    rootClient.setAuth(await performHttpOpaqueLogin(rootClient, app, rootActorFixture))
    await rootClient.seedMfaVerifiedCache(rootActorFixture.userId)

    // 普通目标：visitor 兜底角色，不在受保护集合内
    const userShared = app.get(SysUserSharedService)
    await actorClient.pgDataSource.query(
      'INSERT INTO sys_role (id, role_name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
      [WALNUT_DEFAULT_VISITOR_ROLE_UUID, `p1-2-visitor-${seed8}`],
    )
    const normalTarget = await userShared.createForAuthUser(
      { userName: `p1-2-normal-target-${seed8}` },
      actorClient.pgDataSource.manager,
    )
    normalTargetId = normalTarget.id
  })

  afterAll(async () => {
    if (actorClient !== undefined) {
      if (normalTargetId !== '') {
        await actorClient.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [normalTargetId])
      }

      if (rootActorFixture !== undefined && rootTargetFixture !== undefined) {
        await actorClient.pgDataSource.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [
          [rootActorFixture.userId, rootTargetFixture.userId],
        ])
        await actorClient.pgDataSource.query('DELETE FROM sys_role WHERE id = $1', [
          rootActorFixture.roleId,
        ])

        await cleanupPermissionChainSeed(actorClient, [actorFixture], deviceIds)
        await actorClient.cleanupWalnutCacheKeys(
          seed8,
          ...deviceIds,
          rootActorFixture.userId,
          rootTargetFixture.userId,
          normalTargetId,
        )
      }
    }
    await app?.close()
  })

  it('非 root + ALL：改 root 口令 update/start → 40105', async () => {
    expect((await updatePasswordStart(actorClient, rootTargetFixture.userId)).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
    )
  })

  it('非 root + ALL：清 root 口令 → 40105', async () => {
    const res = await actorClient.root(
      'POST',
      actorClient.apiPath('/auth/opaque/admin/password/clear'),
      { id: rootTargetFixture.userId },
    )
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })

  it('非 root + ALL：重置 root 锁屏 → 40105', async () => {
    const res = await actorClient.root(
      'PUT',
      actorClient.apiPath(`/system/user/lock/reset/${rootTargetFixture.userId}`),
    )
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })

  it('非 root + ALL：update root 账号安全字段（status）→ 40105，且不落库', async () => {
    const res = await actorClient.root(
      'PUT',
      actorClient.apiPath(`/system/user/${rootTargetFixture.userId}`),
      { status: false },
    )
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    const rows: Array<{ status: boolean }> = await actorClient.pgDataSource.query(
      'SELECT status FROM sys_user WHERE id = $1',
      [rootTargetFixture.userId],
    )
    expect(rows[0]?.status).toBe(true)
  })

  it('非 root + ALL：删除 root 账号 → 40105，且目标仍在', async () => {
    const res = await actorClient.root(
      'DELETE',
      actorClient.apiPath(`/system/user/${rootTargetFixture.userId}`),
    )
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    const rows: Array<{ id: string }> = await actorClient.pgDataSource.query(
      'SELECT id FROM sys_user WHERE id = $1',
      [rootTargetFixture.userId],
    )
    expect(rows).toHaveLength(1)
  })

  it('root 操作 root：改 root 口令 update/start → 20000', async () => {
    const res = await rootClient.root(
      'POST',
      rootClient.apiPath('/auth/opaque/admin/password/update/start'),
      { id: rootTargetFixture.userId, start: registrationRequest() },
    )
    expectOk(res, 'root updates another root password start')
    expect(typeof bodyOf<string>(res).data).toBe('string')
  })

  it('普通目标不受影响：非 root + ALL 改普通用户口令 update/start → 20000', async () => {
    const res = await actorClient.root(
      'POST',
      actorClient.apiPath('/auth/opaque/admin/password/update/start'),
      { id: normalTargetId, start: registrationRequest() },
    )
    expectOk(res, 'non-root updates normal target password start')
    expect(typeof bodyOf<string>(res).data).toBe('string')
  })

  it('普通目标不受影响：非 root + ALL 重置普通用户锁屏 → 20000', async () => {
    const res = await actorClient.root(
      'PUT',
      actorClient.apiPath(`/system/user/lock/reset/${normalTargetId}`),
    )
    expectOk(res, 'non-root resets normal target lock')
    expect(bodyOf<boolean>(res).data).toBe(true)
  })
})
