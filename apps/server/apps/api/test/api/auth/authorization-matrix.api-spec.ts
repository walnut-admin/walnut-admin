import type { NestExpressApplication } from '@nestjs/platform-express'
import type { AccountMatrix, MatrixAccount } from '../helpers/account-matrix'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstAppSettingScopeType } from '@walnut-server/const/app/setting'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cleanupAccountMatrix, seedAccountMatrix } from '../helpers/account-matrix'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { overrideAppSettings } from '../helpers/app-settings'
import { performHttpOpaqueLogin, registerRootUserFixture } from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * F 段：授权矩阵（account-matrix 固定账号 + 真实 HTTP）。
 *
 * 覆盖 `authorization.md` / `permission-matcher.ts` 的执行面：
 * - root 短路（COMBINE 的 roleNames 集合）；受限委派管理员 / 普通管理员的权限点边界；
 * - visitor 白名单（effective SWITCH + 当前 visitor 时 `:list` / `:read` 放行，其余 40105）；
 * - SWITCH × COMBINE 对照（`app.functional.role=LOCAL` 才按用户行值判 effective）；
 * - 授予侧通配符 `ns:*` / `ns.*` 命中需求串（正向）与「精确授权不外扩」（反向），
 *   `*` 只有 root 生效（非 root 授予 `*` 不产生任何匹配）。
 *
 * 设备 initial 限流 4/min：全文件只用 3 个客户端，账号按用例逐个登录（helper
 * `loginAs` 先登出/收敛既有会话，避免同设备 40109）。`app.functional.role` 必须在
 * 登录**之前**改 LOCAL —— 登录写下的授权快照会固化 roleMode，effective 值在首次
 * 权限计算时补算。
 */

interface PermissionsData {
  permissionStrings: string[]
}

describe('F 段：授权矩阵（root / visitor / SWITCH·COMBINE / 通配符）', () => {
  let app: NestExpressApplication
  let matrix: AccountMatrix
  /** 3 台设备轮换承载全部账号（device/initial 4/min） */
  let clientA: WalnutApiClient
  let clientB: WalnutApiClient
  let clientC: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []
  const createdUserIds: string[] = []
  const createdRoleIds: string[] = []
  const createdMenuIds: string[] = []
  let restoreSettings: (() => Promise<void>) | null = null

  let demoCatalogId = ''
  let wildcardRoleId = ''
  let starRoleId = ''
  let exactRoleId = ''
  let wildUser: WalnutRootUserFixture
  let starUser: WalnutRootUserFixture
  let exactUser: WalnutRootUserFixture

  async function insertMenu(permission: string | null, type: 'catalog' | 'element', name: string) {
    const id = randomUUID()
    await clientA.pgDataSource.query(
      `INSERT INTO sys_menu (id, pid, type, name, title, sort_order, permission, status)
       VALUES ($1, $2, $3, $4, $5, 0, $6, true)`,
      [id, type === 'catalog' ? null : demoCatalogId, type, name, `it.authz.${name}`, permission],
    )
    createdMenuIds.push(id)
    return id
  }

  async function insertRole(roleName: string, menuIds: string[]) {
    const id = randomUUID()
    await clientA.pgDataSource.query(
      `INSERT INTO sys_role (id, role_name, description, data_scope, status, sort_order)
       VALUES ($1, $2, $3, 1, true, 0)`,
      [id, roleName, `F 段授权矩阵：${roleName}`],
    )
    for (const menuId of menuIds) {
      await clientA.pgDataSource.query(
        'INSERT INTO sys_role_menu (role_id, menu_id) VALUES ($1, $2)',
        [id, menuId],
      )
    }
    createdRoleIds.push(id)
    return id
  }

  async function createUserWithRole(prefix: string, roleId: string) {
    const fixture = await registerRootUserFixture(
      app,
      clientA.pgDataSource,
      `authz-${prefix}-${seed8}`,
    )
    createdUserIds.push(fixture.userId)
    // registerRootUserFixture 落的是 root junction；换成矩阵角色（只留该角色）
    await clientA.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [
      fixture.userId,
    ])
    await clientA.pgDataSource.query(
      'INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)',
      [fixture.userId, roleId],
    )
    await clientA.pgDataSource.query(
      `UPDATE sys_user SET role_mode = $2, current_role_id = $3, mfa_setup = true WHERE id = $1`,
      [fixture.userId, WalnutAdminConstRoleMode.COMBINE, roleId],
    )
    return fixture
  }

  /**
   * 在同一台设备上切账号：先结束既有会话（真实 signout；cookie 已丢时 SQL 收敛），
   * 再走真实 OPAQUE 登录 + 设备级 MFA verified。
   */
  async function loginAs(
    client: WalnutApiClient,
    account: MatrixAccount | WalnutRootUserFixture,
  ): Promise<void> {
    if (client.getAuth() !== null) {
      const res = await client.root('POST', client.apiPath('/auth/signout'))
      if (bodyOf(res).code !== 20000) {
        await client.pgDataSource.query(
          `UPDATE auth_refresh_token SET revoked = true
            WHERE user_id = $1 AND device_id = $2 AND revoked = false`,
          [client.getAuth()!.userId, client.deviceId],
        )
      }
    }
    client.setAuth(null)

    const tokens = await performHttpOpaqueLogin(client, app, account)
    client.setAuth(tokens)
    await client.seedMfaVerifiedCache(account.userId)
  }

  async function permissionStrings(client: WalnutApiClient): Promise<string[]> {
    const res = await client.root('GET', client.apiPath('/auth/permissions'))
    expectOk(res, 'auth permissions')
    return bodyOf<PermissionsData>(res).data.permissionStrings
  }

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }

    if (clientA !== undefined && matrix !== undefined) {
      await cleanupAccountMatrix(app, matrix, { deviceIds })
      for (const userId of createdUserIds) {
        await clientA.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [userId])
      }
      await clientA.pgDataSource.query(
        'DELETE FROM sys_role_menu WHERE role_id = ANY($1::uuid[])',
        [createdRoleIds],
      )
      await clientA.pgDataSource.query('DELETE FROM sys_role WHERE id = ANY($1::uuid[])', [
        createdRoleIds,
      ])
      // pid FK RESTRICT：element 先删，catalog 根后删
      await clientA.pgDataSource.query(
        'DELETE FROM sys_menu WHERE id = ANY($1::uuid[]) AND pid IS NOT NULL',
        [createdMenuIds],
      )
      await clientA.pgDataSource.query(
        'DELETE FROM sys_menu WHERE id = ANY($1::uuid[]) AND pid IS NULL',
        [createdMenuIds],
      )
      await clientA.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        deviceIds,
      ])
      await clientA.cleanupWalnutCacheKeys(
        seed8,
        ...deviceIds,
        ...createdUserIds,
        ...createdRoleIds,
        matrix.accounts.root.userName,
      )
    }
    await app?.close()
  })

  beforeAll(async () => {
    app = await createApiApp()
    matrix = await seedAccountMatrix(app)

    // LOCAL scope：effective roleMode 跟随用户行值（visitorOnly 是 switchable → 白名单分支）
    restoreSettings = await overrideAppSettings(app, {
      [WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE]: JSON.stringify({
        scope: WalnutAdminConstAppSettingScopeType.LOCAL,
        globalValue: WalnutAdminConstRoleMode.COMBINE,
        localKey: 'roleMode',
        defaultRole: 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6',
      }),
    })

    clientA = await WalnutApiClient.create(app)
    clientB = await WalnutApiClient.create(app)
    clientC = await WalnutApiClient.create(app)
    deviceIds.push(clientA.deviceId, clientB.deviceId, clientC.deviceId)

    // 通配符 / `*` / 精确授权的三组角色 + 菜单 + 用户
    demoCatalogId = await insertMenu(null, 'catalog', 'it-authz-permissions')
    const wildcardMenuId = await insertMenu('system:user:*', 'element', 'it-authz-wildcard')
    const starMenuId = await insertMenu('*', 'element', 'it-authz-star')
    const exactMenuId = await insertMenu('app:demo:list', 'element', 'it-authz-exact')

    wildcardRoleId = await insertRole(`it-authz-wild-${seed8}`, [wildcardMenuId])
    starRoleId = await insertRole(`it-authz-star-${seed8}`, [starMenuId])
    exactRoleId = await insertRole(`it-authz-exact-${seed8}`, [exactMenuId])

    wildUser = await createUserWithRole('wild', wildcardRoleId)
    starUser = await createUserWithRole('star', starRoleId)
    exactUser = await createUserWithRole('exact', exactRoleId)
  })

  it('root 短路：角色/菜单/设备/用户代表端点全部 20000', async () => {
    await loginAs(clientA, matrix.accounts.root)

    expectOk(
      await clientA.root('GET', clientA.apiPath(`/system/role/${matrix.roles.matrix.business}`)),
      'root role read',
    )
    expectOk(await clientA.root('POST', clientA.apiPath('/system/menu/list'), {}), 'root menu list')
    expectOk(
      await clientA.root('POST', clientA.apiPath('/system/device/list'), {}),
      'root device list',
    )
    expectOk(await clientA.root('POST', clientA.apiPath('/system/user/list'), {}), 'root user list')
  })

  it('受限委派管理员：user:read 放行、role:update 未授予 → 40105', async () => {
    await loginAs(clientA, matrix.accounts.delegatedAdmin)

    expectOk(
      await clientA.root('GET', clientA.apiPath(`/system/user/${matrix.accounts.root.userId}`)),
      'delegated admin user read',
    )

    const denied = await clientA.root(
      'PUT',
      clientA.apiPath(`/system/role/${matrix.roles.matrix.business}`),
      {},
    )
    expect(bodyOf(denied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })

  it('普通管理员：menu:update / device:list 未授予 → 40105；user:list 放行', async () => {
    await loginAs(clientA, matrix.accounts.admin)

    const menuDenied = await clientA.root(
      'PUT',
      clientA.apiPath(`/system/menu/${matrix.menuIds[0]}`),
      {},
    )
    expect(bodyOf(menuDenied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    const deviceDenied = await clientA.root('POST', clientA.apiPath('/system/device/list'), {})
    expect(bodyOf(deviceDenied).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
    )

    expectOk(
      await clientA.root('GET', clientA.apiPath(`/system/user/${matrix.accounts.admin.userId}`)),
      'admin user read',
    )
  })

  it('visitor（LOCAL/SWITCH）：:list / :read 白名单放行，写权限 40105，权限串只含当前角色', async () => {
    await loginAs(clientB, matrix.accounts.visitorOnly)

    expectOk(
      await clientB.root('POST', clientB.apiPath('/system/user/list'), {}),
      'visitor user list whitelist',
    )
    expectOk(
      await clientB.root('GET', clientB.apiPath(`/system/user/${matrix.accounts.admin.userId}`)),
      'visitor user read whitelist',
    )

    const denied = await clientB.root(
      'PUT',
      clientB.apiPath(`/system/user/${matrix.accounts.admin.userId}`),
      { status: true },
    )
    expect(bodyOf(denied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    const strings = await permissionStrings(clientB)
    expect(strings).not.toContain('app:setting:read')
    expect(strings).not.toContain('app:logger:list')
  })

  it('visitor + 业务角色（COMBINE）：业务权限合并生效，未授予的 user:update 仍 40105', async () => {
    await loginAs(clientB, matrix.accounts.visitorBusiness)

    // 业务角色授予的是 app:setting:read（不是 :list）：用随机 id 的 read 端点证明守卫放行，
    // 业务层再以 40401 收口（行不存在），而不是在 permission.guard 处 40105。
    const readRes = await clientB.root('GET', clientB.apiPath(`/app/setting/${randomUUID()}`))
    expect(bodyOf(readRes).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)

    const denied = await clientB.root(
      'PUT',
      clientB.apiPath(`/system/user/${matrix.accounts.admin.userId}`),
      { status: true },
    )
    expect(bodyOf(denied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })

  it('多角色 COMBINE：两个业务角色的权限串合并（setting:read + logger:list 都可访问）', async () => {
    await loginAs(clientC, matrix.accounts.multiRole)

    const strings = await permissionStrings(clientC)
    expect(strings).toContain('app:setting:read')
    expect(strings).toContain('app:logger:list')

    // setting:read 为 multiFirst 的权限；logger:list 只做权限串断言（logger 控制器另有
    // @HasRole(admin/developer) 的角色门，不属于权限点矩阵）
    const readRes = await clientC.root('GET', clientC.apiPath(`/app/setting/${randomUUID()}`))
    expect(bodyOf(readRes).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)
  })

  it('授予侧冒号通配符：system:user:* 放行 system:user:list / :read，但不越过命名空间', async () => {
    await loginAs(clientC, wildUser)

    // 正向：真实权限串是冒号分隔，system:user:* 必须命中 system:user:list
    expectOk(
      await clientC.root('POST', clientC.apiPath('/system/user/list'), {}),
      'wildcard system:user:* grants system:user:list',
    )
    expectOk(
      await clientC.root('GET', clientC.apiPath(`/system/user/${wildUser.userId}`)),
      'wildcard system:user:* grants system:user:read',
    )

    // 兄弟命名空间：system:user:* 不能吃掉 system:role:*
    const roleDenied = await clientC.root('POST', clientC.apiPath('/system/role/list'), {})
    expect(bodyOf(roleDenied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    // 其他资源（app 域）同样不在前缀内
    const demoDenied = await clientC.root('POST', clientC.apiPath('/app/demo/list'), {})
    expect(bodyOf(demoDenied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })

  it('`*` 仅 root：非 root 授予 * 不产生匹配 → 40105；root 同端点 20000', async () => {
    await loginAs(clientC, starUser)
    const denied = await clientC.root('POST', clientC.apiPath('/app/demo/list'), {})
    expect(bodyOf(denied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    await loginAs(clientA, matrix.accounts.root)
    expectOk(
      await clientA.root('POST', clientA.apiPath('/app/demo/list'), {}),
      'root short-circuit on same endpoint',
    )
  })

  it('精确授权不外扩：app:demo:list 放行 list，demo:update 未被授予 → 40105', async () => {
    await loginAs(clientC, exactUser)

    expectOk(await clientC.root('POST', clientC.apiPath('/app/demo/list'), {}), 'exact demo:list')

    const denied = await clientC.root('PUT', clientC.apiPath(`/app/demo/${randomUUID()}`), {})
    expect(bodyOf(denied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })
})
