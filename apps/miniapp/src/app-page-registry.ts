/**
 * 小程序**页面 registry**（构建期页面真源，方案 C 的成员权威）。
 *
 * 平台事实：`app.json` 的 `pages` 与 `tabBar.list` 都必须在编译期固定，运行期没有
 * `addRoute` / 注册页面的 API（见 `apps/docs` 的 miniapp-dynamic-menu-research.md
 * §2.1–§2.4）。因此「哪些页面存在、哪些可作 tab」只能在这里声明；服务端菜单只在
 * 这组固定成员内做投影（顺序 / 文案 / 图标 / 徽标 / 可见性 / 二级入口）。
 *
 * 两条硬约束（调研 §2.7 / §4.2，实测）：
 */

/** 页面类型：tab 页 / 可被二级入口到达的普通页 / 只用于深链或守卫的内部页。 */
export type MiniAppPageKind = 'tab' | 'page' | 'hidden'

/** tab 候选的构建期默认值（菜单行只能覆盖文案 / 图标 / 顺序 / 徽标 / 可见性）。 */
export interface MiniAppTabConfig {
  /** 默认顺序；菜单 `meta.order` 覆盖它（相同 order 按这里从前往后）。 */
  order: number
  /** app.json 的 iconPath（相对小程序根目录，不带前导 /）。 */
  iconPath: string
  /** app.json 的 selectedIconPath。 */
  selectedIconPath: string
}

export interface MiniAppPageEntry {
  /** 菜单行的 `component` 字段匹配这个 key（R2 的 page_key 同义）。 */
  pageKey: string
  /** app.json 的页面路径，不带前导斜杠。 */
  route: string
  kind: MiniAppPageKind
  /** 菜单 title 缺失 / 语言包缺词条时的兜底文案。 */
  fallbackTitle: string
  /** 未登录是否允许进入（登录页唯一 false；页面 onShow 守卫仍按页面显式注册）。 */
  requiresAuth: boolean
  /** 导航栏 / tab 文案的 i18n key；缺省只用 fallbackTitle。 */
  titleKey?: string
  /** 仅 kind='tab'：tab 候选默认值。 */
  tab?: MiniAppTabConfig
  /**
   * 页面级权限需求（与导航菜单的 `meta.permission` 同口径）：字符串 / 字符串数组（缺省
   * and）/ `{ permissions, mode }`；由页面 onShow 守卫按共享 matcher 判定，真正的安全
   * 仍由服务端接口保证。结构内联声明，避免构建期 registry（Node 宏求值）引运行期模块。
   */
  permission?:
    | string
    | readonly string[]
    | { permissions?: string | readonly string[] | null; mode?: 'and' | 'or' }
  /** 页面级 keep-alive 提示；v1 只登记，不驱动（tab 页实例本来常驻）。 */
  keepAlive?: 'instance' | 'storage' | false
  /**
   * 仅 kind='page'：页面访问由菜单投影控制（如动态入口 miniapp/about）。
   * 为 true 时，菜单未授予 / 被移除后即使没有 blockedPageKeys 记录也拒绝直接打开；
   * 未声明的普通页（password / scan 等内部页）仍保持可达。
   */
  menuControlled?: boolean
  /** 预留：菜单 `meta.transition` 下发时的映射键；v1 直接取这里的值。 */
  transition?: string
}

/** kind='tab' 的窄化形态（`tab` 必填，供 defineAppJson 直接消费）。 */
export interface MiniAppTabPageEntry extends MiniAppPageEntry {
  kind: 'tab'
  tab: MiniAppTabConfig
}

const REGISTRY: readonly MiniAppPageEntry[] = [
  {
    pageKey: 'miniapp/home',
    route: 'pages/home/index',
    kind: 'tab',
    fallbackTitle: '首页',
    requiresAuth: true,
    titleKey: 'miniapp.tab.home',
    tab: {
      order: 1,
      iconPath: 'static/tabbar/home.png',
      selectedIconPath: 'static/tabbar/home-active.png',
    },
    keepAlive: 'instance',
  },
  {
    pageKey: 'miniapp/components',
    route: 'pages/components/index',
    kind: 'tab',
    fallbackTitle: '组件',
    requiresAuth: true,
    titleKey: 'miniapp.tab.components',
    tab: {
      order: 2,
      iconPath: 'static/tabbar/components.png',
      selectedIconPath: 'static/tabbar/components-active.png',
    },
    keepAlive: 'instance',
  },
  {
    pageKey: 'miniapp/profile',
    route: 'pages/profile/index',
    kind: 'tab',
    fallbackTitle: '我的',
    requiresAuth: true,
    titleKey: 'miniapp.tab.profile',
    tab: {
      order: 3,
      iconPath: 'static/tabbar/profile.png',
      selectedIconPath: 'static/tabbar/profile-active.png',
    },
    keepAlive: 'instance',
  },
  {
    // R1 demo 的二级入口目的地：菜单行 `MiniAppAbout`（component=miniapp/about）
    // 经菜单投影后由首页的入口卡片 navigateTo 到达（非 tab 页）。
    pageKey: 'miniapp/about',
    route: 'pages/about/index',
    kind: 'page',
    fallbackTitle: '关于',
    requiresAuth: true,
    titleKey: 'sys.menu.about',
    menuControlled: true,
    transition: 'slide-left',
  },
  {
    // 登录页是非 tab 页，放在 pages 最后：冷启动仍从首页进入，app onShow 发现无 token
    // 再 reLaunch 到登录页（避免未登录用户先看到 tabBar 与首页内容）。
    pageKey: 'miniapp/login',
    route: 'pages/login/index',
    kind: 'hidden',
    fallbackTitle: '登录',
    requiresAuth: false,
    titleKey: 'miniapp.login.title',
  },
  {
    // 账号密码设置 / 修改（OPAQUE / WXWebAssembly）：从「我的」二级入口到达；非 tab 页。
    pageKey: 'miniapp/password',
    route: 'pages/password/index',
    kind: 'page',
    fallbackTitle: '账号密码',
    requiresAuth: true,
    titleKey: 'miniapp.password.title',
    transition: 'slide-left',
  },
  {
    // 扫码确认（K7c 客户端 UI）：登录后 PageShell 右上角入口到达；非 tab 页。
    // 入口显隐由登录态 / feature flag / 服务端能力探测决定（见 pages/scan/entry.ts）。
    pageKey: 'miniapp/scan',
    route: 'pages/scan/index',
    kind: 'page',
    fallbackTitle: '扫码确认',
    requiresAuth: true,
    titleKey: 'miniapp.scan.title',
    transition: 'slide-left',
  },
  {
    // 管理员第二因子（TOTP / 备用码）：登录成功但 mfaVerified=false 时由登录页跳转；
    // 属于登录流程内部页，不进菜单 / 二级入口。
    pageKey: 'miniapp/mfa',
    route: 'pages/mfa/index',
    kind: 'hidden',
    fallbackTitle: '二次验证',
    requiresAuth: true,
    titleKey: 'miniapp.mfa.title',
  },
  {
    // 40118 账号锁定页：请求层 `onAccountLocked` effect `reLaunch` 进入；不进菜单 / 二级入口。
    // 40118 不清会话（主操作显式清态回登录），所以 requiresAuth 保持 true（守卫放行已登录态）。
    pageKey: 'miniapp/account-locked',
    route: 'pages/account-locked/index',
    kind: 'hidden',
    fallbackTitle: '账号已锁定',
    requiresAuth: true,
    titleKey: 'miniapp.accountLocked.title',
  },
  {
    // 40607 / 40102+deviceBanned 设备封禁页：请求层 onForbidden / 终态收口 reLaunch 进入。
    // banned 时 RT 已被撤销、40102+deviceBanned 会话已清 → requiresAuth:false（不把用户弹回登录），
    // 页面自身不调用受保护接口 → 不会循环 40607。
    pageKey: 'miniapp/device-blocked',
    route: 'pages/device-blocked/index',
    kind: 'hidden',
    fallbackTitle: '设备已被禁用',
    requiresAuth: false,
    titleKey: 'errors.deviceBlocked.title',
  },
  {
    // 40606 设备锁定页：onForbidden reLaunch 进入。锁定不撤 RT / 不清会话，但解锁前受保护请求
    // 都会被 DeviceGuard 拒绝；requiresAuth:false 让「退出登录后 → 登录页」与直接深链都能到达。
    pageKey: 'miniapp/device-locked',
    route: 'pages/device-locked/index',
    kind: 'hidden',
    fallbackTitle: '设备已被锁定',
    requiresAuth: false,
    titleKey: 'errors.deviceLocked.title',
  },
  {
    // 40119 step-up 可操作指引页：`StepUpPort` `navigateTo` 进入；不进菜单 / 二级入口。
    pageKey: 'miniapp/step-up',
    route: 'pages/step-up/index',
    kind: 'hidden',
    fallbackTitle: '二次验证',
    requiresAuth: true,
    titleKey: 'miniapp.stepUp.title',
  },
  {
    // R2-B 旧签名密钥丢失恢复页：自动 reset 被拒时由请求层 navigateTo 进入；也可从「我的」
    // 页手动进入。不进菜单 / 二级入口（hidden，不参与菜单投影）。
    pageKey: 'miniapp/sign-recovery',
    route: 'pages/sign-recovery/index',
    kind: 'hidden',
    fallbackTitle: '安全重置',
    requiresAuth: true,
    titleKey: 'miniapp.signRecovery.title',
  },
  {
    // 登录页《用户协议》/《隐私政策》web-view 页：仅在构建期配置了 https 协议地址后
    // 由登录页 navigateTo 打开；未配置时登录页不渲染链接，本页仅保留安全文字兜底。
    pageKey: 'miniapp/legal',
    route: 'pages/legal/index',
    kind: 'hidden',
    fallbackTitle: '协议与政策',
    requiresAuth: false,
    titleKey: 'miniapp.legal.title',
  },
]

/** 全量页面（`defineAppJson.pages` 的唯一来源）。 */
export const APP_PAGE_REGISTRY = REGISTRY

/** 构建期 `pages` 清单（顺序即 registry 顺序；第一项是冷启动首页）。 */
export const APP_PAGES: readonly string[] = APP_PAGE_REGISTRY.map((page) => page.route)

/** tab 成员（2–5 项，registry 不变量测试机械拦）。 */
export const APP_TAB_PAGES: readonly MiniAppTabPageEntry[] = APP_PAGE_REGISTRY.filter(
  (page): page is MiniAppTabPageEntry => page.kind === 'tab',
)

/**
 * custom-tab-bar 总开关。切成 false 即降级回「原生 tabBar + 启动期 wx.setTabBarItem
 * 投影文案/图标」：list 仍由 registry 完整声明（成员资格不变），但原生 tabBar 不能
 * 重排 / 隐藏，`applyTabBarTexts` 会走原生分支（见 i18n/app-chrome.ts）。
 */
export const CUSTOM_TAB_BAR = true

/** tab 页给固定底栏预留空间的 PageShell class（降级原生时为空）。 */
export const TAB_PAGE_SHELL_CLASS = CUSTOM_TAB_BAR ? 'page-shell--with-tabbar' : ''

export function normalizePageRoute(route: string): string {
  return route.replace(/^\/+|\/+$/g, '')
}

export function findPageByKey(pageKey: string): MiniAppPageEntry | undefined {
  return APP_PAGE_REGISTRY.find((page) => page.pageKey === pageKey)
}

export function findPageByRoute(route: string): MiniAppPageEntry | undefined {
  const normalized = normalizePageRoute(route)
  return APP_PAGE_REGISTRY.find((page) => page.route === normalized)
}
