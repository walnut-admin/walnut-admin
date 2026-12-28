/**
 * 模块 spec ②：角色（CRUD / 授权回收 / 与用户的权限生效链）。
 *
 * 服务端真源（写断言前已对照）：
 * - **list 行不含 menus / deptIds**（`SysRoleDTOListResponse` = RealPartialType(SysRoleDTOSafeWithoutMenus)），
 *   关联数据只在**详情端点** `GET /system/role/:id` 里（`findByIdWithUsersCount` 并回
 *   junction 读出的 menus / deptIds + usersCount）。这就是 R2 时发现的「别在 list 行上断言关联」；
 * - create/update 的 menus / deptIds 走 `sys_role_menu` / `sys_role_dept` junction，update 时
 *   `menus` 未给不动、给了整组替换（`role.basic.repository.ts`）；
 */
import type { SystemRole, SystemUser } from '@walnut/api-types'
import type { SystemRoleListPage } from '../../lib/protocol/api-types.ts'
import {
  createLoginableUser,
  deleteLoginableUser,
  loginAs,
  uniqueUserName,
} from '../../lib/account-fixtures.ts'
import {
  deleteRoleById,
  deleteUserByUserName,
  findElementMenuIdByPermission,
  findRoleIdByName,
  withPg,
} from '../../lib/pg.ts'
import { WalnutProtocolRequestError } from '../../lib/protocol/client.ts'
import {
  AuthRoutes,
  DataScope,
  SystemPermissions,
  SystemRoutes,
  WalnutAdminConstAppResponseCode,
} from '../../lib/protocol/contract.ts'
import { rootClient } from '../../lib/protocol/root-client.ts'
import {
  readLatestUserAuthzSnapshot,
  readRolePermissionsCache,
  readUserAuthzSnapshots,
  readUserAuthzVersion,
  withRedis,
} from '../../lib/redis.ts'
import { expect, test } from '../fixtures.ts'

/** seed 里带授权的非 root 角色（test-home 有 1 条 menu junction；权限按全局 RBAC 授权生效） */
const SEED_ROLE_WITH_MENUS = 'test-home'

/**
 * 三个稳定权限串（seed 的 element 菜单；A/B 用于授权整组替换，C 用于用户换角色）。
 * 选 LIST 权限：它们对应只读 list 端点，可以让非 root 用户真实调用带 `@HasPermission` 的
 * 业务端点（成功 20000 / 未授予 40105），从而经 `RbacAuthorizationProvider.getPermissions`
 * 写入并验证分层权限缓存（不产生业务行副作用）。
 */
const PERM_A = SystemPermissions.USER.LIST
const PERM_B = SystemPermissions.ROLE.LIST
const PERM_C = SystemPermissions.DICT.TYPE.LIST

async function permissionStrings(
  client: Awaited<ReturnType<typeof rootClient>>,
): Promise<string[]> {
  const permissions = await client.root<{ permissionStrings: string[] }>(
    'GET',
    AuthRoutes.PERMISSIONS,
  )
  return permissions.permissionStrings
}

/** 角色显式安全属性（响应面字段；api-types 生成物重导前用可选字段兼容旧 schema） */
type RoleWithFlags = SystemRole & {
  isSuper?: boolean
  isReadOnly?: boolean
  requireMfa?: boolean
  isProtected?: boolean
}

async function newRole(
  root: Awaited<ReturnType<typeof rootClient>>,
  name: string,
  menus: string[],
): Promise<RoleWithFlags> {
  return root.root<RoleWithFlags>('POST', SystemRoutes.ROLE, {
    roleName: name,
    description: `${name} description`,
    order: 100,
    status: true,
    menus,
  })
}

/** 带 @HasPermission 的只读 list 端点载荷（过滤条件无意义，只为走权限守卫） */
function listProbePayload(field: string, value: string): Record<string, unknown> {
  return {
    filters: [{ field, op: 'like', value }],
    page: { page: 1, pageSize: 1 },
  }
}

function userListProbe(): Record<string, unknown> {
  return listProbePayload('userName', 'e2e-role-perm-probe')
}

function roleListProbe(): Record<string, unknown> {
  return listProbePayload('roleName', 'e2e-role-perm-probe')
}

function dictTypeListProbe(): Record<string, unknown> {
  return listProbePayload('type', 'e2e-role-perm-probe')
}

/** 断言协议请求以指定业务码失败（例如权限守卫 40105 / 授权版本落后 40120） */
async function expectErrorCode(
  request: Promise<unknown>,
  code: number,
  message: string,
): Promise<void> {
  let caught: unknown
  try {
    await request
  } catch (error) {
    caught = error
  }
  expect(caught, message).toBeInstanceOf(WalnutProtocolRequestError)
  expect((caught as WalnutProtocolRequestError).code, message).toBe(code)
}

test(
  '角色：list 行不带关联、详情端点带 menus/deptIds；授权回收与 usersCount 同步',
  { tag: '@smoke' },
  async () => {
    const root = await rootClient()
    const roleName = uniqueUserName('e2e-role')
    let roleId = ''
    let userName = ''

    try {
      // 1. list 行：关联字段**不在**（R2 对照点）；usersCount 在
      const list = await root.root<SystemRoleListPage>('POST', `${SystemRoutes.ROLE}/list`, {
        filters: [{ field: 'roleName', op: 'eq', value: SEED_ROLE_WITH_MENUS }],
        page: { page: 1, pageSize: 20 },
      })
      expect(list.total).toBe(1)
      expect(list.data).toHaveLength(1)
      const listRow = list.data[0]!
      expect(listRow.roleName).toBe(SEED_ROLE_WITH_MENUS)
      expect(typeof listRow.usersCount, 'role/list 行缺 usersCount').toBe('number')
      expect('menus' in listRow, 'role/list 行不应带 menus（详情端点才是关联数据源）').toBe(false)
      expect('deptIds' in listRow, 'role/list 行不应带 deptIds').toBe(false)

      // 2. 详情端点：menus / deptIds / usersCount 三件套都在
      const seedRoleId = await withPg((pg) => findRoleIdByName(pg, SEED_ROLE_WITH_MENUS))
      const seedDetail = await root.root<SystemRole>('GET', `${SystemRoutes.ROLE}/${seedRoleId}`)
      expect(seedDetail.roleName).toBe(SEED_ROLE_WITH_MENUS)
      expect(Array.isArray(seedDetail.menus), 'role 详情缺 menus 数组').toBe(true)
      expect(seedDetail.menus.length, `${SEED_ROLE_WITH_MENUS} 在 seed 里应有 1 条菜单授权`).toBe(1)
      expect(Array.isArray(seedDetail.deptIds), 'role 详情缺 deptIds 数组').toBe(true)
      expect(typeof seedDetail.usersCount).toBe('number')

      // 3. 建角色（挂 seed 的 element 菜单 PERM_A）→ 详情回读
      const menuA = await withPg((pg) => findElementMenuIdByPermission(pg, PERM_A))
      const menuB = await withPg((pg) => findElementMenuIdByPermission(pg, PERM_B))
      const created = await newRole(root, roleName, [menuA])
      roleId = created.id
      expect(created.id).toMatch(/^[0-9a-f-]{36}$/)
      expect(created.menus).toEqual([menuA])
      expect(created.dataScope, '未传 dataScope 时应回落到 DDL 默认 ALL').toBe(DataScope.ALL)
      expect(created.isSuper, '新角色默认不是 super').toBe(false)
      expect(created.isReadOnly, '新角色默认不是只读').toBe(false)
      expect(created.isProtected, '新角色默认不是受保护角色').toBe(false)
      expect(created.requireMfa, '新角色默认 require_mfa=true（DDL 默认）').toBe(true)

      const detailAfterCreate = await root.root<RoleWithFlags>(
        'GET',
        `${SystemRoutes.ROLE}/${roleId}`,
      )
      expect(detailAfterCreate.menus).toEqual([menuA])
      expect(detailAfterCreate.deptIds).toEqual([])
      expect(detailAfterCreate.usersCount).toBe(0)
      expect(detailAfterCreate.requireMfa, '详情没有回读 requireMfa 默认值').toBe(true)

      // 4. 授权整组替换（A → B）：旧授权被回收、新授权生效
      const updated = await root.root<RoleWithFlags>('PUT', `${SystemRoutes.ROLE}/${roleId}`, {
        roleName,
        description: `${roleName} updated`,
        order: 101,
        status: true,
        menus: [menuB],
        requireMfa: false,
      })
      expect(updated.menus).toEqual([menuB])
      expect(updated.requireMfa, 'requireMfa 应可经 PUT 编辑（false 未生效）').toBe(false)

      const detailAfterUpdate = await root.root<RoleWithFlags>(
        'GET',
        `${SystemRoutes.ROLE}/${roleId}`,
      )
      expect(detailAfterUpdate.menus, '角色授权没有整组替换为 B').toEqual([menuB])
      expect(detailAfterUpdate.description).toBe(`${roleName} updated`)
      expect(detailAfterUpdate.order).toBe(101)
      expect(detailAfterUpdate.requireMfa, '详情没有回读可编辑后的 requireMfa=false').toBe(false)

      // 5. 与用户关联：建号挂角色 → 角色详情 usersCount 同步 + 用户详情 roles 直断言
      userName = uniqueUserName('e2e-role-user')
      const user = await root.root<SystemUser>('POST', SystemRoutes.USER, {
        userName,
        status: true,
        roles: [roleId],
      })
      expect(user.roles ?? []).toContain(roleId)

      const detailWithUser = await root.root<SystemRole>('GET', `${SystemRoutes.ROLE}/${roleId}`)
      expect(detailWithUser.usersCount, '角色挂上用户后 usersCount 仍为 0').toBe(1)

      // ③：用户详情响应直出 roles（uuid 数组，与 roles_list 同源）——
      // 关联证据不再需要绕道角色详情的 usersCount（两条断言都留：各有各的语义）。
      const userDetail = await root.root<SystemUser>('GET', `${SystemRoutes.USER}/${user.id}`)
      expect(userDetail.userName).toBe(userName)
      expect(userDetail.roles, '用户详情缺 roles（角色关联直断言）').toEqual([roleId])
      expect(
        userDetail.roles_list?.map((row) => row.id),
        '用户详情 roles_list 与 roles 不同源',
      ).toEqual([roleId])
    } finally {
      if (userName !== '') {
        await withPg((pg) => deleteUserByUserName(pg, userName)).catch(() => {})
      }
      if (roleId !== '') {
        await withPg((pg) => deleteRoleById(pg, roleId)).catch(() => {})
      }
    }
  },
)

test(
  '角色授权变化 → 用户权限串变化：缓存失效 + /auth/permissions 重算 + 用户换角色',
  { tag: '@smoke' },
  async () => {
    const root = await rootClient()
    const roleName = uniqueUserName('e2e-role-perm')
    const role2Name = uniqueUserName('e2e-role-perm2')
    let roleId = ''
    let role2Id = ''
    let user: Awaited<ReturnType<typeof createLoginableUser>> | null = null

    try {
      const menuA = await withPg((pg) => findElementMenuIdByPermission(pg, PERM_A))
      const menuB = await withPg((pg) => findElementMenuIdByPermission(pg, PERM_B))
      const menuC = await withPg((pg) => findElementMenuIdByPermission(pg, PERM_C))

      const role = await newRole(root, roleName, [menuA])
      roleId = role.id
      const role2 = await newRole(root, role2Name, [menuC])
      role2Id = role2.id

      // 非 root 用户：真实 OPAQUE 登录 → 绑定 TOTP（把 mfa_setup 置 true，才能过 MFA guard）
      const createdUser = await createLoginableUser(root, {
        userNamePrefix: 'e2e-role-perm-user',
        roleId,
      })
      user = createdUser
      const userClient = await loginAs(createdUser)
      await userClient.bindTotp()

      // 初始授权：只有 A
      const before = await permissionStrings(userClient)
      expect(before, `初始角色应授予 ${PERM_A}`).toContain(PERM_A)
      expect(before, `初始角色不应授予 ${PERM_B}`).not.toContain(PERM_B)
      expect(before, `初始角色不应授予 ${PERM_C}`).not.toContain(PERM_C)

      // 新语义：/auth/permissions 只读 DB 返回菜单，**不再写**旧的设备维度 AUTH:PERMISSIONS，
      // 也不写角色维度缓存；登录本身只写用户级授权快照的角色面（permissions 尚未派生）
      const snapshotAfterLogin = await withRedis((redis) =>
        readLatestUserAuthzSnapshot(redis, createdUser.userId),
      )
      expect(snapshotAfterLogin, '登录后没有写用户级授权快照 AUTH:USER:AUTHZ').not.toBeNull()
      expect(snapshotAfterLogin!.value.roleIds ?? []).toContain(roleId)
      expect(
        snapshotAfterLogin!.value.permissions,
        '登录快照不应预填 permissions 面（尚未派生）',
      ).toBeUndefined()
      expect(
        await withRedis((redis) => readRolePermissionsCache(redis, roleId)),
        '/auth/permissions 不应写 AUTH:ROLE:PERMISSIONS 角色缓存',
      ).toBeNull()

      // 触发权限守卫：带 @HasPermission 的 user/list（PERM_A 已授予 → 20000）。
      // Provider 首次派生：写 AUTH:ROLE:PERMISSIONS:<roleId> + 回写快照 permissions 面
      await userClient.root('POST', `${SystemRoutes.USER}/list`, userListProbe())
      expect(
        await withRedis((redis) => readRolePermissionsCache(redis, roleId)),
        '带权限点的端点没有写 AUTH:ROLE:PERMISSIONS 角色缓存',
      ).toEqual([PERM_A])
      const snapshotAfterGuard = await withRedis((redis) =>
        readLatestUserAuthzSnapshot(redis, createdUser.userId),
      )
      expect(
        snapshotAfterGuard!.value.permissions,
        '首次派生后没有回写快照 permissions 面',
      ).toEqual([PERM_A])
      // 未授予的权限点仍被拒：缓存命中但全串不匹配 → 40105
      await expectErrorCode(
        userClient.root('POST', `${SystemRoutes.ROLE}/list`, roleListProbe()),
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
        `未授予 ${PERM_B} 时应在权限守卫被拒（40105）`,
      )

      // 角色授权整组替换 A → B：bump 成员授权版本 + 清成员快照 + 清角色派生缓存
      const versionBeforeUpdate = await withRedis((redis) =>
        readUserAuthzVersion(redis, createdUser.userId),
      )
      await root.root<SystemRole>('PUT', `${SystemRoutes.ROLE}/${roleId}`, {
        roleName,
        description: `${roleName} updated`,
        order: 100,
        status: true,
        menus: [menuB],
      })
      expect(
        await withRedis((redis) => readRolePermissionsCache(redis, roleId)),
        '角色授权变化后 AUTH:ROLE:PERMISSIONS 角色缓存没有被清',
      ).toBeNull()
      expect(
        await withRedis((redis) => readUserAuthzSnapshots(redis, createdUser.userId)),
        '角色授权变化后用户的 AUTH:USER:AUTHZ 快照没有被清',
      ).toEqual([])
      const versionAfterUpdate = await withRedis((redis) =>
        readUserAuthzVersion(redis, createdUser.userId),
      )
      expect(versionAfterUpdate, '角色授权变化后用户授权版本没有 INCR').toBeGreaterThan(
        versionBeforeUpdate,
      )

      // 角色授权变化 INCR 授权版本 —— 旧 AT 下一次请求 40120，先 refresh
      await expectErrorCode(
        userClient.root('POST', `${SystemRoutes.USER}/list`, userListProbe()),
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
        '角色授权变化后旧 AT 应 40120（授权版本失效）',
      )
      await userClient.refresh()
      const snapshotAfterRefresh = await withRedis((redis) =>
        readLatestUserAuthzSnapshot(redis, createdUser.userId),
      )
      expect(
        snapshotAfterRefresh!.value.permissions,
        'refresh 快照不应预填 permissions 面（待首次派生）',
      ).toBeUndefined()

      // 新授权 B：受权限门禁端点 20000 → 角色缓存按新菜单重算 + 快照权限面覆盖为 B
      await userClient.root('POST', `${SystemRoutes.ROLE}/list`, roleListProbe())
      expect(
        await withRedis((redis) => readRolePermissionsCache(redis, roleId)),
        '角色改授 B 后角色缓存没有按新菜单重算',
      ).toEqual([PERM_B])
      const snapshotAfterRoleUpdate = await withRedis((redis) =>
        readLatestUserAuthzSnapshot(redis, createdUser.userId),
      )
      expect(
        snapshotAfterRoleUpdate!.value.permissions,
        '角色改授 B 后快照权限面没有重算为 B',
      ).toEqual([PERM_B])

      const afterRoleUpdate = await permissionStrings(userClient)
      expect(afterRoleUpdate, '角色改授 B 后权限串没有变化').toContain(PERM_B)
      expect(afterRoleUpdate, '角色改授 B 后旧权限串 A 仍然存在').not.toContain(PERM_A)

      // 用户角色整组替换（role1 → role2）：bump 本人授权版本 + 清本人快照（不动角色共享缓存）
      const versionBeforeUserUpdate = await withRedis((redis) =>
        readUserAuthzVersion(redis, createdUser.userId),
      )
      await root.root<SystemUser>('PUT', `${SystemRoutes.USER}/${createdUser.userId}`, {
        userName: createdUser.userName,
        status: true,
        roles: [role2Id],
      })
      expect(
        await withRedis((redis) => readUserAuthzSnapshots(redis, createdUser.userId)),
        '用户角色整组替换后 AUTH:USER:AUTHZ 快照没有被清',
      ).toEqual([])
      expect(
        await withRedis((redis) => readUserAuthzVersion(redis, createdUser.userId)),
        '用户角色整组替换后授权版本没有 INCR',
      ).toBeGreaterThan(versionBeforeUserUpdate)
      await expectErrorCode(
        userClient.root('POST', `${SystemRoutes.USER}/list`, userListProbe()),
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
        '用户角色整组替换后旧 AT 应 40120（授权版本失效）',
      )

      // 用户 roles 整组替换同样 INCR 版本，先 refresh 再重拉权限
      await userClient.refresh()
      // role2 授予 C（dict:type:list）：受权限门禁端点 20000 → role2 缓存写入 + 快照权限面为 C
      await userClient.root('POST', `${SystemRoutes.DICT_TYPE}/list`, dictTypeListProbe())
      expect(
        await withRedis((redis) => readRolePermissionsCache(redis, role2Id)),
        '换到 role2 后 AUTH:ROLE:PERMISSIONS 没有写入 role2 的权限串',
      ).toEqual([PERM_C])
      const snapshotAfterUserUpdate = await withRedis((redis) =>
        readLatestUserAuthzSnapshot(redis, createdUser.userId),
      )
      expect(
        snapshotAfterUserUpdate!.value.permissions,
        '用户换到 role2 后快照权限面应重算为 C',
      ).toEqual([PERM_C])
      expect(snapshotAfterUserUpdate!.value.permissions).not.toContain(PERM_B)

      const afterUserUpdate = await permissionStrings(userClient)
      expect(afterUserUpdate, '用户换到 role2 后权限串应含 C').toContain(PERM_C)
      expect(afterUserUpdate, '用户换到 role2 后不应再有 role1 的 B').not.toContain(PERM_B)
    } finally {
      if (user !== null) {
        await deleteLoginableUser(user).catch(() => {})
      }
      for (const id of [role2Id, roleId]) {
        if (id !== '') {
          await withPg((pg) => deleteRoleById(pg, id)).catch(() => {})
        }
      }
    }
  },
)
