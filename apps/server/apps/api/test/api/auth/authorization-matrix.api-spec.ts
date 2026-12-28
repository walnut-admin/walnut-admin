import type { NestExpressApplication } from '@nestjs/platform-express'
import type { AccountMatrix, MatrixAccount } from '../helpers/account-matrix'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { isWalnutAdminVisitorReadOnlyPermission } from '@walnut-server/const/app/permission'
import { WalnutAdminConstAppSettingScopeType } from '@walnut-server/const/app/setting'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { AppPermissions, Role, SystemPermissions } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cleanupAccountMatrix, seedAccountMatrix } from '../helpers/account-matrix'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { overrideAppSettings } from '../helpers/app-settings'
import { performHttpOpaqueLogin, registerRootUserFixture } from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'
import {
  DEFERRED_HANDLERS,
  EXECUTED_SCOPES,
  findPreemptionCodeViolations,
  PARAM_VALUES,
  PREEMPTION_CODES,
} from './authorization-matrix.expectations'
import { concreteAuthorizationPath, scanAuthorizationMatrix } from './authorization-matrix.scan'

/**
 * F 段：授权矩阵（account-matrix 固定账号 + 真实 HTTP）。
 * 覆盖 `authorization.md` / `permission-matcher.ts` 的执行面：
 * root 短路（COMBINE 的 roleNames 集合）；受限委派管理员 / 普通管理员的权限点边界；
 * visitor 产品语义（全页面可见 + 只读：`/auth/permissions` 的权限串 = 全局可见菜单里
 * 只读后缀的集合，guard 白名单外写端点 40105）；
 * SWITCH × COMBINE 对照（`app.functional.role=LOCAL` 才按用户行值判 effective）；
 * 授予侧通配符 `ns:*` / `ns.*` 命中需求串（正向）与「精确授权不外扩」（反向），`*` 只有 root 生效（非 root 授予 `*` 不产生任何匹配）。
 * 设备 initial 限流 4/min：全文件只用 3 个客户端，账号按用例逐个登录（helper `loginAs` 先登出/收敛既有会话，避免同设备 40109）。`app.functional.role` 必须在登录**之前**改 LOCAL —— 登录写下的授权快照会固化 roleMode，effective 值在首次权限计算时补算。
 */

interface PermissionsData {
  permissionStrings: string[]
  permissionMenuTree: unknown[]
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
  let bareRoleId = ''
  let wildUser: WalnutRootUserFixture
  let starUser: WalnutRootUserFixture
  let exactUser: WalnutRootUserFixture
  let bareUser: WalnutRootUserFixture

  async function insertMenu(permission: string | null, type: 'catalog' | 'element', name: string) {
    // Round18 起 sys_menu.permission 全局唯一：权限串已在 seed 中时复用该行，
    // 只有自建行才记入 createdMenuIds 供 afterAll 清理（复用行绝不误删）。
    if (permission !== null) {
      const existing: Array<{ id: string }> = await clientA.pgDataSource.query(
        'SELECT id FROM sys_menu WHERE permission = $1 LIMIT 1',
        [permission],
      )
      if (existing[0]?.id !== undefined) return existing[0].id
    }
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

  async function permissionData(client: WalnutApiClient): Promise<PermissionsData> {
    const res = await client.root('GET', client.apiPath('/auth/permissions'))
    expectOk(res, 'auth permissions')
    return bodyOf<PermissionsData>(res).data
  }

  async function permissionStrings(client: WalnutApiClient): Promise<string[]> {
    return (await permissionData(client)).permissionStrings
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
    // least-privilege actor：角色存在但**没有任何菜单/权限**（非 visitor，避免只读白名单）
    bareRoleId = await insertRole(`it-authz-bare-${seed8}`, [])

    wildUser = await createUserWithRole('wild', wildcardRoleId)
    starUser = await createUserWithRole('star', starRoleId)
    exactUser = await createUserWithRole('exact', exactRoleId)
    bareUser = await createUserWithRole('bare', bareRoleId)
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

  it('普通管理员：menu:update → 40105；device:list 无权限 → 40105（角色门已移除）；user:list 放行', async () => {
    await loginAs(clientA, matrix.accounts.admin)

    const menuDenied = await clientA.root(
      'PUT',
      clientA.apiPath(`/system/menu/${matrix.menuIds[0]}`),
      {},
    )
    expect(bodyOf(menuDenied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    // 设备管理不再设 root/developer/admin 角色名门（S18）：角色门移除后，这里先命中的是
    // 权限门 —— matrix 的「普通管理员」角色未授予 system:device:list，故为 40105（不再是 40106）。
    const deviceDenied = await clientA.root('POST', clientA.apiPath('/system/device/list'), {})
    expect(bodyOf(deviceDenied).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
    )

    expectOk(
      await clientA.root('GET', clientA.apiPath(`/system/user/${matrix.accounts.admin.userId}`)),
      'admin user read',
    )
  })

  it('visitor（LOCAL/SWITCH）：可见菜单只读权限（list/read）放行，写权限 40105，权限串无写后缀', async () => {
    // 前置：本账号确为 SWITCH + 仅 visitor 角色（visitor-only 口径）——
    // 不是 COMBINE 下的「visitor + 业务角色」混合身份。
    expect(matrix.accounts.visitorOnly.roleMode).toBe(WalnutAdminConstRoleMode.SWITCH)
    expect(matrix.accounts.visitorOnly.roleNames).toEqual([Role.VISITOR])

    await loginAs(clientB, matrix.accounts.visitorOnly)

    // 只读端点：跨菜单的 :read 放行（visitor = 全页面可见 + 只读）；
    // 用户列表是管理面账号清单，已显式挂 VisitorDeny → 40105。
    const userList = await clientB.root('POST', clientB.apiPath('/system/user/list'), {})
    expect(bodyOf(userList).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    // 数据权限：visitor 固定 SELF —— 读**自己**详情放行且返回本人；
    // 读**他人**详情必须按「行不存在」40401 收口，不能只凭 `system:user:read` 看到全量账号。
    // 只断言 code 会放过「read 缺少行级 scope」的回归。
    const selfRead = await clientB.root(
      'GET',
      clientB.apiPath(`/system/user/${matrix.accounts.visitorOnly.userId}`),
    )
    expectOk(selfRead, 'visitor read self')
    expect(bodyOf<{ id: string }>(selfRead).data.id).toBe(matrix.accounts.visitorOnly.userId)

    const otherRead = await clientB.root(
      'GET',
      clientB.apiPath(`/system/user/${matrix.accounts.admin.userId}`),
    )
    expect(bodyOf(otherRead).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)
    expectOk(
      await clientB.root('POST', clientB.apiPath('/system/role/list'), {}),
      'visitor role list（跨菜单只读）',
    )
    // setting:read 在权限串里 → guard 放行，业务层以 40401 收口（行不存在）
    const settingRead = await clientB.root('GET', clientB.apiPath(`/app/setting/${randomUUID()}`))
    expect(bodyOf(settingRead).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)

    // 写端点：白名单外 → 40105（update / delete 两条）
    const denied = await clientB.root(
      'PUT',
      clientB.apiPath(`/system/user/${matrix.accounts.admin.userId}`),
      { status: true },
    )
    expect(bodyOf(denied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    const deleteDenied = await clientB.root(
      'DELETE',
      clientB.apiPath(`/system/user/${matrix.accounts.admin.userId}`),
    )
    expect(bodyOf(deleteDenied).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
    )

    const data = await permissionData(clientB)
    const strings = data.permissionStrings

    // 新 visitor 语义：权限串 = 全局 **全部可见菜单**里只读后缀的集合 + ALI STS。
    // 跨菜单的 read/list 都必须出现（不再"只含当前角色"）—— 这里直接拿 DB 的可见菜单
    // 复算期望集合，页面（可见性）与权限串口径不一致会立刻红。
    const visibleMenus: Array<{ permission: string | null }> = await clientB.pgDataSource.query(
      `SELECT permission FROM sys_menu
        WHERE status = true AND is_show = true
          AND permission IS NOT NULL AND permission <> ''`,
    )
    const expectedReadOnly = new Set(
      visibleMenus
        .map((menu) => menu.permission)
        .filter(
          (permission): permission is string =>
            permission !== null && isWalnutAdminVisitorReadOnlyPermission(permission),
        ),
    )
    expectedReadOnly.add(AppPermissions.SHARED.ALI.STS)

    expect(new Set(strings)).toEqual(expectedReadOnly)
    expect(strings).toContain(AppPermissions.SETTING.READ)
    expect(strings).toContain(AppPermissions.LOGGER.LIST)
    expect(strings).toContain(SystemPermissions.USER.LIST)
    expect(strings).toContain(SystemPermissions.ROLE.LIST)
    expect(strings).toContain(AppPermissions.SHARED.ALI.STS)

    // 明确不含 create / update / delete 等写后缀；更完整的判据是整串必须落在
    // visitor 只读白名单里（recover/reset/refresh/lock 等写动作同样不允许）。
    const writeSuffixes = new Set(['create', 'update', 'delete'])
    const writeStrings = strings.filter((permission) =>
      writeSuffixes.has(permission.slice(permission.lastIndexOf(':') + 1)),
    )
    expect(writeStrings).toEqual([])
    expect(
      strings.filter((permission) => !isWalnutAdminVisitorReadOnlyPermission(permission)),
    ).toEqual([])

    // 页面口径：visitor 的菜单/路由树非空（全页面可见），与上面的只读权限串同源
    expect(data.permissionMenuTree.length).toBeGreaterThan(0)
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

  /**
   * 生成式矩阵（R2-B2）：执行作用域里每个 @HasPermission handler 对零权限 actor 必须
   * 40105（同 handler 挂 @HasRole 时允许 40106；PREEMPTION_CODES 额外放行）；
   * 公开/SSE 不执行；未执行作用域必须逐 handler 登记 DEFERRED。
   */
  async function expectMatrixRejects(scope: (typeof EXECUTED_SCOPES)[number]) {
    // 执行期再兜一道：PREEMPTION_CODES 登记成功码（尤其 20000）会把「实际放行」
    // 判成受控拒绝，矩阵在架构门禁之外也不允许这种假绿。
    const preemptionViolations = findPreemptionCodeViolations(PREEMPTION_CODES)
    expect(
      preemptionViolations,
      `PREEMPTION_CODES 含非法码，矩阵会把放行判绿：\n${preemptionViolations.join('\n')}`,
    ).toEqual([])

    const cases = scanAuthorizationMatrix().filter(
      (item) => item.scope === scope && !item.isPublic && !item.isStream,
    )

    expect(cases.length, `${scope} 作用域扫描面为空`).toBeGreaterThan(0)

    await loginAs(clientB, bareUser)

    const failures: string[] = []

    for (const item of cases) {
      const paramValues = PARAM_VALUES[item.handler] ?? {}
      const path = concreteAuthorizationPath(
        item.path,
        (param) => paramValues[param] ?? randomUUID(),
      )
      const body = item.verb === 'GET' || item.verb === 'DELETE' ? undefined : {}
      const response = await clientB.root(item.verb, clientB.apiPath(path), body)
      const { code } = bodyOf(response)

      const allowed = new Set<number>([
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
        ...(item.hasRole ? [WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_ROLE_PERMISSION] : []),
        ...(PREEMPTION_CODES[item.handler]?.codes ?? []),
      ])

      if (!allowed.has(code)) {
        failures.push(
          `${item.handler} ${item.verb} ${path}（perm=${item.permission.join('|')}）→ ${code}`,
        )
      }
    }

    expect(
      failures,
      [
        `以下 ${scope} 作用域的 @HasPermission handler 对零权限 actor 没有返回受控拒绝：`,
        ...failures,
      ].join('\n'),
    ).toEqual([])
  }

  it('生成式授权矩阵（auth-system）：每个 @HasPermission handler 对零权限 actor 必须拒绝', async () => {
    await expectMatrixRejects('auth-system')
  })

  it('生成式授权矩阵（app-domain）：每个 @HasPermission handler 对零权限 actor 必须拒绝', async () => {
    await expectMatrixRejects('app-domain')
  })

  it('延后登记与执行计划自洽（无重复 / 不指向已执行 handler）', () => {
    const deferred = new Set(DEFERRED_HANDLERS.map((item) => item.handler))
    expect(deferred.size).toBe(DEFERRED_HANDLERS.length)

    const executedHandlers = new Set(
      scanAuthorizationMatrix()
        .filter(
          (item) =>
            (EXECUTED_SCOPES as readonly string[]).includes(item.scope) &&
            !item.isPublic &&
            !item.isStream,
        )
        .map((item) => item.handler),
    )

    expect(DEFERRED_HANDLERS.filter((item) => executedHandlers.has(item.handler))).toEqual([])
  })
})
