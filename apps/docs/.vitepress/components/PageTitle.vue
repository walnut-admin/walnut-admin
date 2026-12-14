<script setup lang="ts">
import type { DefaultTheme } from 'vitepress'
import { useData, useRoute } from 'vitepress'
import { computed } from 'vue'

// 显式给 `useData` 传泛型：它的默认参数是 `any`（`useData<T = any>()`），
// 不传泛型时 `theme.value.nav` 之类全是 any，类型检查等于没接。
// LINK node_modules/vitepress/dist/client/index.d.ts → `useData<T = any>()`
const { theme, page, frontmatter } = useData<DefaultTheme.Config>()
const route = useRoute()

// NavItem 是 { text, link } / { items } / { component } 三态，彼此没有共同必填属性；
// 全可选「共同超集」与索引签名都会触发 TS2559，所以这里用联合类型而不是单一形状。
// LINK node_modules/vitepress/dist/client/index.d.ts → NavItem 三态
type NavNode = { text: string; link: string } | { items: NavNode[] } | { component: string }

function isLinkNode(node: NavNode): node is { text: string; link: string } {
  return 'link' in node
}

function isItemsNode(node: NavNode): node is { items: NavNode[] } {
  return 'items' in node
}

// 标题候选：保留「发现顺序」用于同长度竞争的 tie-break。
// nav 先于 sidebar 收集 —— 两者链接长度相同时（通常是精确命中同一页）沿用原先
// 「nav 优先」的可见结果，避免这次修复顺手改掉现有页面标题。
interface TitleCandidate {
  text: string
  link: string
}

// 只比较路径部分：侧边栏里有 `…/architecture-todo#搁置-…` 这类锚点链接，
// 带 hash 直接 `startsWith` 永远匹配不到 route.path，还会被误当成页面链接。
function normalizeLink(link: string): string {
  const [pathname = ''] = link.split(/[#?]/)
  if (!pathname || pathname === '/') return '/'
  return pathname.replace(/\/+$/, '')
}

// 边界感知的前缀判断：`/content/plans` 不应匹配 `/content/plans-extra`。
function matchesPath(path: string, link: string): boolean {
  if (link === '/') return path === '/'
  return path === link || path.startsWith(`${link}/`)
}

function collectNavTitles(nodes: readonly NavNode[], candidates: TitleCandidate[]): void {
  for (const node of nodes) {
    if (isLinkNode(node)) {
      candidates.push({ text: node.text, link: node.link })
    } else if (isItemsNode(node)) {
      collectNavTitles(node.items, candidates)
    }
  }
}

// 侧边栏节点直接用 VitePress 的 `SidebarItem`
// （它的 `text?` / `link?` / `items?` 本来就是全可选的，不需要另立类型）。
function collectSidebarTitles(
  nodes: readonly DefaultTheme.SidebarItem[],
  candidates: TitleCandidate[],
): void {
  for (const node of nodes) {
    if (node.link && node.text) {
      candidates.push({ text: node.text, link: node.link })
    }
    if (node.items) {
      collectSidebarTitles(node.items, candidates)
    }
  }
}

// 最长匹配优先：精确匹配天然是最长前缀；长度相同时保留先收集到的候选（nav → sidebar、各自原顺序）。
// 这是章节索引页能进 sidebar 的前提：子页会命中自己更长的精确链接，不会被组标题抢先。
function findBestTitle(candidates: readonly TitleCandidate[], path: string): string | null {
  const normalizedPath = normalizeLink(path)
  let best: TitleCandidate | null = null
  let bestLength = -1

  for (const candidate of candidates) {
    const link = normalizeLink(candidate.link)
    if (!matchesPath(normalizedPath, link)) continue
    if (link.length > bestLength) {
      best = candidate
      bestLength = link.length
    }
  }

  return best?.text ?? null
}

// `themeConfig.sidebar` 有两种形态：`SidebarItem[]`（单组）或 `SidebarMulti`（按路径分组，
// 本站在 zh.ts 里用的就是这种），后者每组还可能写成 `{ items, base }`。统一摊平成「组数组」。
function sidebarGroupsOf(sidebar: DefaultTheme.Sidebar | undefined): DefaultTheme.SidebarItem[][] {
  if (!sidebar) return []
  const groups = Array.isArray(sidebar) ? [sidebar] : Object.values(sidebar)
  return groups.map((group) => (Array.isArray(group) ? group : group.items))
}

// 计算当前页面的标题
function getPageTitle(): string {
  const path = route.path
  const candidates: TitleCandidate[] = []

  // nav 与 sidebar 合并成一组候选后统一按「最长匹配」裁决。不要退回「nav 先命中就返回」：
  // nav 里的组入口（如 `/guide/`）会把 `guide/start` 这类子页的标题全部改写成组标题。
  collectNavTitles(theme.value.nav ?? [], candidates)
  for (const group of sidebarGroupsOf(theme.value.sidebar)) {
    collectSidebarTitles(group, candidates)
  }

  const matchedTitle = findBestTitle(candidates, path)
  if (matchedTitle) return matchedTitle

  // 最后使用frontmatter或默认标题
  return page.value.title || '未设置标题'
}

/**
 * 用 `computed` 而不是「`onMounted` 赋值 + `watch(route)`」：VitePress 是 **SSG** ——
 * `onMounted` 在构建期（Node 里渲染 HTML）根本不会执行，旧实现产出的静态页 `<h1>` 全是空的
 * （`v-if="pageTitle"` 落空后走 `v-else` 的 frontmatter 分支，没有 frontmatter.title 的页面
 * 就渲染成「未设置标题」）。`computed` 在 SSR 与客户端水合时都会求值，且 `route` / `theme` /
 * `page` 都是响应式的，切页自动重算 —— 不需要手写 `watch`。
 *
 * 三态联合类型与两个类型守卫（`NavNode` / `isLinkNode` / `isItemsNode`）保持不变：那是给
 * VitePress `NavItem` 的三种成员形状建的最小可判别集，不要退回弱类型（注释见上）。
 */
const pageTitle = computed(() => getPageTitle())
</script>

<template>
  <h1 v-if="pageTitle">
    {{ pageTitle }}
  </h1>
  <h1 v-else>
    <!-- 用 `useData().frontmatter` 而不是模板里的 `$frontmatter`：
         `$frontmatter` 是 VitePress 在 `app.config.globalProperties` 上定义的运行时全局属性，
         但它**没有**对应的 TS 声明（不 augment `ComponentCustomProperties`），在 .vue 模板里
         会报 TS2339。`frontmatter` 是同一个 Ref，且带类型。 -->
    {{ frontmatter.title || '未设置标题' }}
  </h1>
</template>
