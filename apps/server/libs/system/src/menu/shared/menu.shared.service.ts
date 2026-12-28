import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { AppTechCachePermissionsService } from '@walnut-server/cache'
import {
  isWalnutAdminVisitorReadOnlyPermission,
  IWalnutAdminConstAppPermissionType,
  WalnutAdminConstAppPermissionType,
} from '@walnut-server/const/app/permission'
import { filterTree } from '@walnut-server/utils'
import { MenuTernal, MenuType } from '@walnut/contract/menu'
import { arrToTree, formatTree, orderTree, TreeNodeItem } from 'easy-fns-ts'
import isNil from 'lodash/isNil.js'
import omit from 'lodash/omit.js'
import pick from 'lodash/pick.js'
import { SysRoleSharedService } from '../../role/shared/role.shared.service'
import { assembleSysMenu, ISysMenuAssembled } from '../dto/menu.dto'
import { SysMenuEntity } from '../entity/menu.entity'
import { SysMenuRepositoryService } from '../repo/menu.repo.service'
// Note: Menu types (IMenuTreeItem, IVueRouteItem, ILayoutTabsItem, IIframeListItem) are now global

@Injectable()
export class SysMenuSharedService {
  constructor(
    private readonly sysMenuRepoService: SysMenuRepositoryService,
    private readonly roleSharedService: SysRoleSharedService,
    private readonly cachePermissionsService: AppTechCachePermissionsService,
  ) {}

  /**
   * @description get current user authorized permissions (for AuthController)
   *
   * 收口：**不再写设备维度权限缓存**。Guard 已改读 `AuthorizationProvider`
   * （用户级快照 `AUTH:USER:AUTHZ:<userId>:<av>`），本端点只负责计算并返回菜单树。
   */
  async getPermissions(user: IWalnutAdminAccessTokenPayload, _deviceId: string) {
    return this.getCorePermissions(user, WalnutAdminConstAppPermissionType.ALL)
  }

  /**
   * @description 失效某用户的用户级授权快照（改密/全端下线等安全策略路径）。
   * 版本 bump 已让旧 `av` 键不可达，这里只做 pattern 卫生清理。
   */
  async clearUserPermissionsCache(userId: string) {
    await this.cachePermissionsService.delPermissionsForUser(userId)
  }

  /**
   * @description 全量失效权限缓存（菜单写路径 —— 菜单行的 permission/status/
   * 删除会影响「角色 → 菜单 → 权限串」的所有用户。按 menu 维度反查不可行，权限缓存
   * 又能由客户端重拉 `/auth/permissions` 重建，所以这里明确取舍为全清前缀）。
   */
  async clearAllPermissionsCache() {
    await this.cachePermissionsService.delAllPermissions()
  }

  /**
   * @description get current user authorized permission strings
   */
  async getCorePermissionStrings(user: IWalnutAdminAccessTokenPayload) {
    const { permissionStrings } = await this.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )
    return permissionStrings
  }

  /**
   * @overload
   */
  async getCorePermissions(
    user: IWalnutAdminAccessTokenPayload,
    permissionType: typeof WalnutAdminConstAppPermissionType.STRINGS,
  ): Promise<{
    permissionStrings: string[]
  }>

  /**
   * @overload
   */
  async getCorePermissions(
    user: IWalnutAdminAccessTokenPayload,
    permissionType: typeof WalnutAdminConstAppPermissionType.MENUS,
  ): Promise<{
    permissionMenuTree: TreeNodeItem<IMenuTreeItem>[]
  }>

  /**
   * @overload
   */
  async getCorePermissions(
    user: IWalnutAdminAccessTokenPayload,
    permissionType: typeof WalnutAdminConstAppPermissionType.ROUTES,
  ): Promise<{
    permissionRoutes: TreeNodeItem<IVueRouteItem>[]
  }>

  /**
   * @overload
   */
  async getCorePermissions(
    user: IWalnutAdminAccessTokenPayload,
    permissionType: typeof WalnutAdminConstAppPermissionType.ALL,
  ): Promise<{
    permissionStrings: string[]
    permissionMenuTree: TreeNodeItem<IMenuTreeItem>[]
    permissionRouteTree: TreeNodeItem<IVueRouteItem>[]
    keepAliveNames: string[]
    affixedTabs: ILayoutTabsItem[]
    indexMenuName: string
    internalIframeList: IIframeListItem[]
  }>

  /**
   * @description 根修：roleIds 虽写在 AT payload（登录快照），
   * `getCoreMenus` 会先按 `sys_user_role` 实时 membership 过滤 —— 管理端改了角色后，
   * 重新拉 `/auth/permissions` 即按新绑定计算，无需重新登录；恢复用户（junction 未恢复）
   * 的权限为空。
   */
  async getCorePermissions(
    user: IWalnutAdminAccessTokenPayload,
    permissionType: IWalnutAdminConstAppPermissionType = WalnutAdminConstAppPermissionType.ALL,
  ) {
    const { roles } = await this.roleSharedService.getCoreMenus(user)

    // 授权语义只看显式角色属性（全局模型，不按角色名 / 账号维度短路）：super 全量全局菜单
    // 与全量权限串；只读角色页面可见性按全局可见菜单（status=true && show=true），权限串只取
    // 只读后缀（由可见菜单/显式授权决定，不按账号维度自动补）；普通角色只取自身菜单。
    const hasSuper = roles.some((role) => role.isSuper)
    const hasReadOnly = roles.some((role) => role.isReadOnly)
    const readOnlyOnly = roles.length > 0 && roles.every((role) => role.isReadOnly)
    const writableRoleMenus: ISysMenuAssembled[] = roles
      .filter((role) => !role.isReadOnly)
      .flatMap((role) => role.menus)

    // 非 super 路径也取**全部根**（多根部署下其他根下的授权菜单不能成为孤儿子树）；
    // 纯只读集合只需全局可见菜单（隐藏根不应额外露出）。
    const allRoots =
      hasSuper || readOnlyOnly ? [] : await this.sysMenuRepoService.findAllRootMenus()
    const visibleMenus = hasReadOnly ? await this.sysMenuRepoService.findVisibleMenus() : []
    const fullMenus = hasSuper ? await this.sysMenuRepoService.findAllMenus() : []

    // B5：实体（拍平列）→ meta 组装回对象的 POJO（assembleSysMenu 幂等，role populate
    // 侧已组装的行重复调用结果不变）；PG 实体即 POJO，无需 toObject。
    const assemble = (rows: (SysMenuEntity | null | ISysMenuAssembled)[]) =>
      rows
        .filter((i): i is SysMenuEntity | ISysMenuAssembled => i !== null)
        .map((i) => assembleSysMenu(i))
    const dedupeById = (rows: ISysMenuAssembled[]) => [
      ...new Map(rows.map((row) => [row.id, row])).values(),
    ]

    const assembledVisible = assemble(visibleMenus)
    const writeAndRootMenus = assemble([...allRoots, ...writableRoleMenus])
    const processedMenuArr: ISysMenuAssembled[] = hasSuper
      ? dedupeById(assemble(fullMenus))
      : dedupeById([...writeAndRootMenus, ...(hasReadOnly ? assembledVisible : [])])

    // 权限串出口与菜单树出口分开：只读角色的权限串只取只读后缀。
    const permissionStrings = hasSuper
      ? this.getStrings(processedMenuArr)
      : [
          ...new Set([
            // 可写角色权限（COMBINE 下保留写权限）；纯只读集合不并入自身授权表写权限
            ...(readOnlyOnly ? [] : this.getStrings(writeAndRootMenus)),
            // 只读角色：从**全局可见菜单**的权限串里按后缀过滤
            ...(hasReadOnly
              ? this.getStrings(assembledVisible).filter((permission) =>
                  isWalnutAdminVisitorReadOnlyPermission(permission),
                )
              : []),
          ]),
        ]

    const processors = {
      [WalnutAdminConstAppPermissionType.STRINGS]: () => ({
        permissionStrings,
      }),
      [WalnutAdminConstAppPermissionType.MENUS]: () => ({
        permissionMenuTree: this.getMenuTree(processedMenuArr),
      }),
      [WalnutAdminConstAppPermissionType.ROUTES]: () => ({
        permissionRoutes: this.getRouteTree(processedMenuArr),
      }),
      [WalnutAdminConstAppPermissionType.ALL]: () => {
        const keepAliveNames = processedMenuArr
          .filter(
            (i) =>
              i.type === MenuType.MENU && i.meta?.ternal !== MenuTernal.EXTERNAL && i.meta?.cache,
          )
          .map((i) => i.name)
          .filter(Boolean)
        const affixedTabs = this.getLayoutTabs(processedMenuArr)
        const permissionMenuTree = this.getMenuTree(processedMenuArr)
        const permissionRoutes = this.getRouteTree(processedMenuArr)
        // 多根部署下顶层 = 全部根的 children 拼接（单根形态与旧 wire 完全一致，
        // 根节点本身仍不进菜单树/路由树 —— 与 admin 菜单渲染的「根 → children」契约对齐）。
        const permissionMenuTopLevel = permissionMenuTree.flatMap((root) => root.children ?? [])
        const permissionRouteTopLevel = permissionRoutes.flatMap((root) => root.children ?? [])
        // 修复：sys_menu 空表时 permissionMenuTree 为空数组 ——
        // 旧写法 `[0].children![0]` 在 undefined 上解引用 → TypeError → 50000。
        // 空树回空 indexMenuName（受控空形态）。
        const indexMenuName = this.getIndexMenuName(permissionMenuTopLevel[0])
        const internalIframeList = this.getIframeList(processedMenuArr)

        return {
          permissionStrings,
          permissionMenuTree: permissionMenuTopLevel,
          permissionRouteTree: permissionRouteTopLevel,
          keepAliveNames,
          affixedTabs,
          indexMenuName,
          internalIframeList,
        }
      },
    }

    const processor = Reflect.has(processors, permissionType)
      ? processors[permissionType]
      : processors[WalnutAdminConstAppPermissionType.ALL]
    return processor()
  }

  // get current user permission strings
  private getStrings(data: ISysMenuAssembled[]) {
    return data.filter((i) => Boolean(i.meta?.permission)).map((i) => i.meta?.permission)
  }

  // get current user menu tree
  private getMenuTree(data: ISysMenuAssembled[]): TreeNodeItem<IMenuTreeItem>[] {
    // item that is not type ELEMENT
    const inputPayload = data.filter((i) => i.type !== MenuType.ELEMENT)

    // build tree（B5：Mongo 版以 _id 建树，PG 版主键是 id）
    const treeMenu = arrToTree(inputPayload, { id: 'id', pid: 'pid' })

    // order tree
    const treeOrdered = orderTree(treeMenu, (a, b) => a.meta.order - b.meta.order)

    // empty children for type not CATALOG
    const formattedTree = formatTree(treeOrdered, (node) =>
      node.type !== MenuType.CATALOG ? Object.assign(node, { children: [] }) : node,
    )

    return formattedTree
  }

  // get index menu name（空树/空节点回 ''，调用方不再依赖非空断言）
  private getIndexMenuName(node?: IMenuTreeItem): string {
    if (isNil(node)) {
      return ''
    }

    // menu root
    if (node.type === MenuType.MENU) {
      return node.name ?? ''
    }

    // catelog root
    if (node.type === MenuType.CATALOG && node.children && node.children.length) {
      for (const child of node.children) {
        const menuName = this.getIndexMenuName(child)
        if (menuName) {
          return menuName
        }
      }
    }

    return ''
  }

  // get current user route tree
  private getRouteTree(data: ISysMenuAssembled[]) {
    // item that is not type ELEMENT
    const inputPayload = data.filter((i) => i.type !== MenuType.ELEMENT)

    // build tree（B5：_id → id）
    const treeMenu = arrToTree(inputPayload, { id: 'id', pid: 'pid' })

    // order tree
    const treeOrdered = orderTree(treeMenu, (a, b) => a.meta.order - b.meta.order, { id: 'id' })

    // format tree to vue route structure
    const formattedTree = formatTree<ISysMenuAssembled, IVueRouteItem>(
      treeOrdered,
      (node) => {
        const n = node.children?.length === 0 ? omit(node, 'children') : node

        return {
          ...n,
          // meta 是 DTO 类实例：合并到新的纯对象目标上（展开类实例会丢原型）
          meta: Object.assign({}, n.meta, pick(n, ['title', 'type', 'icon'])),
        }
      },
      { id: 'id' },
    )

    return formattedTree
  }

  // get tabs data
  private getLayoutTabs(data: ISysMenuAssembled[]) {
    return data
      .filter((i) => i.type === MenuType.MENU && i.meta?.affix)
      .sort((a, b) => b.meta?.order - a.meta?.order)
      .map((i) =>
        Object.assign({}, i, {
          // meta 是 DTO 类实例：合并到新的纯对象目标上（展开类实例会丢原型）
          meta: Object.assign({}, i.meta, pick(i, ['title', 'type', 'icon'])),
        }),
      )
  }

  // get iframe list
  private getIframeList(data: ISysMenuAssembled[]) {
    return data
      .filter((i) => i.meta?.ternal === MenuTernal.INTERNAL && !!i.meta?.url)
      .map((i) => ({
        name: i.name,
        url: i.meta?.url,
        cache: i.meta?.cache,
      }))
  }

  /**
   * @description get full menu tree (for controller)
   * 菜单树形态对照 Mongo 版：单次全量查询 + 内存建树（克制实现，不逐层懒加载）；
   * 修复：查无菜单时 fullTree 为空 —— 旧实现直接解引用 `fullTree[0].children` → TypeError → 50000；改为受控空树。
   * 多根部署下 fullTree = 全部根的 children 拼接（单根形态与旧 wire 一致；根节点本身仍不进 fullTree —— 台账树/角色授权的数据结构以「根下第一层」为顶层）。
   */
  async getMenuTreeAndTreeWithoutTypeElement(em?: EntityManager) {
    const allMenus = await this.sysMenuRepoService.findAllMenus(em)

    const rawMenus: ISysMenuAssembled[] = allMenus.map((i) => assembleSysMenu(i))

    // also remove empty children（R 与 T 同型显式标注：omit 掉 children 的行仍是同型节点）
    const fullTree = formatTree<TreeNodeItem<ISysMenuAssembled>, TreeNodeItem<ISysMenuAssembled>>(
      orderTree(
        arrToTree(rawMenus, { id: 'id', pid: 'pid' }),
        (a, b) => Number(a.meta?.order) - Number(b.meta?.order),
      ),
      (node) => {
        return node.children?.length === 0 ? omit(node, 'children') : node
      },
    )

    // used for parent node select 递归过滤（F1）：命中的 catalog/menu **不豁免**其后代 —— element 在任何层级
    // 都被剪掉。旧实现用 easy-fns-ts 的 filterTree（命中即整棵返回），element 会作为
    // catalog/menu 的后代保留下来，与端点语义（父节点选择不该出现 element）不符。
    const treeWithoutTypeElement = filterTree(fullTree, (node) => node.type !== MenuType.ELEMENT)

    // menu active name select options
    const menuActiveNamesOptions = rawMenus
      .filter((i) => i.type === MenuType.MENU)
      .map((i) => ({
        name: i.name,
        title: i.title,
      }))

    return {
      fullTree: fullTree.flatMap((root) => root.children ?? []),
      treeWithoutTypeElement,
      menuActiveNamesOptions,
    }
  }
}
