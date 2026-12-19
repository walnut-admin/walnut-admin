import { getPermissionsAPI } from '@/api/auth'
import { appDynamicRoutes, AppRouter } from '@/router/index'
import { layoutConst } from '@/router/routes/builtin'
import { buildRoutes } from '@/router/utils/route'
import { useAppStoreCachedViews } from '@/store/modules/app/app-cached-views'
import { useAppStoreMenu } from '@/store/modules/app/app-menu'
import { useAppStoreTab } from '@/store/modules/app/app-tab'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'

/**
 * @description App Core Function 1 - Routes & Menus & KeepAliveRouteNameList. Will add permissions handle logic here later.
 * Used in two places
 * 1. sign in operation
 * 2. route guard protection
 */
export async function AppCoreFn1() {
  const appStoreMenu = useAppStoreMenu()
  const appStoreTab = useAppStoreTab()
  const appStoreCachedViews = useAppStoreCachedViews()
  const userStorePermission = useAppStoreUserPermission()

  // Here is where we request from back end to get login user permissions.
  const {
    permissionMenuTree,
    permissionStrings,
    permissionRouteTree,
    keepAliveNames,
    indexMenuName,
    affixedTabs,
    internalIframeList,
  } = await getPermissionsAPI()

  // 每次权限刷新都先拆旧动态路由树（登录 / 40120 远程权限变更 / 角色切换 / 守卫首次构建）。
  // 旧实现只 `if (!hasRoute) addRoute`，被撤销的路由会一直留在 router 里。
  appDynamicRoutes.teardown()

  if (permissionRouteTree.length === 0) {
    // 受控空态：没有权限时不能把旧账号/旧角色的菜单、权限串、标签页留在界面上。
    appStoreMenu.$reset()
    appStoreTab.$reset()
    appStoreCachedViews.$reset()
    userStorePermission.$reset()
    return false
  }

  // build routes and add into root route
  const routes = buildRoutes(permissionRouteTree)

  // 旧路由已在上方 teardown 移除，这里挂载新树并记录路由名供下一次清理。
  appDynamicRoutes.addLayoutRoutes(routes)

  // 清掉新路由集合里已不存在的标签页 / keep-alive 缓存（角色/权限变更后不留旧页）
  const staleTabNames = appStoreTab.tabs
    .filter((tab) => tab.name != null && !AppRouter.hasRoute(tab.name))
    .map((tab) => String(tab.name))
  if (staleTabNames.length > 0) {
    appStoreTab.deleteTabsByNameList(staleTabNames)
    appStoreTab.setVisitedTabs()
  }
  for (const cachedName of [...appStoreCachedViews.cachedViewNameList]) {
    if (cachedName != null && !AppRouter.hasRoute(cachedName))
      appStoreCachedViews.removeFromCached(cachedName)
  }

  // set menu tree
  appStoreMenu.setMenus(permissionMenuTree)

  // set keep alive route name
  appStoreMenu.setKeepAliveRouteNames(appStoreMenu.createKeepAliveRouteNames(keepAliveNames))

  // set index menu name, use for home page
  appStoreMenu.setIndexMenuName(indexMenuName)

  // set affixed tabs
  appStoreTab.setAffixedTabs(affixedTabs)

  // set iframe list
  appStoreTab.setIframeList(internalIframeList)

  // set permission string array
  userStorePermission.setPermissions(permissionStrings)

  // set root redirect since we do not prepare root page
  const rootRoute = AppRouter.getRoutes().find((route) => route.name === layoutConst.root.name)
  if (rootRoute) {
    rootRoute.redirect = {
      name: appStoreMenu.getIndexMenuName,
    }
  }

  return true
}
