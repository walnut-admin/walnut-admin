import type { ValueOfAppConstTransitionName } from '@walnut/utils/transition-names'
import { transitionNames } from '@walnut/utils/transition-names'

/**
 * 小程序页面进场过渡：复用 web 端 `transitionNames` 的**少量子集**。
 *
 * web 侧真源：`packages/platform-web/ui/motion/src/const/transition.ts`（已上收到
 * `@walnut/utils/transition-names`，见该文件注释）。小程序没有 Vue `<Transition>` /
 * vDOM，页面转场由微信控制；能做的只有页面**内容级** WXSS animation，所以只实现
 * fade / slide-left / slide-right 三个有实际意义的进场面。
 *
 * 扩展点（为「后续 tab / menu 由接口返回」预留）：
 *   · `configurePageTransition({ defaultName, routeNames })` 由启动期配置 / 菜单接口注入；
 *   · `routeNames` 以 app.json 的页面路径为 key（不带前导 `/`），值必须是本子集之一；
 *   · 未命中 / 非法值一律回退 `defaultName`，页面代码不写死过渡名。
 */

export const PAGE_TRANSITION_SUBSET = {
  FADE: transitionNames.FADE,
  SLIDE_LEFT: transitionNames.SLIDE_LEFT,
  SLIDE_RIGHT: transitionNames.SLIDE_RIGHT,
} as const

export type PageTransitionName =
  (typeof PAGE_TRANSITION_SUBSET)[keyof typeof PAGE_TRANSITION_SUBSET]

export interface PageTransitionConfig {
  /** 总开关；false 时 PageShell 不挂过渡类（无动画） */
  enabled: boolean
  defaultName: PageTransitionName
  /** 页面路径 → 过渡名（values 必须是子集之一；非法值在解析时回退默认） */
  routeNames: Record<string, string>
}

const DEFAULT_CONFIG: PageTransitionConfig = {
  enabled: true,
  defaultName: PAGE_TRANSITION_SUBSET.FADE,
  routeNames: {},
}

/**
 * 配置挂在 AppService 全局对象上：与 keep-alive 缓存同样的理由 —— weapp-vite 的小模块
 * 可能被内联到不同 chunk，模块级 `let` 无法保证「菜单接口写配置 / PageShell 读配置」
 * 看到的是同一份。全局对象在整个 AppService 唯一，导航前注入即可生效。
 */
const CONFIG_HOST_KEY = '__walnutMiniPageTransitionConfig__'

function getConfig(): PageTransitionConfig {
  const host = globalThis as unknown as Record<string, unknown>
  const existing = host[CONFIG_HOST_KEY] as PageTransitionConfig | undefined
  if (existing && typeof existing.routeNames === 'object') return existing

  const created: PageTransitionConfig = { ...DEFAULT_CONFIG, routeNames: {} }
  host[CONFIG_HOST_KEY] = created
  return created
}

export function isPageTransitionName(value: unknown): value is PageTransitionName {
  return Object.values(PAGE_TRANSITION_SUBSET).includes(value as PageTransitionName)
}

/** 注入 / 覆盖过渡配置（启动期或菜单接口返回后调用；未传字段保持当前值）。 */
export function configurePageTransition(patch: Partial<PageTransitionConfig>): void {
  const config = getConfig()
  config.enabled = patch.enabled ?? config.enabled
  if (isPageTransitionName(patch.defaultName)) config.defaultName = patch.defaultName
  config.routeNames = { ...config.routeNames, ...(patch.routeNames ?? {}) }
}

/** 测试与热重载用：恢复默认配置。 */
export function resetPageTransitionConfig(): void {
  const host = globalThis as unknown as Record<string, unknown>
  host[CONFIG_HOST_KEY] = { ...DEFAULT_CONFIG, routeNames: {} }
}

export function getPageTransitionConfig(): Readonly<PageTransitionConfig> {
  return getConfig()
}

/**
 * 解析当前页应使用的过渡名。
 * @param route `getCurrentPages().at(-1)?.route`（`pages/home/index`，允许前导 `/`）
 */
export function resolvePageTransitionName(
  route: string | undefined,
  config: PageTransitionConfig = getConfig(),
): PageTransitionName | '' {
  if (!config.enabled) return ''

  const normalizedRoute = route?.replace(/^\/+/, '')
  const configured = normalizedRoute ? config.routeNames[normalizedRoute] : undefined
  if (isPageTransitionName(configured)) return configured

  return isPageTransitionName(config.defaultName) ? config.defaultName : PAGE_TRANSITION_SUBSET.FADE
}

/** 类型收窄辅助：把 web 端的完整联合收窄到本端子集（供测试 / 配置校验用）。 */
export function toPageTransitionName(
  value: ValueOfAppConstTransitionName | undefined,
): PageTransitionName | undefined {
  return isPageTransitionName(value) ? value : undefined
}
