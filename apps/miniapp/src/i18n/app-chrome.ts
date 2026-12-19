import { computed, onShow, watch } from 'wevu'
import { t } from './index'

/**
 * 小程序 **chrome**（tabBar 文案 / 导航栏标题）的运行时本地化。
 *
 * app.json 里的 `text` / `navigationBarTitleText` 只是冷启动静态占位：语言包来自后端
 * （运行期异步到达），用户也能切换语言。tabBar 文案 / 图标由 `applyTabBarTexts()`
 * 覆盖（实现与导航投影同处 `navigation/navigation.ts`，投影异步到达时自动调用）；
 * 页面标题由各页 `usePageTitle()` 在 onShow / 语言变化时 `wx.setNavigationBarTitle`。
 * tabBar 两条渲染路径（方案 C）由 `CUSTOM_TAB_BAR` 分流：custom 推给当前页组件；
 * 原生降级走 `wx.setTabBarItem` 覆盖文案 / 图标（不能重排 / 隐藏）。
 */
export { applyTabBarTexts } from '@/navigation/navigation'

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
