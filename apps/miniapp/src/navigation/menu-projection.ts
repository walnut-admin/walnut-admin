/**
 * 小程序**菜单投影**（方案 C 的纯函数层；不读写 wx / storage / 网络）。
 *
 * 输入：web 侧 `GET /auth/permissions` 的菜单响应形状（fixture / M4 真实响应）+ 构建期
 * page registry；输出：tab 投影（顺序 / 文案 / 图标 / 徽标 / 可见性）、二级入口列表、
 * 权限串、默认首页，以及**不抛异常**的 warnings（未知 pageKey、fallback、截断、未知图标）。
 *
 * 规则来自 `apps/docs` 的 miniapp-dynamic-menu-research.md §4.3：
 *  - registry 是 tab 成员权威；菜单行只能覆盖，不决定成员；
 *  - 菜单里缺失的 tab 行回落到 registry 默认项（服务端误配不打空底栏）；
 *  - 可见 tab 少于 2 个 → 整组回落到 registry 默认 tab；多于 5 个 → 截断；
 *  - `type=element` 不参与导航（权限串由服务端汇总进 `permissionStrings`）；
 *  - `kind='hidden'` 永不渲染（只用于深链 / 守卫白名单）；
 *  - `permissionStrings === null` = 权限数据未到，只做 `meta.show` 过滤；
 *    `[]` = 已加载但无权限，菜单行带 `meta.permission` 即不满足。
 *
 * 输入类型以生成的 `SysMenuTree`（@walnut/api-types）为锚，但把实体可空列（catalog 的
 * component / path 等实际为 NULL，而 swagger 标成 string）在本地放宽为 `null`；fixture
 * 与真实 wire 都能直接喂进来。
 */

import type { MiniAppPageEntry, MiniAppTabPageEntry } from '@/app-page-registry'

/** 投影只消费其中几项；仍收全 19 字段（entity 可空列按 null 放宽），便于真实 wire 直喂。 */
export interface NavigationMenuMeta {
  order?: number | null
  ternal?: string | null
  url?: string | null
  show?: boolean | null
  cache?: boolean | null
  status?: boolean | null
  affix?: boolean | null
  permission?: string | null
  menuActiveName?: string | null
  menuActiveSameTab?: boolean | null
  badge?: string | null
  activeIcon?: string | null
  position?: boolean | null
  leaveTip?: boolean | null
  maskUrl?: boolean | null
  hijackRefresh?: boolean | null
  watermark?: Record<string, unknown> | null
  transition?: string | null
  cacheKeyStrategy?: string | null
}

export interface NavigationMenuNode {
  id?: string
  type?: string | null
  path?: string | null
  name?: string | null
  component?: string | null
  title?: string | null
  icon?: string | null
  meta?: NavigationMenuMeta | null
  children?: NavigationMenuNode[] | null
}

/** `GET /auth/permissions` 中投影真正消费的三段（fixture 与 M4 响应共用）。 */
export interface NavigationPermissionPayload {
  permissionMenuTree: NavigationMenuNode[]
  /** null = 权限数据还没到；[] = 已加载但用户没有任何权限串。 */
  permissionStrings: string[] | null
  indexMenuName?: string | null
}

export interface ProjectionInput {
  menuTree: NavigationMenuNode[]
  permissionStrings: string[] | null
  registry: readonly MiniAppPageEntry[]
  /** 服务端 `indexMenuName`：命中某个 tab 菜单行的 name 时作为默认首页。 */
  indexMenuName?: string | null
}

export interface ProjectedTab {
  pageKey: string
  route: string
  /** 菜单 title（i18n key）优先，其次 registry 的 titleKey；可能为空。 */
  titleKey?: string
  /** 语言包缺词条时的兜底文案（来自 registry）。 */
  fallbackTitle: string
  icon: { normal: string; active: string }
  badge: string
  order: number
  visible: boolean
  transition?: string
}

export interface ProjectedEntry {
  pageKey: string
  route: string
  titleKey?: string
  fallbackTitle: string
  /** 菜单 icon 原样带出（v1 不渲染 iconify，仅供后续映射）。 */
  icon: string
  badge: string
  groupKey: string | null
  groupTitleKey?: string
  groupFallbackTitle?: string
  groupOrder: number
  order: number
  transition?: string
}

export type ProjectionWarningCode =
  | 'UNKNOWN_PAGE'
  | 'MISSING_COMPONENT'
  | 'UNKNOWN_ICON'
  | 'TAB_FALLBACK'
  | 'TAB_TRUNCATED'

export interface ProjectionWarning {
  code: ProjectionWarningCode
  message: string
  component?: string
  name?: string
}

export interface ProjectionResult {
  tabs: ProjectedTab[]
  entries: ProjectedEntry[]
  permissionStrings: string[] | null
  /** 默认首页（`indexMenuName` 命中的可见 tab；否则第一个可见 tab）。 */
  indexRoute: string
  warnings: ProjectionWarning[]
}

interface GroupContext {
  key: string
  titleKey?: string
  fallbackTitle: string
  order: number
}

const MAX_TABS = 5
const MIN_VISIBLE_TABS = 2

function metaOrder(node: NavigationMenuNode | undefined): number | undefined {
  const value = node?.meta?.order
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function textOrUndefined(value: string | null | undefined): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

function permissionSatisfied(
  permission: string | null | undefined,
  permissionStrings: string[] | null,
): boolean {
  if (!permission) return true
  // null = 数据未到：只做 requiresAuth（页面守卫），不因缺数据隐藏导航。
  if (permissionStrings === null) return true
  return permissionStrings.includes(permission)
}

function rowVisible(
  meta: NavigationMenuMeta | null | undefined,
  permissionStrings: string[] | null,
) {
  return meta?.show !== false && permissionSatisfied(meta?.permission, permissionStrings)
}

/** iconify / 短名 → 本地 tab 图标的匹配候选（只认 registry tab 的 pageKey 尾段）。 */
function iconTokens(icon: string): string[] {
  const raw = icon.trim().toLowerCase()
  const noPrefix = raw.includes(':') ? raw.slice(raw.lastIndexOf(':') + 1) : raw
  const stripped = noPrefix.replace(/-(?:outlined|twotone|two-tone|filled)$/, '')
  return Array.from(new Set([raw, noPrefix, stripped]))
}

function defaultTab(page: MiniAppTabPageEntry): ProjectedTab {
  return {
    pageKey: page.pageKey,
    route: page.route,
    titleKey: page.titleKey,
    fallbackTitle: page.fallbackTitle,
    icon: { normal: page.tab.iconPath, active: page.tab.selectedIconPath },
    badge: '',
    order: page.tab.order,
    visible: true,
    transition: page.transition,
  }
}

function resolveTabIcon(
  node: NavigationMenuNode | undefined,
  page: MiniAppTabPageEntry,
): { icon: ProjectedTab['icon']; unknownIcon?: string } {
  const icon = textOrUndefined(node?.icon)
  const fallback = { normal: page.tab.iconPath, active: page.tab.selectedIconPath }
  if (!icon) return { icon: fallback }

  const pageToken = page.pageKey.split('/').at(-1) ?? ''
  if (iconTokens(icon).includes(pageToken)) return { icon: fallback }

  return { icon: fallback, unknownIcon: icon }
}

/**
 * 投影入口。纯函数：同样的输入恒得同样的输出（除 warnings 顺序按遍历顺序）。
 */
export function projectMenu(input: ProjectionInput): ProjectionResult {
  const registryByKey = new Map(input.registry.map((page) => [page.pageKey, page]))
  const tabPages = input.registry.filter((page): page is MiniAppTabPageEntry => page.kind === 'tab')
  const tabOverrides = new Map<string, NavigationMenuNode>()
  const entries: ProjectedEntry[] = []
  const warnings: ProjectionWarning[] = []
  const warnedUnknown = new Set<string>()
  const warnedMissing = new Set<string>()
  const warnedIcon = new Set<string>()

  function pushWarning(warning: ProjectionWarning): void {
    warnings.push(warning)
  }

  function walk(
    nodes: readonly NavigationMenuNode[] | null | undefined,
    group: GroupContext | null,
  ): void {
    for (const node of nodes ?? []) {
      const type = node.type ?? ''

      // element 只贡献 permissionStrings（服务端已汇总），不进导航。
      if (type === 'element') continue

      if (type === 'catalog') {
        // 与 admin 侧栏同口径：隐藏的 catalog 连子项一起隐藏（naive-ui 的 submenu
        // `show: false` 语义）。catalog 本身不生成页面，隐藏它只影响分组可见性。
        if (node.meta?.show === false) continue

        const groupKey = textOrUndefined(node.name) ?? textOrUndefined(node.path)
        walk(node.children, {
          key: groupKey ?? `catalog:${node.id ?? ''}`,
          titleKey: textOrUndefined(node.title) ?? undefined,
          fallbackTitle: textOrUndefined(node.name) ?? '',
          order: metaOrder(node) ?? Number.MAX_SAFE_INTEGER,
        })
        continue
      }

      if (type !== 'menu') continue

      const component = textOrUndefined(node.component)
      if (!component) {
        const key = `missing:${node.name ?? ''}`
        if (!warnedMissing.has(key)) {
          warnedMissing.add(key)
          pushWarning({
            code: 'MISSING_COMPONENT',
            message: `[miniapp-menu] menu row without component dropped (name=${node.name ?? '?'})`,
            name: node.name ?? undefined,
          })
        }
        continue
      }

      const page = registryByKey.get(component)
      if (!page) {
        if (!warnedUnknown.has(component)) {
          warnedUnknown.add(component)
          pushWarning({
            code: 'UNKNOWN_PAGE',
            message: `[miniapp-menu] unknown page component dropped: ${component}`,
            component,
            name: node.name ?? undefined,
          })
        }
        continue
      }

      // tab 行先登记为覆盖项；可见性在下面按 meta/show/权限统一计算。
      if (page.kind === 'tab') {
        tabOverrides.set(component, node)
        continue
      }

      // hidden 页永不渲染（深链白名单已在 registry 里）。
      if (page.kind === 'hidden') continue

      const meta = node.meta ?? {}
      if (!rowVisible(meta, input.permissionStrings)) continue
      if (!permissionSatisfied(page.permission, input.permissionStrings)) continue

      entries.push({
        pageKey: page.pageKey,
        route: page.route,
        titleKey: textOrUndefined(node.title) ?? page.titleKey,
        fallbackTitle: page.fallbackTitle,
        icon: textOrUndefined(node.icon) ?? '',
        badge: textOrUndefined(meta.badge) ?? '',
        groupKey: group?.key ?? null,
        groupTitleKey: group?.titleKey,
        groupFallbackTitle: group?.fallbackTitle,
        groupOrder: group?.order ?? Number.NEGATIVE_INFINITY,
        order: metaOrder(node) ?? Number.MAX_SAFE_INTEGER,
        transition: page.transition,
      })
    }
  }

  walk(input.menuTree, null)

  // registry 默认 tab 骨架，按菜单行覆盖（顺序 / 文案 / 图标 / 徽标 / 可见性）。
  const tabs: ProjectedTab[] = tabPages.map((page) => {
    const node = tabOverrides.get(page.pageKey)
    const meta = node?.meta ?? {}
    const resolved = resolveTabIcon(node, page)
    if (resolved.unknownIcon && !warnedIcon.has(page.pageKey)) {
      warnedIcon.add(page.pageKey)
      pushWarning({
        code: 'UNKNOWN_ICON',
        message: `[miniapp-menu] unknown icon "${resolved.unknownIcon}" for ${page.pageKey}; using registry default`,
        component: page.pageKey,
        name: node?.name ?? undefined,
      })
    }

    return {
      pageKey: page.pageKey,
      route: page.route,
      titleKey: textOrUndefined(node?.title) ?? page.titleKey,
      fallbackTitle: page.fallbackTitle,
      icon: resolved.icon,
      badge: textOrUndefined(meta.badge) ?? '',
      order: metaOrder(node) ?? page.tab.order,
      visible:
        rowVisible(meta, input.permissionStrings) &&
        permissionSatisfied(page.permission, input.permissionStrings),
      transition: page.transition,
    }
  })

  tabs.sort((a, b) => a.order - b.order)
  const defaults = tabPages.map((page) => defaultTab(page))

  const visibleTabs = tabs.filter((tab) => tab.visible)
  const finalTabs =
    visibleTabs.length < MIN_VISIBLE_TABS
      ? (() => {
          pushWarning({
            code: 'TAB_FALLBACK',
            message: `[miniapp-menu] only ${visibleTabs.length} visible tab(s); falling back to registry defaults`,
          })
          return defaults
        })()
      : tabs

  const truncatedTabs = finalTabs.slice(0, MAX_TABS)
  if (finalTabs.length > MAX_TABS) {
    pushWarning({
      code: 'TAB_TRUNCATED',
      message: `[miniapp-menu] ${finalTabs.length} tabs exceed platform limit; truncated to ${MAX_TABS}`,
    })
  }

  entries.sort(
    (a, b) =>
      a.groupOrder - b.groupOrder || a.order - b.order || a.pageKey.localeCompare(b.pageKey),
  )

  const indexName = input.indexMenuName?.trim()
  const indexTab = indexName
    ? truncatedTabs.find((tab) => {
        const node = tabOverrides.get(tab.pageKey)
        return tab.visible && node?.name === indexName
      })
    : undefined
  const indexRoute =
    indexTab?.route ?? truncatedTabs.find((tab) => tab.visible)?.route ?? tabPages[0]?.route ?? ''

  return {
    tabs: truncatedTabs,
    entries,
    permissionStrings: input.permissionStrings,
    indexRoute,
    warnings,
  }
}

/** 投影后的可见 tab（custom-tab-bar 渲染与选中态同步共用）。 */
export function visibleTabs(result: ProjectionResult): ProjectedTab[] {
  return result.tabs.filter((tab) => tab.visible)
}
