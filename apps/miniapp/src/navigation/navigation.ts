import type { NavigationPermissionPayload, ProjectionResult } from './menu-projection'
import { APP_PAGE_REGISTRY, CUSTOM_TAB_BAR, normalizePageRoute } from '@/app-page-registry'
import { t } from '@/i18n'
import { getThemeClassName } from '@/i18n/theme'
import { configurePageTransition } from '@/transitions/page-transition'
import { projectMenu, visibleTabs } from './menu-projection'
import { PERMISSIONS_DEMO_FIXTURE } from './permissions.demo'

/**
 * 导航运行期（方案 C 的接缝层）：加载菜单数据 → 投影 → 注入页面过渡配置与
 * custom-tab-bar 数据。**不直接改页面**；页面只调用 `syncCustomTabBar()`。
 *
 * 数据源现在是 fixture（`permissions.demo.ts`，来自 demo DB 导出）；M4 登录链落地后
 * 只替换 `loadNavigation()` 的实现，投影 / tabBar / 页面代码不变。
 *
 * 状态挂在 AppService 全局对象上：weapp-vite 的小模块可能被内联进不同 chunk，模块级
 * `let` 不能保证「app 启动写投影 / 页面读投影」看到同一份（与 keep-alive /
 * page-transition 的理由一致）。
 */

const PROJECTION_HOST_KEY = '__walnutMiniNavigationProjection__'

export interface TabBarItemView {
  pageKey: string
  route: string
  text: string
  iconPath: string
  selectedIconPath: string
  badge: string
}

/** custom-tab-bar 的 `setData` 载荷（也用于 runtime 测试断言）。 */
export interface TabBarViewData {
  tabs: TabBarItemView[]
  /** 当前选中项在**可见 tab** 数组里的下标；不在 tab 页时为 -1。 */
  selected: number
  themeClass: string
}

interface ProjectionHost {
  projection?: ProjectionResult
}

function getHost(): ProjectionHost {
  const host = globalThis as unknown as Record<string, unknown>
  const existing = host[PROJECTION_HOST_KEY] as ProjectionHost | undefined
  if (existing && typeof existing === 'object') return existing

  const created: ProjectionHost = {}
  host[PROJECTION_HOST_KEY] = created
  return created
}

function storeProjection(projection: ProjectionResult): void {
  getHost().projection = projection
}

function readStoredProjection(): ProjectionResult | undefined {
  return getHost().projection
}

function projectFixture(): ProjectionResult {
  return projectMenu({
    menuTree: PERMISSIONS_DEMO_FIXTURE.permissionMenuTree,
    permissionStrings: PERMISSIONS_DEMO_FIXTURE.permissionStrings,
    indexMenuName: PERMISSIONS_DEMO_FIXTURE.indexMenuName,
    registry: APP_PAGE_REGISTRY,
  })
}

/**
 * 菜单数据接缝。R1 返回 demo fixture；M4 登录 / device / sign 通道可用后换成
 * `GET /auth/permissions`（`AuthRoutes.PERMISSIONS`）的真实调用，失败时回落
 * `PERMISSIONS_DEMO_FIXTURE` / registry 默认（投影本身已做兜底）。
 */
export function loadNavigation(): Promise<NavigationPermissionPayload> {
  // TODO(M4): replace with the real /auth/permissions call once D24 is decided.
  // 现在不做任何网络请求：小程序没有 token / sign / cookie 通道（调研 §5.4）。
  return Promise.resolve(PERMISSIONS_DEMO_FIXTURE)
}

/** 启动期初始化（幂等）：投影 fixture 并注入页面过渡配置。 */
export function initNavigation(): Promise<ProjectionResult> {
  const host = getHost()
  if (host.projection) return Promise.resolve(host.projection)

  // 接口失败时按调研 §4.4 回落「registry 默认 tab + 空入口」：不用 fixture 顶替
  // （demo 行不该出现在生产），保证底栏与页面仍可用。
  return loadNavigation()
    .catch((): NavigationPermissionPayload => ({
      permissionMenuTree: [],
      permissionStrings: null,
      indexMenuName: null,
    }))
    .then((payload) => {
      const projection = projectMenu({
        menuTree: payload.permissionMenuTree,
        permissionStrings: payload.permissionStrings,
        indexMenuName: payload.indexMenuName,
        registry: APP_PAGE_REGISTRY,
      })
      storeProjection(projection)

      for (const warning of projection.warnings) {
        // 开发期可见；生产端不阻塞渲染（调研 §4.4 的告警口径）。
        console.warn(warning.message)
      }

      configurePageTransition({ enabled: true, routeNames: collectRouteTransitions(projection) })
      return projection
    })
}

/**
 * M4 登录 / 角色切换后重新拉取权限时调用：清缓存并重新投影（页面重新 onShow 会
 * 从新投影同步 tabBar；首页的入口列表在 setup 时取词，登录后建议 reLaunch 重建）。
 *
 * @public
 */
export function refreshNavigation(): Promise<ProjectionResult> {
  delete getHost().projection
  return initNavigation()
}

function collectRouteTransitions(projection: ProjectionResult): Record<string, string> {
  const routeNames: Record<string, string> = {}
  for (const tab of projection.tabs) {
    if (tab.transition) routeNames[tab.route] = tab.transition
  }
  for (const entry of projection.entries) {
    if (entry.transition) routeNames[entry.route] = entry.transition
  }
  return routeNames
}

/**
 * 当前投影（懒初始化）：页面 / custom-tab-bar 在 `initNavigation()` 完成前读取也能拿到
 * fixture 的投影结果，不依赖启动顺序。
 */
export function getNavigationProjection(): ProjectionResult {
  return readStoredProjection() ?? projectFixture()
}

/** 当前路由（与 guard.ts 同口径：去前导 / 尾随斜杠）。 */
export function readCurrentRoute(): string {
  try {
    const pages = getCurrentPages()
    const current = pages[pages.length - 1] as { route?: string } | undefined
    return current?.route ? normalizePageRoute(current.route) : ''
  } catch {
    return ''
  }
}

/**
 * 组装 custom-tab-bar 的渲染数据（纯函数，便于单测）：文案在**页面上下文**里解析，
 * 避免 custom-tab-bar 自己再引一份 i18n 模块（weapp-vite 的 chunk 内联可能产生副本）。
 */
export function buildTabBarView(
  projection: ProjectionResult,
  translate: (key: string | undefined, fallback: string) => string,
  themeClass: string,
  route: string,
): TabBarViewData {
  const tabs = visibleTabs(projection)
  const normalizedRoute = normalizePageRoute(route)
  const selected = tabs.findIndex((tab) => tab.route === normalizedRoute)

  return {
    tabs: tabs.map((tab) => ({
      pageKey: tab.pageKey,
      route: tab.route,
      text: tab.titleKey ? translate(tab.titleKey, tab.fallbackTitle) : tab.fallbackTitle,
      iconPath: tab.icon.normal,
      selectedIconPath: tab.icon.active,
      badge: tab.badge,
    })),
    selected,
    themeClass,
  }
}

interface TabBarComponentLike {
  setData?: (data: TabBarViewData) => void
}

interface PageWithTabBar {
  getTabBar?: () => TabBarComponentLike | null
}

function applyTabBarView(view: TabBarViewData): void {
  const apply = () => {
    try {
      const pages = getCurrentPages()
      const page = pages[pages.length - 1] as PageWithTabBar | undefined
      page?.getTabBar?.()?.setData?.(view)
    } catch {
      // 页面栈 / custom-tab-bar 未就绪（冷启动早期、非 tab 页）：下一次 onShow 再同步。
    }
  }

  apply()
  try {
    wx.nextTick(apply)
  } catch {
    // 低版本基础库 / headless 环境没有 nextTick：首次 apply 已足够。
  }
  try {
    // glass-easel 下 getTabBar 的回调不会触发（调研 §2.4），补一次短延迟重试。
    setTimeout(apply, 50)
  } catch {
    // 非小程序运行时不支持 setTimeout：忽略。
  }
}

/**
 * 把当前投影 / 主题 / 选中态推给**当前页**的 custom-tab-bar 实例。
 * 每个 tab 页的 `onShow` 都调用；语言切换 / 主题切换后也调用。
 */
export function syncCustomTabBar(): void {
  if (!CUSTOM_TAB_BAR) return

  const view = buildTabBarView(
    getNavigationProjection(),
    (key, fallback) => (key ? t(key, fallback) : fallback),
    getThemeClassName(),
    readCurrentRoute(),
  )
  applyTabBarView(view)
}
