import type { NestExpressApplication } from '@nestjs/platform-express'
import type { AccountMatrix, MatrixAccount } from '../helpers/account-matrix'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import * as opaque from '@serenity-kit/opaque'
import { AuthClientPolicyService } from '@walnut-server/auth'
import { AppTechCacheAuthzService } from '@walnut-server/cache'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstAppSettingScopeType } from '@walnut-server/const/app/setting'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { DataScopeService } from '@walnut-server/system'
import { AppPermissions, SystemPermissions } from '@walnut/contract'
import { DataScope } from '@walnut/contract/data-scope'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  cleanupAccountMatrix,
  loginMatrixAccount,
  seedAccountMatrix,
} from '../helpers/account-matrix'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { overrideAppSettings } from '../helpers/app-settings'
import {
  attemptHttpOpaqueLogin,
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { decodeJwtPayload } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * R2-C · 角色模式 / 有效角色边界矩阵（真实 HTTP + PG/Redis）。
 * 覆盖账号矩阵 AT roleNames 顺序、LOCAL/GLOBAL × 行值 × currentRole 的 effective
 * 角色判定（BE-04：SWITCH 绑定 root 当前低权不得绕过 root 判据/目标保护）、
 * switchRole/switchRoleMode 版本失效、停用角色/菜单/删除菜单的实时缓存失效（BE-09）。
 * fixture 自建角色/菜单/用户；只依赖稳定的 root/visitor 角色名。
 */

const LOW_ROLE_ID = (): string =>
  `00000000-0000-4000-8000-${randomUUID().replaceAll('-', '').slice(0, 12)}`
const A_ROLE_ID = (): string =>
  `10000000-0000-4000-8000-${randomUUID().replaceAll('-', '').slice(0, 12)}`
const B_ROLE_ID = (): string =>
  `20000000-0000-4000-8000-${randomUUID().replaceAll('-', '').slice(0, 12)}`

interface CustomUserFixture {
  fixture: WalnutRootUserFixture
  userId: string
}

describe('角色模式 / 有效角色 / 会话中授权变更矩阵（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let matrix: AccountMatrix
  let rootClient: WalnutApiClient
  let actorClient: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []
  const userIds: string[] = []
  const rootFixtures: WalnutRootUserFixture[] = []
  const customRoleIds: string[] = []
  const customMenuIds: string[] = []
  let customCatalogId = ''

  let rootRoleId = ''
  let visitorRoleId = ''
  let restoreSettings: (() => Promise<void>) | null = null

  /** 低权角色（SELF + 权限点齐全）供 SWITCH-bound-root-current-low 矩阵复用 */
  let guardRoleId = ''
  let guardRoleMenuIds: string[] = []

  function pg() {
    return rootClient.pgDataSource
  }

  function cacheAuthz(): AppTechCacheAuthzService {
    return app.get(AppTechCacheAuthzService)
  }

  function functionalRoleValue(
    scope: (typeof WalnutAdminConstAppSettingScopeType)[keyof typeof WalnutAdminConstAppSettingScopeType],
    globalValue: string,
  ): string {
    return JSON.stringify({
      scope,
      globalValue,
      localKey: 'roleMode',
      defaultRole: visitorRoleId,
    })
  }

  async function withFunctionalRole<T>(
    scope: (typeof WalnutAdminConstAppSettingScopeType)[keyof typeof WalnutAdminConstAppSettingScopeType],
    globalValue: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const restore = await overrideAppSettings(app, {
      [WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE]: functionalRoleValue(scope, globalValue),
    })
    await cacheAuthz().invalidateAllAuthzSnapshots()
    await app.get(DataScopeService).bumpEpoch()
    try {
      return await fn()
    } finally {
      await restore()
      await cacheAuthz().invalidateAllAuthzSnapshots()
      await app.get(DataScopeService).bumpEpoch()
    }
  }

  async function createElementMenu(permission: string, suffix: string): Promise<string> {
    // Round18 起 sys_menu.permission 全局唯一：seed 已带该权限串时复用既有行（不进入
    // customMenuIds，清理不触碰 seed）；只有新权限（如变更用例自用的通配串）才自建。
    const existing: Array<{ id: string }> = await pg().query(
      'SELECT id FROM sys_menu WHERE permission = $1 LIMIT 1',
      [permission],
    )
    if (existing[0]?.id !== undefined) return existing[0].id

    const id = randomUUID()
    await pg().query(
      `INSERT INTO sys_menu (id, pid, type, name, title, sort_order, permission, status)
       VALUES ($1, $2, 'element', $3, $4, 0, $5, true)`,
      [id, customCatalogId, `it-rolemode-${suffix}-${seed8}`, `it.rolemode.${suffix}`, permission],
    )
    customMenuIds.push(id)
    return id
  }

  async function createRole(options: {
    id?: string
    name: string
    menuIds: string[]
    dataScope?: number
    status?: boolean
  }): Promise<string> {
    const id = options.id ?? randomUUID()
    await pg().query(
      `INSERT INTO sys_role (id, role_name, description, data_scope, status, sort_order)
       VALUES ($1, $2, $3, $4, $5, 0)`,
      [
        id,
        options.name,
        `R2-C role ${options.name}`,
        options.dataScope ?? DataScope.SELF,
        options.status ?? true,
      ],
    )
    for (const menuId of options.menuIds) {
      await pg().query('INSERT INTO sys_role_menu (role_id, menu_id) VALUES ($1, $2)', [id, menuId])
    }
    customRoleIds.push(id)
    return id
  }

  async function createUser(prefix: string): Promise<CustomUserFixture> {
    // 本 spec 自己给目标绑定安全邮箱并手工验证；不让 fixture 默认锚点造成 uq_identity 冲突。
    const fixture = await registerRootUserFixture(app, pg(), `${prefix}-${seed8}`, {
      seedSecurityEmail: false,
    })
    userIds.push(fixture.userId)
    rootFixtures.push(fixture)
    return { fixture, userId: fixture.userId }
  }

  async function setUserAccess(
    userId: string,
    roleIds: string[],
    options: { roleMode: string; currentRoleId: string },
  ): Promise<void> {
    await pg().query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
    for (const roleId of roleIds) {
      await pg().query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
        userId,
        roleId,
      ])
    }
    await pg().query(
      `UPDATE sys_user
          SET role_mode = $2, current_role_id = $3, mfa_setup = true
        WHERE id = $1`,
      [userId, options.roleMode, options.currentRoleId],
    )
  }

  async function logout(client: WalnutApiClient): Promise<void> {
    const current = client.getAuth()
    if (current !== null) {
      const res = await client.root('POST', client.apiPath('/auth/signout'))
      if (bodyOf(res).code !== WalnutAdminConstAppResponseCode.SUCCESS) {
        await client.pgDataSource.query(
          `UPDATE auth_refresh_token SET revoked = true
            WHERE user_id = $1 AND device_id = $2 AND revoked = false`,
          [current.userId, client.deviceId],
        )
      }
    }
    client.setAuth(null)
  }

  async function login(
    client: WalnutApiClient,
    fixture: Pick<WalnutRootUserFixture, 'userName' | 'password' | 'userId'>,
  ) {
    await logout(client)
    const tokens = await performHttpOpaqueLogin(client, app, fixture)
    client.setAuth(tokens)
    await client.seedMfaVerifiedCache(fixture.userId)
    return tokens
  }

  async function loginMatrix(client: WalnutApiClient, account: MatrixAccount) {
    await logout(client)
    const tokens = await loginMatrixAccount(app, client, account)
    client.setAuth(tokens)
    return tokens
  }

  async function attemptLogin(
    client: WalnutApiClient,
    fixture: Pick<WalnutRootUserFixture, 'userName' | 'password' | 'userId'>,
  ) {
    await logout(client)
    return attemptHttpOpaqueLogin(client, app, fixture)
  }

  async function refreshAuth(client: WalnutApiClient): Promise<string> {
    const res = await client.root('POST', client.apiPath('/auth/refresh'))
    expectOk(res, 'refresh after authorization change')
    const accessToken = bodyOf<{ accessToken: string }>(res).data.accessToken
    const tokens = client.getAuth()
    if (tokens === null) throw new Error('refreshAuth requires a logged-in client')
    client.setAuth({ ...tokens, accessToken })
    return accessToken
  }

  async function permissionStrings(client: WalnutApiClient): Promise<string[]> {
    const res = await client.root('GET', client.apiPath('/auth/permissions'))
    expectOk(res, 'auth permissions')
    return bodyOf<{ permissionStrings: string[] }>(res).data.permissionStrings
  }

  function registrationRequest(): string {
    return opaque.client.startRegistration({ password: `RoMo-${randomUUID()}#71` })
      .registrationRequest
  }

  function decodeAt(token: string) {
    return decodeJwtPayload(token) as {
      roleIds: string[]
      roleNames: string[]
      roleMode: string
      currentRole: string | null
      currentRoleName: string
      av?: number
    }
  }

  async function activeRtRows(userId: string, deviceId: string) {
    return pg().query<Array<{ jti: string; revoked: boolean }>>(
      `SELECT jti, revoked FROM auth_refresh_token
        WHERE user_id = $1 AND device_id = $2 ORDER BY created_at ASC`,
      [userId, deviceId],
    )
  }

  beforeAll(async () => {
    app = await createApiApp()
    matrix = await seedAccountMatrix(app)

    rootClient = await WalnutApiClient.create(app)
    actorClient = await WalnutApiClient.create(app)
    // 本 spec 断言 root 操作受保护目标「未 step-up → 40119」；关闭自动补票。
    rootClient.enableSensitiveAutoStepUp(false)
    actorClient.enableSensitiveAutoStepUp(false)
    deviceIds.push(rootClient.deviceId, actorClient.deviceId)

    rootRoleId = matrix.roles.seeded.root
    visitorRoleId = matrix.roles.seeded.visitor

    // 默认 on_new_login=replace 下同端新设备会替换旧设备；本 spec 会在 actorClient 上复用
    // root 账号登录（同时保留 rootClient 的 root 会话）→ 显式 allow 让同端多设备并存。
    await pg().query(
      `UPDATE auth_client_policy SET on_new_login = 'allow', max_sessions = 5, updated_at = now()
        WHERE client_type = 'admin-web'`,
    )
    app.get(AuthClientPolicyService).invalidate('admin-web')

    await loginMatrix(rootClient, matrix.accounts.root)

    // LOCAL scope 基线：effective roleMode 跟随用户行值（其余用例按需切 GLOBAL）
    restoreSettings = await overrideAppSettings(app, {
      [WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE]: functionalRoleValue(
        WalnutAdminConstAppSettingScopeType.LOCAL,
        WalnutAdminConstRoleMode.COMBINE,
      ),
    })
    await cacheAuthz().invalidateAllAuthzSnapshots()
    await app.get(DataScopeService).bumpEpoch()

    // 自建权限菜单树（root 权限控制之外的 element 行）
    customCatalogId = randomUUID()
    await pg().query(
      `INSERT INTO sys_menu (id, pid, type, name, title, sort_order, status)
       VALUES ($1, NULL, 'catalog', $2, $3, 0, true)`,
      [customCatalogId, `it-rolemode-cat-${seed8}`, 'it.rolemode.catalog'],
    )
    customMenuIds.push(customCatalogId)

    guardRoleMenuIds = [
      await createElementMenu(SystemPermissions.USER.PASS.UPDATE, 'pass-update'),
      await createElementMenu(SystemPermissions.USER.PASS.CLEAR, 'pass-clear'),
      await createElementMenu(SystemPermissions.USER.UPDATE, 'user-update'),
      await createElementMenu(SystemPermissions.USER.LOCK.RESET, 'lock-reset'),
      await createElementMenu(SystemPermissions.ROLE.CREATE, 'role-create'),
      await createElementMenu(SystemPermissions.USER.READ, 'user-read'),
    ]
    guardRoleId = await createRole({
      name: `it-rolemode-guard-${seed8}`,
      menuIds: guardRoleMenuIds,
      dataScope: DataScope.SELF,
    })
  })

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }
    await app?.get(AppTechCacheAuthzService).invalidateAllAuthzSnapshots()

    if (app !== undefined) {
      if (userIds.length > 0) {
        await pg().query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [userIds])
      }

      if (customRoleIds.length > 0) {
        await pg().query('DELETE FROM sys_role_menu WHERE role_id = ANY($1::uuid[])', [
          customRoleIds,
        ])
        await pg().query('DELETE FROM sys_role WHERE id = ANY($1::uuid[])', [customRoleIds])
      }

      if (customMenuIds.length > 0) {
        // 子节点先删（pid FK RESTRICT），再删 catalog 根
        await pg().query('DELETE FROM sys_menu WHERE id = ANY($1::uuid[]) AND pid IS NOT NULL', [
          customMenuIds,
        ])
        await pg().query('DELETE FROM sys_menu WHERE id = ANY($1::uuid[])', [customMenuIds])
        await pg().query('DELETE FROM sys_deleted WHERE deleted_id = ANY($1::uuid[])', [
          customMenuIds,
        ])
      }

      for (const fixture of rootFixtures) {
        await cleanupRootUserFixture(pg(), fixture)
      }

      await pg().query('DELETE FROM sys_log_auth WHERE device_id = ANY($1::text[])', [deviceIds])
      await cleanupAccountMatrix(app, matrix, { deviceIds })
      await rootClient.cleanupWalnutCacheKeys(
        seed8,
        ...deviceIds,
        ...userIds,
        ...customRoleIds,
        ...customMenuIds,
        matrix.accounts.root.userName,
      )
      // 恢复策略基线（NULL 继承 contract 默认 replace）
      await pg().query(
        `UPDATE auth_client_policy SET on_new_login = NULL, max_sessions = NULL, updated_at = now()
          WHERE client_type = 'admin-web'`,
      )
    }
    await app?.close()
  })

  it('账号矩阵基础：root/developer/admin 登录与 AT 角色快照；visitor 产品语义与 COMBINE 合并', async () => {
    // root：AT roleNames = ['root']，权限端点 20000
    await loginMatrix(actorClient, matrix.accounts.root)
    const rootPayload = decodeAt(actorClient.getAuth()!.accessToken)
    expect(rootPayload.roleNames).toEqual(['root'])
    expect(rootPayload.roleMode).toBe(WalnutAdminConstRoleMode.COMBINE)
    expectOk(
      await actorClient.root('GET', actorClient.apiPath('/auth/permissions')),
      'root permissions',
    )

    // developer / admin：登录成功，AT roleNames 含对应 seed 角色且按 role_id 排序
    for (const key of ['developer', 'admin'] as const) {
      const account = matrix.accounts[key]
      const tokens = await loginMatrix(actorClient, account)
      const payload = decodeAt(tokens.accessToken)
      expect(payload.roleNames).toEqual(account.roleNames)
      expect(payload.roleIds).toEqual(account.roleIds)
      expect(payload.currentRole).toBe(account.currentRoleId)
      expect(payload.currentRoleName).toBe(account.roleNames[0])
      expectOk(
        await actorClient.root('GET', actorClient.apiPath('/auth/permissions')),
        `${key} permissions`,
      )
    }

    // visitor-only（SWITCH 当前 visitor）：只读权限串，无写权限
    const visitorTokens = await loginMatrix(actorClient, matrix.accounts.visitorOnly)
    const visitorPayload = decodeAt(visitorTokens.accessToken)
    expect(visitorPayload.roleMode).toBe(WalnutAdminConstRoleMode.SWITCH)
    expect(visitorPayload.roleNames).toEqual(['visitor'])
    const visitorPermissions = await permissionStrings(actorClient)
    expect(visitorPermissions).toEqual(
      expect.arrayContaining([AppPermissions.SETTING.READ, AppPermissions.LOGGER.LIST]),
    )
    expect(visitorPermissions).not.toContain(SystemPermissions.USER.UPDATE)
    expect(visitorPermissions).not.toContain(AppPermissions.SETTING.CREATE)

    // visitor + 业务角色 COMBINE：业务权限并入，visitor 不额外给写
    const bizTokens = await loginMatrix(actorClient, matrix.accounts.visitorBusiness)
    const bizPayload = decodeAt(bizTokens.accessToken)
    expect(bizPayload.roleMode).toBe(WalnutAdminConstRoleMode.COMBINE)
    expect(bizPayload.roleNames).toEqual(matrix.accounts.visitorBusiness.roleNames)
    const bizPermissions = await permissionStrings(actorClient)
    expect(bizPermissions).toEqual(
      expect.arrayContaining([
        AppPermissions.SETTING.READ,
        AppPermissions.LOGGER.LIST,
        AppPermissions.SHARED.ALI.STS,
      ]),
    )
    expect(bizPermissions).not.toContain(SystemPermissions.USER.UPDATE)
    expect(bizPermissions).not.toContain(AppPermissions.SETTING.CREATE)
  })

  it('多角色 COMBINE：AT roleNames 按 role_id ASC，roleNames[0] 与 currentRole 独立；root 短路不依赖首位', async () => {
    // 矩阵 multiRole：junction = [multiSecond, multiFirst]（绑定序逆序），AT 仍按 role_id ASC
    const multi = matrix.accounts.multiRole
    expect(multi.roleNames).toEqual(['it-matrix-multi-first', 'it-matrix-multi-second'])

    // 把 currentRole 指向 role_id 更大的第二个角色，验证 currentRoleName 不等于 roleNames[0]
    const multiFirstRoleId = matrix.roles.matrix.multiFirst
    const multiSecondRoleId = matrix.roles.matrix.multiSecond
    await pg().query('UPDATE sys_user SET current_role_id = $2 WHERE id = $1', [
      multi.userId,
      multiSecondRoleId,
    ])
    try {
      const tokens = await loginMatrix(actorClient, multi)
      const payload = decodeAt(tokens.accessToken)
      expect(payload.roleIds).toEqual([multiFirstRoleId, multiSecondRoleId])
      expect(payload.roleNames).toEqual(['it-matrix-multi-first', 'it-matrix-multi-second'])
      expect(payload.currentRole).toBe(multiSecondRoleId)
      expect(payload.currentRoleName).toBe('it-matrix-multi-second')
      expect(payload.roleNames[0]).toBe('it-matrix-multi-first')
      const permissions = await permissionStrings(actorClient)
      expect(permissions).toEqual(
        expect.arrayContaining([AppPermissions.SETTING.READ, AppPermissions.LOGGER.LIST]),
      )
    } finally {
      await pg().query('UPDATE sys_user SET current_role_id = $2 WHERE id = $1', [
        multi.userId,
        multiFirstRoleId,
      ])
    }

    // root 短路与 roleNames[0] 无关：低 role_id 自定义角色排首位也要命中 root
    const lowRoleId = LOW_ROLE_ID()
    expect(lowRoleId < rootRoleId).toBe(true)
    const lowRole = await createRole({
      id: lowRoleId,
      name: `it-rolemode-low-first-${seed8}`,
      menuIds: [],
      dataScope: DataScope.SELF,
    })
    const user = await createUser('root-second')
    await setUserAccess(user.userId, [rootRoleId, lowRole], {
      roleMode: WalnutAdminConstRoleMode.COMBINE,
      currentRoleId: lowRole,
    })
    const tokens = await login(actorClient, user.fixture)
    const payload = decodeAt(tokens.accessToken)
    expect(payload.roleIds).toEqual([lowRole, rootRoleId])
    expect(payload.roleNames[0]).toBe(`it-rolemode-low-first-${seed8}`)
    expect(payload.roleNames).toContain('root')
    expect(payload.currentRole).toBe(lowRole)
    expect(payload.currentRoleName).toBe(`it-rolemode-low-first-${seed8}`)

    // root 权限短路：即使 roleNames[0] 不是 root，/system/role/list 仍 20000
    expectOk(
      await actorClient.root('POST', actorClient.apiPath('/system/role/list'), {}),
      'root short-circuit regardless of roleNames[0]',
    )
    const permissions = await permissionStrings(actorClient)
    expect(permissions).toContain(SystemPermissions.ROLE.LIST)
  })

  it('effective roleMode 矩阵：LOCAL/GLOBAL × 行值 × SWITCH-bound-root-current-low 不绕过 root 判据', async () => {
    const user = await createUser('root-low-current')
    // REV-ARCH-01：目标绑定 root 但处于 SWITCH + 当前低权角色，仍必须受保护
    const switchedRootTarget = await createUser('root-low-target')
    await setUserAccess(switchedRootTarget.userId, [guardRoleId, rootRoleId], {
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRoleId: guardRoleId,
    })
    // 2B step-up 挑战需要可用验证方式：给 root 有效角色矩阵用户绑定安全邮箱
    const identityService = app.get(SysUserIdentitySharedService)
    await identityService.createIdentity(
      user.userId,
      'emailAddress',
      'security',
      `id-rolemode-guard-${seed8}@example.com`,
    )
    await identityService.verifyIdentity(user.userId, 'emailAddress', 'security')
    const rootTargetId = matrix.accounts.root.userId
    const normalTargetId = matrix.accounts.admin.userId
    const guardRoleName = `it-rolemode-guard-${seed8}`

    const setRowMode = async (roleMode: string) => {
      await pg().query(
        'UPDATE sys_user SET role_mode = $2, current_role_id = $3, mfa_setup = true WHERE id = $1',
        [user.userId, roleMode, guardRoleId],
      )
      // 绕过 service 直写：手动失效数据权限描述符缓存（真实用户更新会 bump av + 失效 scope）
      await app.get(DataScopeService).invalidateForUser(user.userId)
    }

    const assertNonRoot = async () => {
      const permissions = await permissionStrings(actorClient)
      expect(permissions).not.toContain(SystemPermissions.ROLE.LIST)
      expect(permissions).toContain(SystemPermissions.USER.PASS.UPDATE)

      // 受保护目标保护：非 root 改 root 口令 → 40105（不是 40119 step-up）
      const updateStart = await actorClient.root(
        'POST',
        actorClient.apiPath('/auth/opaque/admin/password/update/start'),
        { id: rootTargetId, start: registrationRequest() },
      )
      expect(bodyOf(updateStart).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
      )

      // 目标绑定 root 但 SWITCH 当前低权角色：目标保护按绑定角色，不被降权绕过
      const switchedTargetStart = await actorClient.root(
        'POST',
        actorClient.apiPath('/auth/opaque/admin/password/update/start'),
        { id: switchedRootTarget.userId, start: registrationRequest() },
      )
      expect(bodyOf(switchedTargetStart).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
      )

      const clear = await actorClient.root(
        'POST',
        actorClient.apiPath('/auth/opaque/admin/password/clear'),
        { id: rootTargetId },
      )
      expect(bodyOf(clear).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

      // 内置角色名是保留名：低角色有效也可提交，但保留名不可经角色 API 新建（40000）
      const appRoleCreate = await actorClient.root('POST', actorClient.apiPath('/system/role'), {
        roleName: 'root',
        description: 'reserved role name must be rejected',
        order: 1,
        status: true,
      })
      expect(bodyOf(appRoleCreate).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

      // 数据权限按有效角色 SELF：读他人详情 40401（不能因绑定 root 拿到 ALL）
      const otherRead = await actorClient.root(
        'GET',
        actorClient.apiPath(`/system/user/${normalTargetId}`),
      )
      expect(bodyOf(otherRead).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)
    }

    const assertRootEffective = async () => {
      const permissions = await permissionStrings(actorClient)
      expect(permissions).toContain(SystemPermissions.ROLE.LIST)
      expectOk(
        await actorClient.root('POST', actorClient.apiPath('/system/role/list'), {}),
        'effective root role list',
      )

      // root 操作 root：未 step-up → 40119（已越过目标保护 40105）
      const updateStart = await actorClient.root(
        'POST',
        actorClient.apiPath('/auth/opaque/admin/password/update/start'),
        { id: rootTargetId, start: registrationRequest() },
      )
      expect(bodyOf(updateStart).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
      )

      // root 数据权限 ALL：可读普通目标
      expectOk(
        await actorClient.root('GET', actorClient.apiPath(`/system/user/${normalTargetId}`)),
        'effective root user read',
      )
    }

    // 绑定 [root, guardLow]，junction 逆序插入，当前角色指向低权角色
    await setUserAccess(user.userId, [guardRoleId, rootRoleId], {
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRoleId: guardRoleId,
    })

    // 1) LOCAL + 行值 switchable → effective SWITCH（当前低权角色）→ 非 root
    await setRowMode(WalnutAdminConstRoleMode.SWITCH)
    let tokens = await login(actorClient, user.fixture)
    let payload = decodeAt(tokens.accessToken)
    expect(payload.roleMode).toBe(WalnutAdminConstRoleMode.SWITCH)
    const expectedRoleIds = [guardRoleId, rootRoleId].sort()
    const expectedRoleNames = expectedRoleIds.map((roleId) =>
      roleId === rootRoleId ? 'root' : guardRoleName,
    )
    expect(payload.roleIds).toEqual(expectedRoleIds)
    expect(payload.roleNames).toEqual(expectedRoleNames)
    expect(payload.currentRole).toBe(guardRoleId)
    expect(payload.currentRoleName).toBe(guardRoleName)
    await assertNonRoot()

    // 2) LOCAL + 行值 combinable → effective COMBINE（root 生效）
    await setRowMode(WalnutAdminConstRoleMode.COMBINE)
    tokens = await login(actorClient, user.fixture)
    payload = decodeAt(tokens.accessToken)
    expect(payload.roleMode).toBe(WalnutAdminConstRoleMode.COMBINE)
    await assertRootEffective()

    // 3) GLOBAL switchable + 行值 combinable → effective SWITCH（行值被全局覆盖）→ 非 root
    await setRowMode(WalnutAdminConstRoleMode.COMBINE)
    await withFunctionalRole(
      WalnutAdminConstAppSettingScopeType.GLOBAL,
      WalnutAdminConstRoleMode.SWITCH,
      async () => {
        tokens = await login(actorClient, user.fixture)
        payload = decodeAt(tokens.accessToken)
        expect(payload.roleMode).toBe(WalnutAdminConstRoleMode.COMBINE)
        await assertNonRoot()
      },
    )

    // 4) GLOBAL combinable + 行值 switchable → effective COMBINE（行值被全局覆盖）→ root 生效
    await setRowMode(WalnutAdminConstRoleMode.SWITCH)
    await withFunctionalRole(
      WalnutAdminConstAppSettingScopeType.GLOBAL,
      WalnutAdminConstRoleMode.COMBINE,
      async () => {
        tokens = await login(actorClient, user.fixture)
        payload = decodeAt(tokens.accessToken)
        expect(payload.roleMode).toBe(WalnutAdminConstRoleMode.SWITCH)
        await assertRootEffective()
      },
    )
  })

  it('switchRole / switchRoleMode：AT 快照、旧 AT 40120、refresh 后权限按当前角色/模式重算', async () => {
    // 低 id 角色授予 setting:read，高 id 角色授予 logger:list；当前角色指向更高 id
    const lowIdRole = await createRole({
      id: A_ROLE_ID(),
      name: `it-rolemode-a-${seed8}`,
      menuIds: [await createElementMenu(AppPermissions.SETTING.READ, 'a-read')],
      dataScope: DataScope.SELF,
    })
    const highIdRole = await createRole({
      id: B_ROLE_ID(),
      name: `it-rolemode-b-${seed8}`,
      menuIds: [await createElementMenu(AppPermissions.LOGGER.LIST, 'b-log')],
      dataScope: DataScope.SELF,
    })

    const user = await createUser('switchable')
    await setUserAccess(user.userId, [highIdRole, lowIdRole], {
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRoleId: highIdRole,
    })

    const tokens = await login(actorClient, user.fixture)
    let payload = decodeAt(tokens.accessToken)
    expect(payload.roleIds).toEqual([lowIdRole, highIdRole])
    expect(payload.roleNames).toEqual([`it-rolemode-a-${seed8}`, `it-rolemode-b-${seed8}`])
    expect(payload.currentRole).toBe(highIdRole)
    expect(payload.currentRoleName).toBe(`it-rolemode-b-${seed8}`)
    expect(payload.roleNames[0]).toBe(`it-rolemode-a-${seed8}`)

    let permissions = await permissionStrings(actorClient)
    expect(permissions).toContain(AppPermissions.LOGGER.LIST)
    expect(permissions).not.toContain(AppPermissions.SETTING.READ)

    // 切到低 id 角色：成功后旧 AT 40120，refresh 出新 AT
    const switchRes = await actorClient.root(
      'PATCH',
      actorClient.apiPath(`/system/user/me/role/switch/${lowIdRole}`),
    )
    expectOk(switchRes, 'switchRole to low role')
    expect(bodyOf<boolean>(switchRes).data).toBe(true)

    const stale = await actorClient.root('GET', actorClient.apiPath('/auth/permissions'))
    expect(bodyOf(stale).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
    )

    const newAt = await refreshAuth(actorClient)
    payload = decodeAt(newAt)
    expect(payload.roleIds).toEqual([lowIdRole, highIdRole])
    expect(payload.currentRole).toBe(lowIdRole)
    expect(payload.currentRoleName).toBe(`it-rolemode-a-${seed8}`)
    permissions = await permissionStrings(actorClient)
    expect(permissions).toContain(AppPermissions.SETTING.READ)
    expect(permissions).not.toContain(AppPermissions.LOGGER.LIST)

    // 不在 junction 的角色 → 40000
    const badRole = await actorClient.root(
      'PATCH',
      actorClient.apiPath(`/system/user/me/role/switch/${randomUUID()}`),
    )
    expect(bodyOf(badRole).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    // 行值切 COMBINE：旧 AT 40120；refresh 后权限为两角色并集，currentRole 保持
    const modeRes = await actorClient.root(
      'PATCH',
      actorClient.apiPath('/system/user/me/roleMode/switch/combinable'),
    )
    expectOk(modeRes, 'switchRoleMode to combinable')
    expect(
      bodyOf(await actorClient.root('GET', actorClient.apiPath('/auth/permissions'))).code,
    ).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE)
    const combineAt = await refreshAuth(actorClient)
    payload = decodeAt(combineAt)
    expect(payload.roleMode).toBe(WalnutAdminConstRoleMode.COMBINE)
    expect(payload.currentRole).toBe(lowIdRole)
    permissions = await permissionStrings(actorClient)
    expect(permissions).toContain(AppPermissions.SETTING.READ)
    expect(permissions).toContain(AppPermissions.LOGGER.LIST)

    // COMBINE 行值下 switchRole 被业务拒绝 40000
    const combineSwitch = await actorClient.root(
      'PATCH',
      actorClient.apiPath(`/system/user/me/role/switch/${highIdRole}`),
    )
    expect(bodyOf(combineSwitch).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
  })

  it('停用当前角色（SWITCH）mid-session：旧 AT 40120 → refresh 40104（RT 不轮换）→ 启用后恢复', async () => {
    const menuId = await createElementMenu(AppPermissions.SETTING.READ, 'disable-role')
    const roleId = await createRole({
      name: `it-rolemode-disable-${seed8}`,
      menuIds: [menuId],
      dataScope: DataScope.SELF,
    })
    const roleName = `it-rolemode-disable-${seed8}`
    const user = await createUser('disable-current-role')
    await setUserAccess(user.userId, [roleId], {
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRoleId: roleId,
    })
    await login(actorClient, user.fixture)
    const beforeRows = await activeRtRows(user.userId, actorClient.deviceId)
    expect(beforeRows).toHaveLength(1)
    expect(beforeRows[0]?.revoked).toBe(false)
    expect(await permissionStrings(actorClient)).toContain(AppPermissions.SETTING.READ)
    const readBefore = await actorClient.root(
      'GET',
      actorClient.apiPath(`/app/setting/${randomUUID()}`),
    )
    expect(bodyOf(readBefore).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)

    // root 停用角色
    expectOk(
      await rootClient.root('PUT', rootClient.apiPath(`/system/role/${roleId}`), {
        status: false,
      }),
      'disable role by root',
    )

    const stale = await actorClient.root('GET', actorClient.apiPath('/auth/permissions'))
    expect(bodyOf(stale).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
    )

    // refresh：SWITCH 当前角色停用 → 40104；事务回滚，RT 行未被轮换/撤销
    const blockedRefresh = await actorClient.root('POST', actorClient.apiPath('/auth/refresh'))
    expect(bodyOf(blockedRefresh).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED,
    )
    expect(await activeRtRows(user.userId, actorClient.deviceId)).toEqual(beforeRows)

    // 启用角色后（版本再次 bump）同一 RT 可刷新恢复
    expectOk(
      await rootClient.root('PUT', rootClient.apiPath(`/system/role/${roleId}`), {
        status: true,
      }),
      're-enable role by root',
    )
    await refreshAuth(actorClient)
    const afterPayload = decodeAt(actorClient.getAuth()!.accessToken)
    expect(afterPayload.roleNames).toContain(roleName)
    expect(await permissionStrings(actorClient)).toContain(AppPermissions.SETTING.READ)
    const readAfter = await actorClient.root(
      'GET',
      actorClient.apiPath(`/app/setting/${randomUUID()}`),
    )
    expect(bodyOf(readAfter).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)
  })

  it('COMBINE 停用单个角色：旧 AT 40120 → refresh 收缩为剩余启用角色与权限', async () => {
    const roleA = await createRole({
      name: `it-rolemode-combine-a-${seed8}`,
      menuIds: [await createElementMenu(AppPermissions.SETTING.READ, 'combine-a')],
      dataScope: DataScope.SELF,
    })
    const roleB = await createRole({
      name: `it-rolemode-combine-b-${seed8}`,
      menuIds: [await createElementMenu(AppPermissions.LOGGER.LIST, 'combine-b')],
      dataScope: DataScope.SELF,
    })
    const roleBName = `it-rolemode-combine-b-${seed8}`
    const user = await createUser('combine-disable-role')
    await setUserAccess(user.userId, [roleA, roleB], {
      roleMode: WalnutAdminConstRoleMode.COMBINE,
      currentRoleId: roleA,
    })
    await login(actorClient, user.fixture)
    let permissions = await permissionStrings(actorClient)
    expect(permissions).toEqual(
      expect.arrayContaining([AppPermissions.SETTING.READ, AppPermissions.LOGGER.LIST]),
    )

    expectOk(
      await rootClient.root('PUT', rootClient.apiPath(`/system/role/${roleA}`), {
        status: false,
      }),
      'disable roleA',
    )
    expect(
      bodyOf(await actorClient.root('GET', actorClient.apiPath('/auth/permissions'))).code,
    ).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE)

    await refreshAuth(actorClient)
    const payload = decodeAt(actorClient.getAuth()!.accessToken)
    expect(payload.roleNames).toEqual([roleBName])
    permissions = await permissionStrings(actorClient)
    expect(permissions).toContain(AppPermissions.LOGGER.LIST)
    expect(permissions).not.toContain(AppPermissions.SETTING.READ)

    // 恢复角色：再次 bump，旧 AT 40120，刷新后恢复两角色并集
    expectOk(
      await rootClient.root('PUT', rootClient.apiPath(`/system/role/${roleA}`), {
        status: true,
      }),
      're-enable roleA',
    )
    expect(
      bodyOf(await actorClient.root('GET', actorClient.apiPath('/auth/permissions'))).code,
    ).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE)
    await refreshAuth(actorClient)
    const restored = decodeAt(actorClient.getAuth()!.accessToken)
    expect(restored.roleNames).toHaveLength(2)
    permissions = await permissionStrings(actorClient)
    expect(permissions).toContain(AppPermissions.SETTING.READ)
    expect(permissions).toContain(AppPermissions.LOGGER.LIST)
  })

  it('停用菜单 mid-session：旧 AT 保持有效（无 40120），/auth/permissions 与 guard 实时按新菜单', async () => {
    // 菜单写用例必须真实停用/删除菜单行，不能拿 seed 行做实验（全局唯一后同权限无法再建
    // 第二行）。用测试专用授予侧通配 `app:setting:*` 命中 SETTING.READ：既保留 guard 语义
    // （放行 → 40401；撤销 → 40105），又能安全清理自建行。
    const settingWildcard = 'app:setting:*'
    const menuId = await createElementMenu(settingWildcard, 'disable-menu')
    const roleId = await createRole({
      name: `it-rolemode-menu-role-${seed8}`,
      menuIds: [menuId],
      dataScope: DataScope.SELF,
    })
    const user = await createUser('disable-menu')
    await setUserAccess(user.userId, [roleId], {
      roleMode: WalnutAdminConstRoleMode.COMBINE,
      currentRoleId: roleId,
    })
    const tokens = await login(actorClient, user.fixture)
    const payload = decodeAt(tokens.accessToken)
    const av = payload.av
    expect(typeof av).toBe('number')
    const snapshotKey = `AUTH:USER:AUTHZ:${user.userId}:${av}`
    expect(await actorClient.hasWalnutCacheKey(snapshotKey)).toBe(true)
    expect(await permissionStrings(actorClient)).toContain(settingWildcard)

    // root 通过 API 把 meta.status 置 false（菜单失效）
    expectOk(
      await rootClient.root('PUT', rootClient.apiPath(`/system/menu/${menuId}`), {
        meta: { permission: settingWildcard, status: false },
      }),
      'disable menu meta.status',
    )

    // 菜单写路径全清权限派生缓存 + bump 世代：用户快照/角色维度键立即失效
    expect(await actorClient.hasWalnutCacheKey(snapshotKey)).toBe(false)
    expect(await actorClient.hasWalnutCacheKey(`AUTH:ROLE:PERMISSIONS:${roleId}`)).toBe(false)
    expect(await actorClient.hasWalnutCacheKey('AUTH:GLOBAL:PERMISSIONS')).toBe(false)

    // 旧 AT 不因菜单变更失效（version 未 bump），但权限串实时去掉
    const afterDisablePerms = await permissionStrings(actorClient)
    expect(afterDisablePerms).not.toContain(settingWildcard)
    const guarded = await actorClient.root(
      'GET',
      actorClient.apiPath(`/app/setting/${randomUUID()}`),
    )
    expect(bodyOf(guarded).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    // 恢复菜单状态 → 权限串与 guard 放行恢复
    expectOk(
      await rootClient.root('PUT', rootClient.apiPath(`/system/menu/${menuId}`), {
        meta: { permission: settingWildcard, status: true },
      }),
      're-enable menu meta.status',
    )
    expect(await permissionStrings(actorClient)).toContain(settingWildcard)
    const readRestored = await actorClient.root(
      'GET',
      actorClient.apiPath(`/app/setting/${randomUUID()}`),
    )
    expect(bodyOf(readRestored).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)
  })

  it('删除菜单 mid-session：权限即时撤销、软删快照落库，guard 40105', async () => {
    // 同停用菜单：自建测试专用通配权限行（`app:*` 命中所选 `app:setting:read`），
    // 删除真实发生但只删自建行，不破坏 seed 菜单。
    const appWildcard = 'app:*'
    const menuId = await createElementMenu(appWildcard, 'delete-menu')
    const roleId = await createRole({
      name: `it-rolemode-delete-menu-role-${seed8}`,
      menuIds: [menuId],
      dataScope: DataScope.SELF,
    })
    const user = await createUser('delete-menu')
    await setUserAccess(user.userId, [roleId], {
      roleMode: WalnutAdminConstRoleMode.COMBINE,
      currentRoleId: roleId,
    })
    await login(actorClient, user.fixture)
    expect(await permissionStrings(actorClient)).toContain(appWildcard)
    const readBefore = await actorClient.root(
      'GET',
      actorClient.apiPath(`/app/setting/${randomUUID()}`),
    )
    expect(bodyOf(readBefore).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)

    expectOk(
      await rootClient.root('DELETE', rootClient.apiPath(`/system/menu/${menuId}`)),
      'delete menu by root',
    )

    const snapshots: Array<{ model_name: string }> = await pg().query(
      "SELECT model_name FROM sys_deleted WHERE deleted_id = $1 AND model_name = 'SysMenu'",
      [menuId],
    )
    expect(snapshots).toHaveLength(1)

    // 软删后旧 AT 仍有效（无 40120），但权限串与 guard 实时撤销
    const permsRes = await actorClient.root('GET', actorClient.apiPath('/auth/permissions'))
    expectOk(permsRes, 'permissions after menu delete')
    expect(bodyOf<{ permissionStrings: string[] }>(permsRes).data.permissionStrings).not.toContain(
      appWildcard,
    )
    const guarded = await actorClient.root(
      'GET',
      actorClient.apiPath(`/app/setting/${randomUUID()}`),
    )
    expect(bodyOf(guarded).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
    const menuRows: Array<{ c: number }> = await pg().query(
      'SELECT count(*)::int AS c FROM sys_menu WHERE id = $1',
      [menuId],
    )
    expect(menuRows[0]?.c).toBe(0)
  })

  it('登录拒绝：禁用账号 / 仅绑定停用角色 / 无角色 一律 40103（不签发会话）', async () => {
    // 禁用账号（账号矩阵 disabled）
    const disabledAttempt = await attemptLogin(actorClient, matrix.accounts.disabled)
    expect(disabledAttempt.code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )
    expect(disabledAttempt.data).toBeNull()

    // 仅绑定停用角色
    const disabledRoleId = await createRole({
      name: `it-rolemode-disabled-role-${seed8}`,
      menuIds: [],
      status: false,
    })
    const disabledRoleUser = await createUser('disabled-role')
    await setUserAccess(disabledRoleUser.userId, [disabledRoleId], {
      roleMode: WalnutAdminConstRoleMode.COMBINE,
      currentRoleId: disabledRoleId,
    })
    const disabledRoleAttempt = await attemptLogin(actorClient, disabledRoleUser.fixture)
    expect(disabledRoleAttempt.code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )
    expect(disabledRoleAttempt.data).toBeNull()

    // 无角色用户（junction 为空）
    const noRoleUser = await createUser('no-role')
    await pg().query('DELETE FROM sys_user_role WHERE user_id = $1', [noRoleUser.userId])
    await pg().query(
      'UPDATE sys_user SET role_mode = $2, current_role_id = NULL, mfa_setup = true WHERE id = $1',
      [noRoleUser.userId, WalnutAdminConstRoleMode.COMBINE],
    )
    const noRoleAttempt = await attemptLogin(actorClient, noRoleUser.fixture)
    expect(noRoleAttempt.code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )
    expect(noRoleAttempt.data).toBeNull()

    // 拒绝路径不新增假会话：三账号在 actorClient 设备上都没有现役 RT
    for (const userId of [
      matrix.accounts.disabled.userId,
      disabledRoleUser.userId,
      noRoleUser.userId,
    ]) {
      const rows = await activeRtRows(userId, actorClient.deviceId)
      expect(rows.every((row) => row.revoked === true)).toBe(true)
    }
  })
})
