import type { NavigationPermissionPayload, ProjectionResult } from './menu-projection'
import {
  decodeAccessTokenPayload,
  getAccessToken,
  getAuthSession,
  isRootAccessToken,
} from '@/api/auth-token'
import { emptyNavigationPayload, permissionsApi } from '@/api/permissions'
import { subscribeAuthSessionChange } from '@/api/session-events'
import {
  APP_PAGE_REGISTRY,
  APP_TAB_PAGES,
  CUSTOM_TAB_BAR,
  normalizePageRoute,
} from '@/app-page-registry'
import { t } from '@/i18n'
import { getThemeClassName } from '@/i18n/theme'
import { enforcePageAccessOnProjectionChange } from '@/pages/login/guard'
import { configurePageTransition } from '@/transitions/page-transition'
import { projectMenu, visibleTabs } from './menu-projection'
import {
  getNavigationProjectionState,
  nextProjectionGeneration,
  notifyProjectionListeners,
  readStoredProjection,
  storeProjection,
  subscribeProjection,
} from './projection-store'

/**
 * 导航运行期（方案 C 接缝层）：加载真实 `GET /auth/permissions` → 安全转换 → 投影，
 * 注入页面过渡与 tabBar，并在登录 / 角色变化（含 `av`）/ 登出后自动重拉或重置。
 * `refresh`（AT 续期但角色签名未变）按最小间隔节流，避免每次续期都打权限接口。
 * 未登录不请求；首次加载 / 会话重置后的失败回落 registry 默认 tab + 空入口；已有
 * 投影时的刷新失败保留旧投影并暴露 `lastError`，不阻断页面、不清会话。
 * 状态挂 AppService 全局对象（`projection-store.ts`），避免 chunk 内联产生多份副本。
 */

/** `refresh` 事件触发权限重拉的最小间隔（毫秒）；角色 / av 变化走 `role-change` 立即重拉。 */
export const NAVIGATION_REFRESH_MIN_INTERVAL_MS = 60_000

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

function defaultProjection(): ProjectionResult {
  return projectMenu({
    menuTree: [],
    permissionStrings: null,
    registry: APP_PAGE_REGISTRY,
  })
}

/**
 * 会话身份（登出 / 换会话变化，同会话 AT 续期不变）：用 sid（新 AT）或
 * userId + sessionKey（旧 AT 滚动窗口）比对迟到响应，而不是比对 AT 字符串本身。
 */
function currentSessionIdentity(): string {
  const session = getAuthSession()
  if (!session) return ''

  const payload = decodeAccessTokenPayload(session.accessToken)
  if (!payload) return session.accessToken

  const userId = typeof payload.userId === 'string' ? payload.userId : ''
  const sid = typeof payload.sid === 'string' && payload.sid !== '' ? payload.sid : ''
  if (sid) return `sid:${userId}:${sid}`
  return `user:${userId}:${session.sessionKey}`
}

function applyProjection(projection: ProjectionResult): void {
  storeProjection(projection)

  for (const warning of projection.warnings) {
    // 开发期可见；生产端不阻塞渲染（调研 §4.4 的告警口径）。
    console.warn(warning.message)
  }

  configurePageTransition({ enabled: true, routeNames: collectRouteTransitions(projection) })
  notifyProjectionListeners(projection)
  // 投影变化可能改变 tab 顺序 / 文案 / 可见性：custom 模式推给当前页组件；原生降级
  // 模式用 wx.setTabBarItem 覆盖文案 / 图标（applyTabBarTexts 按 CUSTOM_TAB_BAR 分流）。
  applyTabBarTexts()
  // 当前页可能被新投影隐藏（隐藏 tab / 菜单隐藏页）：立即复核路由并回落，不等下一次 onShow。
  enforcePageAccessOnProjectionChange()
}

/**
 * 菜单数据接缝：未登录返回空载荷（registry 默认 tab）；已登录调真实
 * `GET /auth/permissions`。失败由调用方（`runRefresh`）统一回落并记日志。
 */
export function loadNavigation(): Promise<NavigationPermissionPayload> {
  if (!getAccessToken()) return Promise.resolve(emptyNavigationPayload())
  return permissionsApi.getPermissions()
}

function handleRefreshFailure(
  error: unknown,
  state: ReturnType<typeof getNavigationProjectionState>,
  generation: number,
  sessionAtStart: string,
): ProjectionResult {
  // 迟到的失败不能覆盖登出 / 新登录后的投影，也不能把旧错误挂到新会话上。
  if (state.generation !== generation || currentSessionIdentity() !== sessionAtStart) {
    return readStoredProjection() ?? defaultProjection()
  }

  state.lastError = error instanceof Error ? error.message : String(error)
  const previous = readStoredProjection()
  if (previous) {
    // 已有可用投影：刷新失败只记录错误并保留旧投影，不回退 registry 默认（避免底栏 /
    // 二级入口在网络抖动时整组闪回默认）。
    console.warn(
      '[miniapp-menu] failed to load /auth/permissions; keeping previous projection',
      error,
    )
    return previous
  }

  console.warn(
    '[miniapp-menu] failed to load /auth/permissions; falling back to registry defaults',
    error,
  )
  const fallback = defaultProjection()
  applyProjection(fallback)
  return fallback
}

function runRefresh(): Promise<ProjectionResult> {
  const state = getNavigationProjectionState()
  const tokenAtStart = getAccessToken()
  if (state.pendingRefresh && state.pendingToken === tokenAtStart) return state.pendingRefresh

  const generation = nextProjectionGeneration()
  const sessionAtStart = currentSessionIdentity()
  state.lastRefreshAt = Date.now()

  const pending = loadNavigation()
    .then(
      (payload) => {
        // 迟到的响应不能覆盖登出 / 新登录后的投影；同会话 AT 续期不应误伤在途响应。
        if (state.generation !== generation || currentSessionIdentity() !== sessionAtStart) {
          return readStoredProjection() ?? defaultProjection()
        }

        const projection = projectMenu({
          menuTree: payload.permissionMenuTree,
          permissionStrings: payload.permissionStrings,
          indexMenuName: payload.indexMenuName,
          registry: APP_PAGE_REGISTRY,
          // root 身份从服务端 AT payload 推导（与 guard 的 isCurrentSessionRoot 同口径）。
          isRoot: isRootAccessToken(getAccessToken()),
        })
        state.lastError = undefined
        applyProjection(projection)
        return projection
      },
      (error: unknown) => handleRefreshFailure(error, state, generation, sessionAtStart),
    )
    .finally(() => {
      if (state.generation === generation) {
        state.pendingRefresh = undefined
        state.pendingToken = undefined
      }
    })

  state.pendingRefresh = pending
  state.pendingToken = tokenAtStart
  return pending
}

function isRefreshDue(now: number): boolean {
  const state = getNavigationProjectionState()
  if (state.lastRefreshAt === undefined) return true
  return now - state.lastRefreshAt >= NAVIGATION_REFRESH_MIN_INTERVAL_MS
}

function registerSessionListener(): void {
  const state = getNavigationProjectionState()
  if (state.sessionListenerRegistered) return
  state.sessionListenerRegistered = true

  state.sessionListenerUnsubscribe = subscribeAuthSessionChange((reason) => {
    if (reason === 'logout') {
      resetNavigation()
      return
    }

    // 延后一个微任务：登录 / 刷新先完成凭据落盘（AT / RT / sessionKey），导航请求再发。
    // `login` / `role-change`（含 av 变化）立即重拉；`refresh`（角色签名未变）节流。
    void Promise.resolve()
      .then(() => (reason === 'refresh' ? refreshNavigationIfStale() : refreshNavigation()))
      .catch((error: unknown) => {
        console.warn('[miniapp-menu] navigation refresh failed', error)
      })
  })
}

/** 启动期初始化（幂等）：加载真实权限并投影；无 token 时落 registry 默认。 */
export function initNavigation(): Promise<ProjectionResult> {
  registerSessionListener()
  const state = getNavigationProjectionState()
  if (state.projection) return Promise.resolve(state.projection)
  return runRefresh()
}

/**
 * 登录 / 角色切换后强制重新拉取权限并投影（保持旧投影直到新结果到达，避免底栏闪烁）。
 * 并发调用单飞；旧代数的迟到响应会被丢弃。
 */
export function refreshNavigation(): Promise<ProjectionResult> {
  return runRefresh()
}

/**
 * `refresh` 事件 / 回前台时按最小间隔重拉：角色签名未变的 AT 续期不每次都打
 * `/auth/permissions`；超过 `NAVIGATION_REFRESH_MIN_INTERVAL_MS` 才刷新。
 */
export function refreshNavigationIfStale(now = Date.now()): Promise<ProjectionResult> {
  const state = getNavigationProjectionState()
  if (!getAccessToken()) return Promise.resolve(getNavigationProjection())

  if (state.pendingRefresh && state.pendingToken === getAccessToken()) {
    return state.pendingRefresh
  }
  if (!isRefreshDue(now)) return Promise.resolve(getNavigationProjection())
  return runRefresh()
}

/** 会话结束：丢弃权限投影，回到 registry 默认 tab + 空入口（不发网络请求）。 */
export function resetNavigation(): void {
  const state = getNavigationProjectionState()
  nextProjectionGeneration()
  state.pendingRefresh = undefined
  state.pendingToken = undefined
  state.lastError = undefined
  state.lastRefreshAt = undefined
  state.lastAccessRedirect = undefined
  applyProjection(defaultProjection())
}

/** 最近一次权限加载失败的错误信息（成功后清空；供诊断 / 测试读取）。 */
export function getNavigationLastError(): string | undefined {
  return getNavigationProjectionState().lastError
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
 * registry 默认投影，不依赖启动顺序。
 */
export function getNavigationProjection(): ProjectionResult {
  return readStoredProjection() ?? defaultProjection()
}

/** 订阅投影变化（首页入口 / about 摘要 / custom-tab-bar 响应式更新用）。 */
export function subscribeNavigationProjection(
  listener: (projection: ProjectionResult) => void,
): () => void {
  return subscribeProjection(listener)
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

export interface ApplyTabBarTextsOptions {
  /** 覆盖 `CUSTOM_TAB_BAR`（单测验证原生降级分支用；运行期不传）。 */
  customTabBar?: boolean
}

/**
 * 按当前语言 / 菜单投影刷新 tabBar（启动语言包到达后 / 用户切换语言后 / 投影变化后调用）。
 * custom 模式推给当前页 custom-tab-bar 组件；原生降级模式走 `wx.setTabBarItem` 覆盖
 * 文案与图标（原生接口不能重排 / 隐藏，成员仍由 registry 决定）。
 */
export function applyTabBarTexts(options: ApplyTabBarTextsOptions = {}): void {
  if (options.customTabBar ?? CUSTOM_TAB_BAR) {
    syncCustomTabBar()
    return
  }

  const nativeIndexByRoute = new Map(APP_TAB_PAGES.map((page, index) => [page.route, index]))
  for (const tab of getNavigationProjection().tabs) {
    const index = nativeIndexByRoute.get(tab.route)
    if (index === undefined) continue

    try {
      wx.setTabBarItem({
        index,
        text: t(tab.titleKey ?? '', tab.fallbackTitle),
        iconPath: tab.icon.normal,
        selectedIconPath: tab.icon.active,
      })
    } catch {
      // tabBar 尚未创建（冷启动早期 / 登录页）或基础库不支持：忽略，下一次 onShow 再刷。
    }
  }
}
