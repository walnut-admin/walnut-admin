<script setup lang="ts">
import type { App } from 'weapp-vite/json'
import { defineAppJson } from 'weapp-vite/json'
import { onHide, onLaunch, onShow, onThemeChange } from 'wevu'
import { getAccessToken } from '@/api/auth-token'
import { clearSignHandshakeMemory } from '@/api/sign-handshake'
import { initI18n } from '@/i18n'
import { applyTabBarTexts } from '@/i18n/app-chrome'
import { handleSystemThemeChange, initTheme } from '@/i18n/theme'
import { initNavigation, refreshNavigationIfStale, syncCustomTabBar } from '@/navigation/navigation'
import { getCurrentRoute, reLaunchToLogin, shouldRedirectToLogin } from '@/pages/login/guard'
import { closeDeviceRsaMemory } from '@/utils/device-rsa'
import {
  closeStorageVaultMemory,
  prepareStorageVault,
  rotateStorageVaultIfDue,
} from '@/utils/storage-crypto'
// 构建期页面真源（方案 C）：**必须用相对路径** —— defineAppJson 的宏求值阶段由 Node
// 直接执行 registry，`@/` 别名会 UNRESOLVED_IMPORT（调研 §2.7 实测）。
import { APP_PAGE_REGISTRY, APP_TAB_PAGES } from './app-page-registry'
// S4：全局样式必须显式进构建图（Tailwind 的 `cssEntries` 在 接入后
// 依赖这条 import；同时承担全局基线样式与亮/暗两套页面变量）。
import './app.css'
// Wot UI 2.5.1 的主题入口（包内实际路径为 styles/theme/index.scss，输出 light/dark
// 两套 --wot-* 变量，按 page / .wot-theme-* 选择器生效）。
import '@wot-ui/ui/styles/theme/index.scss'
// 系统深色模式：在 prefers-color-scheme 媒体查询里把 Wot UI 的 dark 语义变量挂到 page。
import './styles/theme-dark.scss'

// app.json 的 tabBar.list 在 schema 里是 2–5 项的**元组联合**；registry 是数组，
// 这里按构建期不变量（registry 测试保证 2–5）收窄成 schema 形态。`as unknown` 只影响
// 类型层，宏求值执行到的仍是 registry.map 的真实结果。
type AppJsonTabBarList = NonNullable<NonNullable<App['tabBar']>['list']>
const APP_TAB_BAR_LIST = APP_TAB_PAGES.map((page) => ({
  pagePath: page.route,
  text: page.fallbackTitle,
  iconPath: page.tab.iconPath,
  selectedIconPath: page.tab.selectedIconPath,
})) as unknown as AppJsonTabBarList

defineAppJson({
  // 页面集合与 tabBar 都由构建期 registry 生成（新增页面 = 改 registry，运行期不能
  // 新增页面）。登录页是**非 tab 页**，放在最后：冷启动仍从首页进入，app onShow 发现
  // 无 token 再 reLaunch 到登录页（避免未登录用户先看到 tabBar 与首页内容）。
  pages: APP_PAGE_REGISTRY.map((page) => page.route),
  // 微信 DarkMode（基础库 2.11.0+）：开启后导航栏 / tabBar / 下拉背景跟随系统主题，
  // 颜色值通过 theme.json 的 light/dark 变量解析（见 src/theme.json）。
  darkmode: true,
  themeLocation: 'theme.json',
  window: {
    // 下拉刷新未启用；该字段的类型是字面量联合（@weapp-core 的 schema 未建模
    // 微信允许的 @theme 变量），保持常量，跟随主题的只有背景与导航栏。
    backgroundTextStyle: 'light',
    backgroundColor: '@bgColor',
    navigationBarBackgroundColor: '@navBgColor',
    navigationBarTitleText: 'Walnut Mini',
    navigationBarTextStyle: '@navTextStyle',
  },
  // tabBar 的 `list` 仍由 registry **完整声明**（它决定哪些页面是 tab 页，2–5 项）；
  // `custom: true` 后渲染交给 src/custom-tab-bar（weapp-vite 自动作为组件入口），
  // 菜单投影只能在这组固定成员内重排 / 改文案 / 图标 / 隐藏（survey §2.4 / §4）。
  tabBar: {
    custom: true,
    color: '@tabBarColor',
    selectedColor: '@tabBarSelectedColor',
    backgroundColor: '@tabBarBgColor',
    borderStyle: 'black',
    list: APP_TAB_BAR_LIST,
  },
})

onLaunch(() => {
  // 预热凭据存储加密（密钥 / IV salt 异步就绪；失败时凭据写入 fail-closed 退化为内存态）。
  void prepareStorageVault()
  // 偏好恢复：主题是同步的（先应用 chrome），i18n 异步拉语言包（不阻塞启动渲染）。
  initTheme()
  // 菜单投影：已登录时拉取真实 /auth/permissions（未登录 / 失败回落 registry 默认）；
  // 投影成功后注入页面过渡配置，custom-tab-bar 数据由各 tab 页 onShow 推同步。
  void initNavigation()
  // tabBar 文案在语言包到达后覆盖 app.json 的静态占位（custom 模式下刷新自定义组件）。
  void initI18n().then(() => applyTabBarTexts())
})

onShow(() => {
  // 冷启动 / 回前台：重新预热（onHide 已零化内存 keyring）；根密钥到期则轮换并重加密凭据。
  void prepareStorageVault().then((ready) => {
    if (ready) void rotateStorageVaultIfDue()
  })
  // 重新应用一次 chrome：从后台回前台 / reLaunch 之后，当前页的导航栏与 tabBar
  // 需要按用户偏好重刷（theme.json 只跟系统主题走）。custom 模式下这里会把最新投影 /
  // 语言 / 主题推给当前页的 custom-tab-bar。
  initTheme()
  applyTabBarTexts()
  // 回前台时若投影已超过最小刷新间隔则重拉一次（`refresh` 事件本身也按同一间隔
  // 节流，避免每次 AT 续期都打 /auth/permissions）。
  void refreshNavigationIfStale()

  // 路由拦截：无 token 且不在登录页 ⇒ 去登录。这里覆盖冷启动 / 回前台；
  // **切 tab 不会触发 App.onShow**，已打开页面的兜底在页面级 onShow
  // （guard.ts 的 guardProtectedPageOnShow，见首页 / 组件 / 我的）。
  if (shouldRedirectToLogin({ accessToken: getAccessToken(), route: getCurrentRoute() })) {
    // 用 guard 的统一入口：它会先清 keep-alive，避免上一个会话的页面缓存带进下一次登录。
    reLaunchToLogin()
  }
})

onHide(() => {
  // 进入后台：零化 keyring 内存 raw key + 清明文缓存（磁盘 keyring 不变，下次 onShow 重新加载）；
  // 同时丢弃设备 RSA 私钥句柄 / PEM 与内存 aesKey（JS 字符串无法可靠擦除，只能丢引用；
  // 回前台后 ensureDeviceRsa 重新读盘解密，签名请求会重新 `/sign/aes-key`）。
  closeStorageVaultMemory()
  closeDeviceRsaMemory()
  clearSignHandshakeMemory()
})

onThemeChange(({ theme }) => {
  handleSystemThemeChange(theme)
  // 系统主题变化不触发页面 onShow：custom-tab-bar 的根类要单独同步一次。
  syncCustomTabBar()
})
</script>

<style>
/* 手动亮 / 暗切换的页面变量。class 挂在各页的 PageShell 根节点上（首页 / 组件页 /
 * 登录页 / 我的页），Wot UI 的 `styles/theme/index.scss` 已经把两套 `--wot-*` 定义在
 * .wot-theme-* 上；这里只补本端自己的 `--app-*`。变量沿组件树继承，`wd-*` 与页面样式一起切换。
 *
 * 为什么还需要 class：`app.css` 的 @media (prefers-color-scheme) 只跟系统主题；
 * 用户手动选了亮 / 暗之后，必须有一个比 `page`（媒体查询里）更高特异性的选择器覆盖。
 * 这套变量与 app.css 的亮/暗取值逐字一致，改色时两处一起改（并行 Agent 的主题基础）。 */
.wot-theme-light {
  --app-bg: #f1f5f9;
  --app-surface: #ffffff;
  --app-border: #e2e8f0;
  --app-text: #0f172a;
  --app-text-secondary: #475569;
  --app-text-muted: #64748b;
  --app-danger: #dc2626;
}

.wot-theme-dark {
  --app-bg: #0f172a;
  --app-surface: #1e293b;
  --app-border: #334155;
  --app-text: #e2e8f0;
  --app-text-secondary: #cbd5e1;
  --app-text-muted: #94a3b8;
  --app-danger: #fca5a5;
}
</style>
