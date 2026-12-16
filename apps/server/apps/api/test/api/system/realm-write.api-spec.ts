import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import type { SeedPermissionChainFixture } from '../helpers/seed-permissions'
import { randomUUID } from 'node:crypto'
import { AppTechCacheAuthzService } from '@walnut-server/cache'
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
  let visitorApi: WalnutApiClient
  let rootFixture: WalnutRootUserFixture
  let actorFixture: SeedPermissionChainFixture
  let visitorFixture: WalnutRootUserFixture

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
      grantedPermissions: [
        SystemPermissions.ROLE.CREATE,
        SystemPermissions.ROLE.UPDATE,
        SystemPermissions.MENU.CREATE,
        SystemPermissions.MENU.UPDATE,
        SystemPermissions.MENU.DELETE,
      ],
    })
    actorApi.setAuth(await performHttpOpaqueLogin(actorApi, app, actorFixture))
    await actorApi.seedMfaVerifiedCache(actorFixture.userId)

    // visitor 会话（用于可见性变更后的只读权限刷新）：复用种子 visitor 角色
    visitorApi = await WalnutApiClient.create(app)
    visitorFixture = await registerRootUserFixture(
      app,
      visitorApi.pgDataSource,
      `realm-vis-${seed8}`,
    )
    const visitorRoleRows: Array<{ id: string }> = await visitorApi.pgDataSource.query(
      "SELECT id FROM sys_role WHERE role_name = 'visitor' AND realm = 'admin' LIMIT 1",
    )
    const visitorRoleId = visitorRoleRows[0]?.id
    if (visitorRoleId === undefined) {
      throw new Error('[realm-write.api-spec] seed 缺少 visitor 角色')
    }
    await visitorApi.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [
      visitorFixture.userId,
    ])
    await visitorApi.pgDataSource.query(
      'INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)',
      [visitorFixture.userId, visitorRoleId],
    )
    await visitorApi.pgDataSource.query(
      "UPDATE sys_user SET role_mode = 'combinable', current_role_id = $2, mfa_setup = true WHERE id = $1",
      [visitorFixture.userId, visitorRoleId],
    )
    visitorApi.setAuth(await performHttpOpaqueLogin(visitorApi, app, visitorFixture))
    await visitorApi.seedMfaVerifiedCache(visitorFixture.userId)
  })

  afterAll(async () => {
    if (app !== undefined) {
      await rootApi.pgDataSource.query('DELETE FROM sys_role WHERE role_name LIKE $1', [
        `${rolePrefix}%`,
      ])
      await rootApi.pgDataSource.query('DELETE FROM sys_menu WHERE name LIKE $1', [`${menuName}%`])
      await rootApi.pgDataSource.query("DELETE FROM sys_deleted WHERE content->>'name' LIKE $1", [
        `${menuName}%`,
      ])
      await cleanupPermissionChainSeed(
        actorApi,
        [actorFixture],
        [actorApi.deviceId, rootApi.deviceId, visitorApi.deviceId],
      )
      await rootApi.pgDataSource.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [
        [rootFixture.userId, visitorFixture.userId],
      ])
      await cleanupRootUserFixture(rootApi.pgDataSource, rootFixture)
      await cleanupRootUserFixture(rootApi.pgDataSource, visitorFixture)
      await rootApi.cleanupWalnutCacheKeys(
        seed8,
        rootApi.deviceId,
        visitorApi.deviceId,
        rootFixture.userId,
        visitorFixture.userId,
      )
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

  it('BE-09：非 root 更新 app realm 角色 → 40000；root 更新放行', async () => {
    const createdRes = await rootApi.root('POST', rootApi.apiPath('/system/role'), {
      roleName: `${rolePrefix}-upd-app`,
      description: 'app role for update guard',
      order: 1,
      status: true,
      realm: 'app',
    })
    expectOk(createdRes, 'root create app realm role for update')
    const createdId = bodyOf<RealmRow>(createdRes).data.id

    const denied = await actorApi.root('PUT', actorApi.apiPath(`/system/role/${createdId}`), {
      description: 'non-root cannot update app role',
    })
    expect(bodyOf(denied).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    const afterDenied: Array<{ description: string }> = await actorApi.pgDataSource.query(
      'SELECT description FROM sys_role WHERE id = $1',
      [createdId],
    )
    expect(afterDenied[0]?.description).toBe('app role for update guard')

    const allowed = await rootApi.root('PUT', rootApi.apiPath(`/system/role/${createdId}`), {
      description: 'root updated app role',
    })
    expectOk(allowed, 'root update app realm role')

    const afterAllowed: Array<{ description: string }> = await rootApi.pgDataSource.query(
      'SELECT description FROM sys_role WHERE id = $1',
      [createdId],
    )
    expect(afterAllowed[0]?.description).toBe('root updated app role')
  })

  it('BE-09：非 root 更新 / 删除 app realm 菜单 → 40000；root 放行', async () => {
    const createdRes = await rootApi.root('POST', rootApi.apiPath('/system/menu'), {
      type: 'catalog',
      name: `${menuName}-app-mut`,
      title: 'menu.title.realm-write.app-mut',
      realm: 'app',
    })
    expectOk(createdRes, 'root create app realm menu for mutation')
    const createdId = bodyOf<RealmRow>(createdRes).data.id

    const deniedUpdate = await actorApi.root('PUT', actorApi.apiPath(`/system/menu/${createdId}`), {
      title: 'menu.title.realm-write.non-root',
    })
    expect(bodyOf(deniedUpdate).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    const allowedUpdate = await rootApi.root('PUT', rootApi.apiPath(`/system/menu/${createdId}`), {
      title: 'menu.title.realm-write.root',
    })
    expectOk(allowedUpdate, 'root update app realm menu')

    const deniedDelete = await actorApi.root(
      'DELETE',
      actorApi.apiPath(`/system/menu/${createdId}`),
    )
    expect(bodyOf(deniedDelete).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    const stillThere: Array<{ c: number }> = await actorApi.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_menu WHERE id = $1',
      [createdId],
    )
    expect(stillThere[0]?.c).toBe(1)

    const allowedDelete = await rootApi.root('DELETE', rootApi.apiPath(`/system/menu/${createdId}`))
    expectOk(allowedDelete, 'root delete app realm menu')
  })

  it('BE-09：菜单可见性变更后 visitor 派生只读权限刷新 + authz 世代 bump', async () => {
    const listenerPermission = `apispec${seed8}:list`
    const createdRes = await rootApi.root('POST', rootApi.apiPath('/system/menu'), {
      type: 'element',
      name: `${menuName}-vis`,
      title: 'menu.title.realm-write.vis',
      meta: { permission: listenerPermission, show: true, status: true },
    })
    expectOk(createdRes, 'root create visitor-visible element menu')
    const createdId = bodyOf<RealmRow>(createdRes).data.id

    const readPermissions = async (): Promise<string[]> => {
      const res = await visitorApi.root('GET', visitorApi.apiPath('/auth/permissions'))
      expectOk(res, 'visitor auth permissions')
      return bodyOf<{ permissionStrings: string[] }>(res).data.permissionStrings
    }

    expect(await readPermissions()).toContain(listenerPermission)

    const authz = app.get(AppTechCacheAuthzService)
    const generationBefore = await authz.getGeneration()

    const updateRes = await rootApi.root('PUT', rootApi.apiPath(`/system/menu/${createdId}`), {
      meta: { permission: listenerPermission, show: false, status: true },
    })
    expectOk(updateRes, 'hide visitor-visible menu')

    const generationAfter = await authz.getGeneration()
    expect(generationAfter).toBe((generationBefore ?? 0) + 1)
    expect(await readPermissions()).not.toContain(listenerPermission)
  })
})
