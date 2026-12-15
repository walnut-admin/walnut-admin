/**
 * 模块 spec ①：菜单（树形 / CRUD / 权限串生效路径）。
 *
 * 服务端真源（写断言前已对照）：
 * - `/system/menu/tree` 返回 `{ fullTree, treeWithoutTypeElement, menuActiveNamesOptions }`
 *   （`menu.shared.service.getMenuTreeAndTreeWithoutTypeElement`）：fullTree 是**去掉合成根**的
 *   全量树；treeWithoutTypeElement 递归过滤 `type === element`；
 * - create/read/update/delete 都由 controller 调 `assembleSysMenu` 把 19 个拍平列组装回 `meta`
 *   （`menu.dto.ts`），所以 wire 上断言的是 `meta.permission` 而不是拍平列；
 */
import type {
  SystemMenu,
  SystemMenuMeta,
  SystemMenuTree,
  SystemMenuTreeResponse,
} from '@walnut/api-types'
import type { LoginableUser } from '../../lib/account-fixtures.ts'
import type { SystemMenuListPage } from '../../lib/protocol/api-types.ts'
import { randomBytes } from 'node:crypto'
import {
  createLoginableUser,
  deleteLoginableUser,
  loginAs,
  uniqueUserName,
} from '../../lib/account-fixtures.ts'
import {
  countDeletedRows,
  deleteRoleById,
  findRootMenuId,
  findUserIdByUserName,
  withPg,
} from '../../lib/pg.ts'
import { WalnutProtocolRequestError } from '../../lib/protocol/client.ts'
import {
  AuthRoutes,
  MenuTernal,
  MenuType,
  SystemEndpointRoutes,
  SystemPermissions,
  SystemRoutes,
  WalnutAdminConstAppResponseCode,
} from '../../lib/protocol/contract.ts'
import { rootClient } from '../../lib/protocol/root-client.ts'
import {
  readLatestUserAuthzSnapshot,
  readRealmPermissionsCache,
  readRolePermissionsCache,
  readUserAuthzGeneration,
  readUserAuthzSnapshots,
  realmPermissionsKey,
  withRedis,
} from '../../lib/redis.ts'
import { readCredentials } from '../../scripts/env.ts'
import { expect, test } from '../fixtures.ts'

/** 种子里一个稳定 element 菜单的权限串（只读断言用；值来自 contract） */
const SEED_MENU_PERMISSION = SystemPermissions.MENU.CREATE

function flattenTree(nodes: SystemMenuTree[]): SystemMenuTree[] {
  const out: SystemMenuTree[] = []
  for (const node of nodes) {
    out.push(node)
    if (node.children !== undefined) {
      out.push(...flattenTree(node.children))
    }
  }
  return out
}

function findNode(nodes: SystemMenuTree[], id: string): SystemMenuTree | null {
  for (const node of nodes) {
    if (node.id === id) {
      return node
    }
    const child = node.children === undefined ? null : findNode(node.children, id)
    if (child !== null) {
      return child
    }
  }
  return null
}

/**
 * treeWithoutTypeElement 的 wire 语义（F1 起）：**递归**过滤 `type === element` ——
 * 命中的 catalog/menu 不豁免其后代，element 在任何层级都不出现。服务端实现是
 * `@walnut-server/utils` 的递归 `filterTree`（未命中但有命中后代的节点保留为祖先路径）。
 */
function expectNoElementDeep(nodes: SystemMenuTree[]): void {
  for (const node of flattenTree(nodes)) {
    expect(node.type, `treeWithoutTypeElement 出现了 element 行（${node.id}）`).not.toBe(
      MenuType.ELEMENT,
    )
  }
}

async function permissionStrings(
  client: Awaited<ReturnType<typeof rootClient>>,
): Promise<string[]> {
  const permissions = await client.root<{ permissionStrings: string[] }>(
    'GET',
    AuthRoutes.PERMISSIONS,
  )
  return permissions.permissionStrings
}

/** 带 @HasPermission 的业务端点清单请求载荷（过滤条件无意义，只用于触发权限守卫） */
function guardProbePayload(): Record<string, unknown> {
  return {
    filters: [{ field: 'userName', op: 'like', value: 'e2e-menu-permission-probe' }],
    page: { page: 1, pageSize: 1 },
  }
}

/** 断言请求在权限守卫处被拒（40105）；守卫会先派生并写权限缓存，拒绝对缓存写入无影响 */
async function expectPermissionDenied(
  client: Awaited<ReturnType<typeof rootClient>>,
  path: string,
  body: Record<string, unknown>,
): Promise<void> {
  let caught: unknown
  try {
    await client.root('POST', path, body)
  } catch (error) {
    caught = error
  }
  expect(caught, `${path} 应在权限守卫被拒（40105）`).toBeInstanceOf(WalnutProtocolRequestError)
  expect((caught as WalnutProtocolRequestError).code).toBe(
    WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
  )
}

const REALM_SENTINEL = ['sentinel:realm-permissions']

/** 塞一个 realm 维度权限缓存哨兵，验证 full-clear 覆盖第三层（AUTH:REALM:PERMISSIONS） */
async function seedRealmSentinel(): Promise<void> {
  await withRedis(async (redis) => {
    await redis.set(
      realmPermissionsKey('admin'),
      JSON.stringify({ v: REALM_SENTINEL, ttl: 600, start: Date.now(), t: 'AUTH' }),
    )
  })
}

/**
 * update 载荷（admin 表单口径：读回整行后整行回传）。
 *
 * 服务端 update 自 F1 起是真 PATCH：未提供的顶层列不写 NULL；显式 null 才是清空。
 * 这里的整行载荷仍代表真实客户端（admin 的编辑表单总是回传整行），
 */
function menuUpdatePayload(
  menu: SystemMenu,
  patch: { title?: string; meta?: SystemMenuMeta },
): Record<string, unknown> {
  return {
    type: menu.type,
    pid: menu.pid,
    path: menu.path,
    name: menu.name,
    component: menu.component,
    title: patch.title ?? menu.title,
    icon: menu.icon,
    meta: patch.meta ?? menu.meta,
  }
}

test(
  '菜单：树形 + seed 权限串只读断言 → 新建 / 改权限生效 → 权限变更清缓存 → 软删审计',
  { tag: '@smoke' },
  async () => {
    const root = await rootClient()
    const credentials = readCredentials()
    const adminUserId = await withPg((pg) => findUserIdByUserName(pg, credentials.userName))
    const prefix = `e2e-menu-${Date.now()}-${randomBytes(2).toString('hex')}`
    let catalogId = ''
    let elementId = ''
    let probeRoleId = ''
    let probeUser: LoginableUser | null = null

    try {
      // 1. 只读：seed 的树形与权限串（不写库）
      const tree = await root.root<SystemMenuTreeResponse>('GET', SystemEndpointRoutes.MENU_TREE)
      expect(Array.isArray(tree.fullTree), 'menu/tree 缺 fullTree 数组').toBe(true)
      expect(tree.fullTree.length, 'fullTree 为空（seed 应有 172 行菜单）').toBeGreaterThan(0)
      expect(
        Array.isArray(tree.treeWithoutTypeElement),
        'menu/tree 缺 treeWithoutTypeElement 数组',
      ).toBe(true)
      expect(
        Array.isArray(tree.menuActiveNamesOptions),
        'menu/tree 缺 menuActiveNamesOptions 数组',
      ).toBe(true)

      // 树形结构硬证据：至少一个节点有子节点；treeWithoutTypeElement 任何层级都没有 element
      const seedNodes = flattenTree(tree.fullTree)
      expect(
        seedNodes.some((node) => node.children !== undefined && node.children.length > 0),
        'fullTree 没有任何父子关系',
      ).toBe(true)
      expectNoElementDeep(tree.treeWithoutTypeElement)

      const seedElement = seedNodes.find(
        (node) => node.type === MenuType.ELEMENT && node.meta.permission === SEED_MENU_PERMISSION,
      )
      expect(
        seedElement,
        `fullTree 里找不到 seed 权限串 ${SEED_MENU_PERMISSION}`,
      ).not.toBeUndefined()
      expect(typeof seedElement!.meta.permission).toBe('string')
      await expect(permissionStrings(root)).resolves.toContain(SEED_MENU_PERMISSION)

      // 2. 新建 catalog（挂在 seed 根下 —— 菜单树端点按「单一合成根」返回 fullTree，
      //    新造 pid=NULL 的根节点自身不会出现在 fullTree 里，见 lib/pg.ts findRootMenuId）
      const seedRootId = await withPg((pg) => findRootMenuId(pg))
      const catalog = await root.root<SystemMenu>('POST', SystemRoutes.MENU, {
        type: MenuType.CATALOG,
        pid: seedRootId,
        name: `${prefix}-cat`,
        title: `${prefix}-cat-title`,
        meta: { order: 5, status: true, show: true },
      })
      catalogId = catalog.id
      expect(catalog.id).toMatch(/^[0-9a-f-]{36}$/)
      expect(catalog.pid).toBe(seedRootId)
      expect(catalog.type).toBe(MenuType.CATALOG)
      expect(catalog.meta.permission).toBeNull()
      expect(catalog.meta.order).toBe(5)
      expect(catalog.meta.status).toBe(true)
      // 未给的 meta 键按实体 @Column 默认值回填（transition='fade' / ternal='none' 是 entity DDL 默认）
      expect(catalog.meta.transition).toBe('fade')
      expect(catalog.meta.ternal).toBe(MenuTernal.NONE)

      // 3. 新建 element（挂在 catalog 下；权限串是 write 路径的唯一前缀）
      const elementPermission = `${prefix}:read`
      const element = await root.root<SystemMenu>('POST', SystemRoutes.MENU, {
        type: MenuType.ELEMENT,
        pid: catalogId,
        name: `${prefix}-el`,
        meta: { permission: elementPermission, order: 6, status: true },
      })
      elementId = element.id
      expect(element.pid).toBe(catalogId)
      expect(element.meta.permission).toBe(elementPermission)

      // 4. 权限串生效：root 的 permissionStrings 来自全部菜单的 permission 列
      await expect(permissionStrings(root)).resolves.toContain(elementPermission)

      // 4b. 新分层缓存写路径：`/auth/permissions` 只读 DB 不写缓存；带 @HasPermission 的业务端点
      //     触发 RbacAuthorizationProvider.getPermissions → 写 AUTH:ROLE:PERMISSIONS:<roleId> +
      //     回写 AUTH:USER:AUTHZ:<userId>:<av> 的 permissions 面（登录只写角色面）。
      const probeRole = await root.root<{ id: string }>('POST', SystemRoutes.ROLE, {
        roleName: uniqueUserName('e2e-menu-probe-role'),
        description: 'menu cache probe role',
        order: 100,
        status: true,
        menus: [elementId],
      })
      probeRoleId = probeRole.id
      const createdProbe = await createLoginableUser(root, {
        userNamePrefix: 'e2e-menu-probe-user',
        roleId: probeRoleId,
      })
      probeUser = createdProbe
      const probeClient = await loginAs(createdProbe)
      await probeClient.bindTotp()

      // 登录快照只写角色面；/auth/permissions 也不写权限缓存（新语义只由 Provider 回写）
      const snapshotAfterLogin = await withRedis((redis) =>
        readLatestUserAuthzSnapshot(redis, createdProbe.userId),
      )
      expect(snapshotAfterLogin, '登录后没有写用户级授权快照 AUTH:USER:AUTHZ').not.toBeNull()
      expect(snapshotAfterLogin!.value.roleIds ?? []).toContain(probeRoleId)
      expect(
        snapshotAfterLogin!.value.permissions,
        '登录快照不应预填 permissions 面（尚未派生）',
      ).toBeUndefined()
      await expect(permissionStrings(probeClient)).resolves.toContain(elementPermission)
      const snapshotAfterPermissionPull = await withRedis((redis) =>
        readLatestUserAuthzSnapshot(redis, createdProbe.userId),
      )
      expect(
        snapshotAfterPermissionPull!.value.permissions,
        '/auth/permissions 不应再写权限缓存（只读 DB 返回菜单）',
      ).toBeUndefined()

      // 触发权限守卫：端点需要 system:user:list，probe 角色只有新 element → 40105，
      // 但守卫在拒绝前已派生并写入角色缓存 + 快照 permissions 面
      await expectPermissionDenied(probeClient, `${SystemRoutes.USER}/list`, guardProbePayload())
      expect(
        await withRedis((redis) => readRolePermissionsCache(redis, probeRoleId)),
        '带权限点的端点没有写 AUTH:ROLE:PERMISSIONS 角色缓存',
      ).toEqual([elementPermission])
      const snapshotAfterGuard = await withRedis((redis) =>
        readLatestUserAuthzSnapshot(redis, createdProbe.userId),
      )
      expect(
        snapshotAfterGuard!.value.permissions,
        '首次派生后没有回写快照 permissions 面',
      ).toEqual([elementPermission])
      expect(
        await withRedis((redis) => readUserAuthzSnapshots(redis, adminUserId)),
        'root 登录快照应已写入 AUTH:USER:AUTHZ',
      ).not.toHaveLength(0)

      // 树里能看到父子关系
      const treeAfterCreate = await root.root<SystemMenuTreeResponse>(
        'GET',
        SystemEndpointRoutes.MENU_TREE,
      )
      const catalogNode = findNode(treeAfterCreate.fullTree, catalogId)
      expect(catalogNode, '新建 catalog 没有出现在 fullTree 里').not.toBeNull()
      expect(
        catalogNode!.children?.some((child) => child.id === elementId),
        'element 没有挂到 catalog 下',
      ).toBe(true)

      // 5. 改 permission：新串出现、旧串消失，且权限缓存被全量清掉（F3：permission 变化才清）
      //    全清 = delAllPermissions：bump 全局世代 + 清角色 / realm / 用户快照三层。
      await seedRealmSentinel()
      expect(
        await withRedis((redis) => readRealmPermissionsCache(redis, 'admin')),
        'realm 哨兵未写入（断言前置失败）',
      ).toEqual(REALM_SENTINEL)
      const generationBeforeUpdate = await withRedis((redis) => readUserAuthzGeneration(redis))

      const updatedPermission = `${prefix}:update`
      const currentElement = await root.root<SystemMenu>('GET', `${SystemRoutes.MENU}/${elementId}`)
      const updated = await root.root<SystemMenu>(
        'PUT',
        `${SystemRoutes.MENU}/${elementId}`,
        menuUpdatePayload(currentElement, {
          meta: { ...currentElement.meta, permission: updatedPermission },
        }),
      )
      expect(updated.meta.permission).toBe(updatedPermission)

      // 先看缓存（update 后服务端 after-commit 清全量），再重拉 /auth/permissions —— 反过来会被
      // 重算写回新值，断言就变成永假 / 永真的空转（R4 实施时踩到过的顺序坑）。
      expect(
        await withRedis((redis) => readRolePermissionsCache(redis, probeRoleId)),
        'permission 变化后 AUTH:ROLE:PERMISSIONS 角色缓存没有被清掉',
      ).toBeNull()
      expect(
        await withRedis((redis) => readRealmPermissionsCache(redis, 'admin')),
        'permission 变化后 AUTH:REALM:PERMISSIONS realm 缓存没有被清掉',
      ).toBeNull()
      expect(
        await withRedis((redis) => readUserAuthzSnapshots(redis, createdProbe.userId)),
        'permission 变化后 probe 用户的 AUTH:USER:AUTHZ 快照没有被清掉',
      ).toEqual([])
      expect(
        await withRedis((redis) => readUserAuthzSnapshots(redis, adminUserId)),
        'permission 变化后 admin 用户的 AUTH:USER:AUTHZ 快照没有被清掉',
      ).toEqual([])
      const generationAfterUpdate = await withRedis((redis) => readUserAuthzGeneration(redis))
      expect(generationAfterUpdate, 'permission 变化后授权世代没有 bump').toBeGreaterThan(
        generationBeforeUpdate,
      )

      const stringsAfterUpdate = await permissionStrings(root)
      expect(stringsAfterUpdate, '改 permission 后新权限串没有生效').toContain(updatedPermission)
      expect(stringsAfterUpdate, '改 permission 后旧权限串仍然存在').not.toContain(
        elementPermission,
      )

      // 重算证明：再次触发守卫，Provider 按新菜单权限重建角色缓存与快照 permissions 面
      await expectPermissionDenied(probeClient, `${SystemRoutes.USER}/list`, guardProbePayload())
      expect(
        await withRedis((redis) => readRolePermissionsCache(redis, probeRoleId)),
        'permission 变化后角色缓存没有按新菜单重算',
      ).toEqual([updatedPermission])
      const snapshotAfterRecompute = await withRedis((redis) =>
        readLatestUserAuthzSnapshot(redis, createdProbe.userId),
      )
      expect(
        snapshotAfterRecompute!.value.permissions,
        'permission 变化后快照 permissions 面没有按新菜单重算',
      ).toEqual([updatedPermission])
      expect(snapshotAfterRecompute!.value.permissions).not.toContain(elementPermission)

      // 6. 负对照：只改 title 不清权限缓存（F3 收窄的直接判据）
      await seedRealmSentinel()
      const generationBeforeTitleUpdate = await withRedis((redis) => readUserAuthzGeneration(redis))
      const roleCacheBeforeTitleUpdate = await withRedis((redis) =>
        readRolePermissionsCache(redis, probeRoleId),
      )
      const snapshotBeforeTitleUpdate = await withRedis((redis) =>
        readLatestUserAuthzSnapshot(redis, createdProbe.userId),
      )
      expect(roleCacheBeforeTitleUpdate).toEqual([updatedPermission])
      expect(snapshotBeforeTitleUpdate).not.toBeNull()

      const currentCatalog = await root.root<SystemMenu>('GET', `${SystemRoutes.MENU}/${catalogId}`)
      const renamed = await root.root<SystemMenu>(
        'PUT',
        `${SystemRoutes.MENU}/${catalogId}`,
        menuUpdatePayload(currentCatalog, {
          title: `${prefix}-cat-title-renamed`,
        }),
      )
      expect(renamed.title).toBe(`${prefix}-cat-title-renamed`)
      expect(renamed.meta.permission, 'title-only update 不应改动 meta.permission').toBeNull()
      expect(
        await withRedis((redis) => readRolePermissionsCache(redis, probeRoleId)),
        '只改 title 却清了角色权限缓存（F3 收窄失效）',
      ).toEqual(roleCacheBeforeTitleUpdate)
      expect(
        await withRedis((redis) => readRealmPermissionsCache(redis, 'admin')),
        '只改 title 却清了 realm 权限缓存（F3 收窄失效）',
      ).toEqual(REALM_SENTINEL)
      expect(
        await withRedis((redis) => readUserAuthzSnapshots(redis, createdProbe.userId)),
        '只改 title 却清了用户授权快照（F3 收窄失效）',
      ).toEqual([snapshotBeforeTitleUpdate])
      expect(
        await withRedis((redis) => readUserAuthzGeneration(redis)),
        '只改 title 却 bump 了授权世代（F3 收窄失效）',
      ).toBe(generationBeforeTitleUpdate)

      // 7. 列表：唯一前缀 like 只命中这两行；行里带 meta 对象
      const list = await root.root<SystemMenuListPage>('POST', `${SystemRoutes.MENU}/list`, {
        filters: [{ field: 'name', op: 'like', value: prefix }],
        page: { page: 1, pageSize: 20 },
      })
      expect(list.total).toBe(2)
      expect(Array.isArray(list.data), 'menu/list 缺 data 数组').toBe(true)
      expect(list.data).toHaveLength(2)
      const listedElement = list.data.find((row) => row.id === elementId)
      expect(listedElement, 'menu/list 没有新建 element').not.toBeUndefined()
      expect(listedElement!.meta?.permission).toBe(updatedPermission)
      expect(listedElement!.pid).toBe(catalogId)

      // 8. 删除（软删 = 主行移除 + sys_deleted 快照）：列表 / 树 / 权限串三处都要消失
      const generationBeforeDelete = await withRedis((redis) => readUserAuthzGeneration(redis))
      const deletedElement = await root.root<SystemMenu>(
        'DELETE',
        `${SystemRoutes.MENU}/${elementId}`,
      )
      expect(deletedElement.id).toBe(elementId)
      elementId = ''

      const deletedCatalog = await root.root<SystemMenu>(
        'DELETE',
        `${SystemRoutes.MENU}/${catalogId}`,
      )
      expect(deletedCatalog.id).toBe(catalogId)
      catalogId = ''

      // 删除同样走全量失效：世代 bump + 角色缓存 / 用户快照被清
      const generationAfterDelete = await withRedis((redis) => readUserAuthzGeneration(redis))
      expect(generationAfterDelete, '菜单删除后授权世代没有 bump').toBeGreaterThan(
        generationBeforeDelete,
      )
      expect(
        await withRedis((redis) => readRolePermissionsCache(redis, probeRoleId)),
        '菜单删除后角色权限缓存没有被清掉',
      ).toBeNull()
      expect(
        await withRedis((redis) => readUserAuthzSnapshots(redis, createdProbe.userId)),
        '菜单删除后用户授权快照没有被清掉',
      ).toEqual([])

      const afterDelete = await root.root<SystemMenuListPage>('POST', `${SystemRoutes.MENU}/list`, {
        filters: [{ field: 'name', op: 'like', value: prefix }],
        page: { page: 1, pageSize: 20 },
      })
      expect(afterDelete.total).toBe(0)
      expect(afterDelete.data).toHaveLength(0)

      const treeAfterDelete = await root.root<SystemMenuTreeResponse>(
        'GET',
        SystemEndpointRoutes.MENU_TREE,
      )
      expect(findNode(treeAfterDelete.fullTree, deletedCatalog.id)).toBeNull()
      expect(
        treeAfterDelete.fullTree
          .flatMap((node) => flattenTree([node]))
          .some((node) => node.meta.permission === updatedPermission),
      ).toBe(false)

      await withPg(async (pg) => {
        expect(
          await countDeletedRows(pg, deletedElement.id),
          'element 删除没有写 sys_deleted 快照',
        ).toBe(1)
        expect(
          await countDeletedRows(pg, deletedCatalog.id),
          'catalog 删除没有写 sys_deleted 快照',
        ).toBe(1)
      })
    } finally {
      // 失败路径也把半造的行清掉（先删用户/角色，再删菜单 —— sys_role_menu 是 FK CASCADE，
      // 但清理顺序保持与创建逆序更好读）；软删端点幂等，删不存在的 id 会 40401，吞掉即可
      if (probeUser !== null) {
        await deleteLoginableUser(probeUser).catch(() => {})
      }
      if (probeRoleId !== '') {
        await withPg((pg) => deleteRoleById(pg, probeRoleId)).catch(() => {})
      }
      for (const id of [elementId, catalogId]) {
        if (id !== '') {
          await root.root('DELETE', `${SystemRoutes.MENU}/${id}`).catch(() => {})
        }
      }
    }
  },
)

/**
 * F1 用例①：partial update 保字段（真 PATCH）。
 *
 * 只发 `meta.permission`（permission 是 meta 子键；wire 上没有顶层 permission）：
 * - 顶层未给列（name/title/path/pid/type）必须保持原值 —— **旧实现这条必红**：
 *   ValidationPipe 的 nil→null Transform 会把未给的字符串字段写成显式 null，
 *   update 整行覆盖后 name/title 变成 null；
 * - meta 给了仍按「整体替换 + 缺省键回默认值」：order 回到 NULL、show 回到 true
 *   （这是既有 Mongo 子文档语义，不是本批改动点，此处一并钉住边界）。
 */
test('菜单：partial update 只改提供的字段（name/title 不被 null 覆盖）', async () => {
  const root = await rootClient()
  const prefix = `e2e-menu-patch-${Date.now()}-${randomBytes(2).toString('hex')}`
  let catalogId = ''

  try {
    const seedRootId = await withPg((pg) => findRootMenuId(pg))
    const created = await root.root<SystemMenu>('POST', SystemRoutes.MENU, {
      type: MenuType.CATALOG,
      pid: seedRootId,
      name: `${prefix}-cat`,
      title: `${prefix}-cat-title`,
      meta: { order: 7, status: true, show: true },
    })
    catalogId = created.id

    const updated = await root.root<SystemMenu>('PUT', `${SystemRoutes.MENU}/${catalogId}`, {
      meta: { permission: `${prefix}:partial` },
    })

    // 未提供的顶层列原样保留（旧实现：name/title → null）
    expect(updated.name, 'partial update 把未提供的 name 覆盖成了 null').toBe(`${prefix}-cat`)
    expect(updated.title, 'partial update 把未提供的 title 覆盖成了 null').toBe(
      `${prefix}-cat-title`,
    )
    expect(updated.pid).toBe(seedRootId)
    expect(updated.type).toBe(MenuType.CATALOG)

    // 提供的 meta 子键生效；meta 整体替换语义不变（order 回默认 NULL、show 回默认 true）
    expect(updated.meta.permission).toBe(`${prefix}:partial`)
    expect(updated.meta.order).toBeNull()
    expect(updated.meta.show).toBe(true)
  } finally {
    if (catalogId !== '') {
      await root.root('DELETE', `${SystemRoutes.MENU}/${catalogId}`).catch(() => {})
    }
  }
})

/**
 * F1 用例②：递归树过滤。
 *
 * 构造 catalog → menu → element 三级：`treeWithoutTypeElement` 必须**递归**剪掉 element，
 * 同时保留有命中后代的祖先路径；`fullTree` 里 element 仍在（证明过滤真的做了事）。
 * **旧实现这条必红**：easy-fns filterTree 命中父节点即整棵返回，element 作为后代幸存。
 */
test('菜单：treeWithoutTypeElement 递归剪掉 element（父命中不豁免子孙）', async () => {
  const root = await rootClient()
  const prefix = `e2e-menu-tree-${Date.now()}-${randomBytes(2).toString('hex')}`
  let catalogId = ''
  let menuId = ''
  let elementId = ''

  try {
    const seedRootId = await withPg((pg) => findRootMenuId(pg))
    const catalog = await root.root<SystemMenu>('POST', SystemRoutes.MENU, {
      type: MenuType.CATALOG,
      pid: seedRootId,
      name: `${prefix}-cat`,
      title: `${prefix}-cat-title`,
      meta: { order: 5 },
    })
    catalogId = catalog.id

    const menu = await root.root<SystemMenu>('POST', SystemRoutes.MENU, {
      type: MenuType.MENU,
      pid: catalogId,
      name: `${prefix}-menu`,
      title: `${prefix}-menu-title`,
      path: `/${prefix}-menu`,
      meta: { order: 6 },
    })
    menuId = menu.id

    const element = await root.root<SystemMenu>('POST', SystemRoutes.MENU, {
      type: MenuType.ELEMENT,
      pid: menuId,
      name: `${prefix}-el`,
      meta: { permission: `${prefix}:recursive`, order: 1 },
    })
    elementId = element.id

    const tree = await root.root<SystemMenuTreeResponse>('GET', SystemEndpointRoutes.MENU_TREE)

    // 对照：fullTree 里 element 确实存在（挂在 menu 下）
    expect(
      flattenTree(tree.fullTree).some((node) => node.id === elementId),
      'fullTree 里找不到刚建的 element',
    ).toBe(true)

    const filtered = flattenTree(tree.treeWithoutTypeElement)
    // 命中的祖先路径保留：catalog 与 menu 都在
    expect(
      filtered.some((node) => node.id === catalogId),
      'treeWithoutTypeElement 丢了 catalog 祖先',
    ).toBe(true)
    expect(
      filtered.some((node) => node.id === menuId),
      'treeWithoutTypeElement 丢了 menu 节点',
    ).toBe(true)
    // element 在任何层级都不出现（旧实现：作为 menu 的后代幸存）
    expect(
      filtered.some((node) => node.id === elementId),
      'treeWithoutTypeElement 里仍残留 element 后代',
    ).toBe(false)
    expectNoElementDeep(tree.treeWithoutTypeElement)
  } finally {
    // 子行先删（pid FK RESTRICT）
    for (const id of [elementId, menuId, catalogId]) {
      if (id !== '') {
        await root.root('DELETE', `${SystemRoutes.MENU}/${id}`).catch(() => {})
      }
    }
  }
})
