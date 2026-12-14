import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import type { SeedPermissionChainFixture } from '../helpers/seed-permissions'
import { randomUUID } from 'node:crypto'
import { SystemPermissions } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'
import { cleanupPermissionChainSeed, seedPermissionChainUser } from '../helpers/seed-permissions'

/**
 * realm 写路径（真实 HTTP 全链）。
 *
 * 判据：
 * 1. root 可以创建 **app realm** 的角色/菜单（显式 `realm`），落库不塌回 admin；
 * 2. `uq_menu_name` 从全局唯一改为 `(realm, name)`：admin 与 app 可并存同名菜单；
 * 3. 非 root 只能写 admin realm：带 `realm: 'app'` 的 create 必须是业务拒绝（40000），
 *    不是 DTO 白名单的 40099；同请求改成 `realm: 'admin'` 必须成功。
 */

interface RealmRow {
  id: string
  realm?: string
}

describe('realm 写路径：root 可写 app realm / 非 root 不可跨域', () => {
  let app: NestExpressApplication
  let rootApi: WalnutApiClient
  let actorApi: WalnutApiClient
  let rootFixture: WalnutRootUserFixture
  let actorFixture: SeedPermissionChainFixture

  const seed8 = randomUUID().slice(0, 8)
  const rolePrefix = `realm-write-role-${seed8}`
  const menuName = `realm-write-menu-${seed8}`

  beforeAll(async () => {
    app = await createApiApp()

    rootApi = await WalnutApiClient.create(app)
    rootFixture = await registerRootUserFixture(app, rootApi.pgDataSource, `realm-root-${seed8}`)
    rootApi.setAuth(await performHttpOpaqueLogin(rootApi, app, rootFixture))
    await rootApi.seedMfaVerifiedCache(rootFixture.userId)

    actorApi = await WalnutApiClient.create(app)
    actorFixture = await seedPermissionChainUser(app, actorApi.pgDataSource, {
      userNamePrefix: `realm-actor-${seed8}`,
      grantedPermissions: [SystemPermissions.ROLE.CREATE, SystemPermissions.MENU.CREATE],
    })
    actorApi.setAuth(await performHttpOpaqueLogin(actorApi, app, actorFixture))
    await actorApi.seedMfaVerifiedCache(actorFixture.userId)
  })

  afterAll(async () => {
    if (app !== undefined) {
      await rootApi.pgDataSource.query('DELETE FROM sys_role WHERE role_name LIKE $1', [
        `${rolePrefix}%`,
      ])
      await rootApi.pgDataSource.query('DELETE FROM sys_menu WHERE name = $1', [menuName])
      await cleanupPermissionChainSeed(
        actorApi,
        [actorFixture],
        [actorApi.deviceId, rootApi.deviceId],
      )
      await rootApi.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [rootFixture.userId])
      await cleanupRootUserFixture(rootApi.pgDataSource, rootFixture)
      await rootApi.cleanupWalnutCacheKeys(seed8, rootApi.deviceId, rootFixture.userId)
    }
    await app?.close()
  })

  it('root 创建 app realm 角色 → 落库 realm=app', async () => {
    const res = await rootApi.root('POST', rootApi.apiPath('/system/role'), {
      roleName: `${rolePrefix}-app`,
      description: 'app realm role',
      order: 1,
      status: true,
      realm: 'app',
    })
    expectOk(res, 'root create app realm role')

    const created = bodyOf<RealmRow>(res).data
    expect(created.realm).toBe('app')

    const rows: RealmRow[] = await rootApi.pgDataSource.query(
      'SELECT id, realm FROM sys_role WHERE id = $1',
      [created.id],
    )
    expect(rows[0]?.realm).toBe('app')
  })

  it('root 创建 app realm 菜单，与 admin 同名菜单并存（uq_menu_name → (realm,name)）', async () => {
    for (const realm of ['admin', 'app'] as const) {
      const res = await rootApi.root('POST', rootApi.apiPath('/system/menu'), {
        type: 'catalog',
        name: menuName,
        realm,
      })
      expectOk(res, `root create ${realm} realm menu`)
      expect(bodyOf<RealmRow>(res).data.realm).toBe(realm)
    }

    const rows: RealmRow[] = await rootApi.pgDataSource.query(
      'SELECT realm FROM sys_menu WHERE name = $1 ORDER BY realm',
      [menuName],
    )
    expect(rows.map((row) => row.realm)).toEqual(['admin', 'app'])
  })

  it('非 root 带 realm=app 创建角色 → 40000（业务拒绝，不是 DTO 白名单 40099）', async () => {
    const res = await actorApi.root('POST', actorApi.apiPath('/system/role'), {
      roleName: `${rolePrefix}-nope`,
      description: 'should be rejected',
      order: 1,
      status: true,
      realm: 'app',
    })

    const body = bodyOf(res)
    expect(body.code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    const rows: Array<{ c: number }> = await actorApi.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_role WHERE role_name = $1',
      [`${rolePrefix}-nope`],
    )
    expect(rows[0]?.c).toBe(0)
  })

  it('非 root 带 realm=admin 创建角色 → 成功（默认域不受限）', async () => {
    const res = await actorApi.root('POST', actorApi.apiPath('/system/role'), {
      roleName: `${rolePrefix}-admin`,
      description: 'admin realm role by non-root',
      order: 1,
      status: true,
      realm: 'admin',
    })
    expectOk(res, 'non-root create admin realm role')

    const created = bodyOf<RealmRow>(res).data
    const rows: RealmRow[] = await actorApi.pgDataSource.query(
      'SELECT realm FROM sys_role WHERE id = $1',
      [created.id],
    )
    expect(rows[0]?.realm).toBe('admin')
  })

  it('非 root 带 realm=app 创建菜单 → 40000', async () => {
    const res = await actorApi.root('POST', actorApi.apiPath('/system/menu'), {
      type: 'catalog',
      name: `${menuName}-nope`,
      realm: 'app',
    })

    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
  })
})
