import { computed, onShow, watch } from 'wevu'
import { APP_TAB_PAGES, CUSTOM_TAB_BAR } from '@/app-page-registry'
import { getNavigationProjection, syncCustomTabBar } from '@/navigation/navigation'
import { t } from './index'

/**
 * 小程序 **chrome**（tabBar 文案 / 导航栏标题）的运行时本地化。
 *
 * app.json 里的 `text` / `navigationBarTitleText` 是**编译期静态值**，只能作为冷启动
 * 占位：本端语言包来自后端（运行期异步到达），用户也能在「我的」页切换语言。因此：
 *   · tabBar 文案由 `applyTabBarTexts()` 覆盖；
 *   · 页面标题由各页 `usePageTitle()` 在 `onShow` / 语言变化时 `wx.setNavigationBarTitle`。
 *
 * tabBar 有两条渲染路径（方案 C）：
 *   · `CUSTOM_TAB_BAR = true`（当前）：`tabBar.custom` 渲染 src/custom-tab-bar，
 *     `wx.setTabBarItem` 按官方语义失效 —— 这里改为把最新投影 / 语言 / 主题推给
 *     当前页的 custom-tab-bar 实例；
 *   · `CUSTOM_TAB_BAR = false`（降级）：原生 tabBar 用 `wx.setTabBarItem` 覆盖文案与
 *     图标。原生接口**不能改顺序 / 隐藏**，这两项与投影的差距保留（成员集合仍由
 *     registry 的 tabBar.list 决定）。
 *
 * 只用同步的 `wx.*` 调用，不引入第三方路由 / 状态框架；失败静默（tabBar 尚未创建、
 * 页面栈未就绪、低版本基础库），页面内容本身不受影响。
 *
 * tabBar 的 key 目前不在后端语言包里（`miniapp.tab.*`），走 `t()` 的 fallback 分支；
 * 后端补词条后无需改代码即可生效（见 MIGRATION-DECISIONS D23）。
 */

/** 按当前语言 / 菜单投影刷新 tabBar（启动语言包到达后 / 用户切换语言后调用）。 */
export function applyTabBarTexts(): void {
  if (CUSTOM_TAB_BAR) {
    syncCustomTabBar()
    return
  }

  // 降级路径：原生 tabBar 的下标由 registry 的 tab 顺序决定（菜单投影不能重排）。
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

/** 设置当前页导航栏标题。 */
export function applyNavigationBarTitle(title: string): void {
  try {
    wx.setNavigationBarTitle({ title })
  } catch {
    // 页面栈未就绪时忽略；页面 onShow 还会再设置一次。
  }
}

/**
 * 页面标题的响应式来源 + 导航栏同步：
 *   · 返回的 computed 可直接绑到 `PageShell` 的 title（与导航栏同一文案）；
 *   · `onShow` 覆盖切 tab / 返回时的标题；
 *   · `watch` 覆盖语言包异步到达 / 运行期切换语言（`t()` 读的是 wevu ref）。
 */
export function usePageTitle(key: string, fallbackText: string) {
  const title = computed(() => t(key, fallbackText))

  onShow(() => applyNavigationBarTitle(title.value))
  watch(title, (next) => applyNavigationBarTitle(next))

  return title
}
