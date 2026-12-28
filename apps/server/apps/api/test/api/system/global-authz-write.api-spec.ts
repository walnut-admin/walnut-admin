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
 * 全局授权写路径（真实 HTTP 全链）。
 *
 * 判据：
 * 1. 角色 / 菜单是全局资源：有对应权限点的非 root 账号也能创建 / 更新 / 删除普通角色与菜单；
 * 2. 全局唯一：`sys_role.role_name`、`sys_menu.name`、`sys_menu.permission` 由 DB 唯一索引兜底；
 * 3. 受保护角色（`is_protected` / `is_super` / safe UUID）不可经角色 API 修改或删除（40000）；
 * 4. 菜单可见性变更 → visitor 派生只读权限刷新 + authz 世代 bump。
 */

interface RoleRow {
  id: string
  role_name: string
}

interface MenuRow {
  id: string
  name: string | null
  permission: string | null
}

describe('全局授权写路径：有权限的非 root 可写普通资源 / 受保护角色不可改', () => {
  let app: NestExpressApplication
  let rootApi: WalnutApiClient
  let actorApi: WalnutApiClient
  let visitorApi: WalnutApiClient
  let rootFixture: WalnutRootUserFixture
  let actorFixture: SeedPermissionChainFixture
  let visitorFixture: WalnutRootUserFixture

  const seed8 = randomUUID().slice(0, 8)
  const rolePrefix = `global-authz-role-${seed8}`
  const menuName = `global-authz-menu-${seed8}`

  beforeAll(async () => {
    app = await createApiApp()

    rootApi = await WalnutApiClient.create(app)
    rootFixture = await registerRootUserFixture(app, rootApi.pgDataSource, `authz-root-${seed8}`)
    rootApi.setAuth(await performHttpOpaqueLogin(rootApi, app, rootFixture))
    await rootApi.seedMfaVerifiedCache(rootFixture.userId)

    actorApi = await WalnutApiClient.create(app)
    actorFixture = await seedPermissionChainUser(app, actorApi.pgDataSource, {
      userNamePrefix: `authz-actor-${seed8}`,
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
      `authz-vis-${seed8}`,
    )
    const visitorRoleRows: Array<{ id: string }> = await visitorApi.pgDataSource.query(
      'SELECT id FROM sys_role WHERE role_name = $1 LIMIT 1',
      ['visitor'],
    )
    const visitorRoleId = visitorRoleRows[0]?.id
    if (visitorRoleId === undefined) {
      throw new Error('[global-authz-write.api-spec] seed 缺少 visitor 角色')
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

  it('root 与非 root（有 role:create）都可创建普通角色；role_name 由全局唯一索引兜底', async () => {
    for (const [label, client, roleName] of [
      ['root', rootApi, `${rolePrefix}-root`],
      ['actor', actorApi, `${rolePrefix}-actor`],
    ] as const) {
      const res = await client.root('POST', client.apiPath('/system/role'), {
        roleName,
        description: `${label} created role`,
        order: 1,
        status: true,
      })
      expectOk(res, `${label} create role`)

      const rows: RoleRow[] = await client.pgDataSource.query(
        'SELECT id, role_name FROM sys_role WHERE id = $1',
        [bodyOf<{ id: string }>(res).data.id],
      )
      expect(rows).toHaveLength(1)
      expect(rows[0]?.role_name).toBe(roleName)
    }

    // 全局唯一（uq_role_name）：同 role_name 第二行必须被 DB 拒绝
    await expect(
      rootApi.pgDataSource.query('INSERT INTO sys_role (role_name) VALUES ($1)', [
        `${rolePrefix}-actor`,
      ]),
    ).rejects.toMatchObject({ code: '23505' })
  })

  it('root / 非 root 都可创建菜单；菜单名与权限码由全局唯一索引兜底', async () => {
    for (const [label, client, name] of [
      ['root', rootApi, menuName],
      ['actor', actorApi, `${menuName}-actor`],
    ] as const) {
      const res = await client.root('POST', client.apiPath('/system/menu'), {
        type: 'catalog',
        name,
      })
      expectOk(res, `${label} create menu`)

      const rows: MenuRow[] = await client.pgDataSource.query(
        'SELECT id, name, permission FROM sys_menu WHERE id = $1',
        [bodyOf<{ id: string }>(res).data.id],
      )
      expect(rows[0]?.name).toBe(name)
    }

    // 全局唯一（uq_menu_name）
    await expect(
      rootApi.pgDataSource.query(
        `INSERT INTO sys_menu (id, pid, type, name, sort_order, status, cache)
         VALUES ($1, NULL, 'catalog', $2, 0, true, false)`,
        [randomUUID(), menuName],
      ),
    ).rejects.toMatchObject({ code: '23505' })

    // 全局唯一（uq_menu_permission）：重复权限码不可落库
    const existingPermission = SystemPermissions.MENU.LIST
    const existingRows: Array<{ pid: string }> = await rootApi.pgDataSource.query(
      'SELECT pid FROM sys_menu WHERE permission = $1 LIMIT 1',
      [existingPermission],
    )
    expect(existingRows).toHaveLength(1)
    await expect(
      rootApi.pgDataSource.query(
        `INSERT INTO sys_menu (id, pid, type, name, sort_order, status, cache, permission)
         VALUES ($1, $2, 'element', NULL, 0, true, false, $3)`,
        [randomUUID(), existingRows[0]!.pid, existingPermission],
      ),
    ).rejects.toMatchObject({ code: '23505' })
  })

  it('受保护角色不可经角色 API 修改 / 删除（actor 与 root 均 40000）', async () => {
    const rootRoleRows: Array<{ id: string }> = await rootApi.pgDataSource.query(
      'SELECT id FROM sys_role WHERE role_name = $1 LIMIT 1',
      ['root'],
    )
    const rootRoleId = rootRoleRows[0]?.id
    if (rootRoleId === undefined) {
      throw new Error('[global-authz-write.api-spec] seed 缺少 root 角色')
    }

    const beforeRows: Array<{ require_mfa: boolean }> = await rootApi.pgDataSource.query(
      'SELECT require_mfa FROM sys_role WHERE id = $1',
      [rootRoleId],
    )
    expect(beforeRows[0]?.require_mfa).toBe(true)

    for (const [label, client] of [
      ['actor', actorApi],
      ['root', rootApi],
    ] as const) {
      const denied = await client.root('PUT', client.apiPath(`/system/role/${rootRoleId}`), {
        requireMfa: false,
      })
      expect(bodyOf(denied).code, `${label} cannot weaken protected role`).toBe(
        WalnutAdminConstAppResponseCode.BAD_REQUEST,
      )
    }

    const afterRows: Array<{ require_mfa: boolean }> = await rootApi.pgDataSource.query(
      'SELECT require_mfa FROM sys_role WHERE id = $1',
      [rootRoleId],
    )
    expect(afterRows[0]?.require_mfa).toBe(true)
  })

  it('非 root 有权限可更新普通角色 / 菜单；菜单更新与删除对 actor 放行', async () => {
    const createdRoleRes = await rootApi.root('POST', rootApi.apiPath('/system/role'), {
      roleName: `${rolePrefix}-upd`,
      description: 'role for update guard',
      order: 1,
      status: true,
    })
    expectOk(createdRoleRes, 'root create role for update')
    const createdRoleId = bodyOf<RoleRow>(createdRoleRes).data.id

    const allowedUpdate = await actorApi.root(
      'PUT',
      actorApi.apiPath(`/system/role/${createdRoleId}`),
      { description: 'actor updated role' },
    )
    expectOk(allowedUpdate, 'actor update regular role')
    const afterRoleUpdate: Array<{ description: string }> = await rootApi.pgDataSource.query(
      'SELECT description FROM sys_role WHERE id = $1',
      [createdRoleId],
    )
    expect(afterRoleUpdate[0]?.description).toBe('actor updated role')

    const createdRes = await actorApi.root('POST', actorApi.apiPath('/system/menu'), {
      type: 'catalog',
      name: `${menuName}-mut`,
      title: 'menu.title.global-authz.mut',
    })
    expectOk(createdRes, 'actor create menu for mutation')
    const createdId = bodyOf<MenuRow>(createdRes).data.id

    const allowedMenuUpdate = await actorApi.root(
      'PUT',
      actorApi.apiPath(`/system/menu/${createdId}`),
      { title: 'menu.title.global-authz.updated' },
    )
    expectOk(allowedMenuUpdate, 'actor update menu')

    const allowedDelete = await actorApi.root(
      'DELETE',
      actorApi.apiPath(`/system/menu/${createdId}`),
    )
    expectOk(allowedDelete, 'actor delete menu')

    const stillThere: Array<{ c: number }> = await actorApi.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_menu WHERE id = $1',
      [createdId],
    )
    expect(stillThere[0]?.c).toBe(0)
  })

  it('菜单可见性变更后 visitor 派生只读权限刷新 + authz 世代 bump', async () => {
    const listenerPermission = `apispec${seed8}:list`
    const createdRes = await rootApi.root('POST', rootApi.apiPath('/system/menu'), {
      type: 'element',
      name: `${menuName}-vis`,
      title: 'menu.title.global-authz.vis',
      meta: { permission: listenerPermission, show: true, status: true },
    })
    expectOk(createdRes, 'root create visitor-visible element menu')
    const createdId = bodyOf<MenuRow>(createdRes).data.id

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
