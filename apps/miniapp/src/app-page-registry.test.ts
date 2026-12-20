import { describe, expect, it } from 'vitest'
import {
  APP_PAGE_REGISTRY,
  APP_PAGES,
  APP_TAB_PAGES,
  CUSTOM_TAB_BAR,
  findPageByKey,
  findPageByRoute,
  normalizePageRoute,
  TAB_PAGE_SHELL_CLASS,
} from './app-page-registry'
/**
 * registry 的机械不变量（方案 C 的构建期守卫）：
 *  - `kind='tab'` 2–5 项、route 必须在 pages 里、login 不是 tab；
 *  - key / route 唯一；
 *  - 每个 route 对应 `src/<route>.vue` 真实存在（用 Vite 的 glob 在构建期收集，
 *    与运行时 / 宏求值同一条源树，不引入 node:fs —— src 的 tsconfig 不含 node 类型）；
 *  - 反向：`src/pages` 下每个 `index.vue` 都在 registry 里（防漏登记）。
 */
const PAGE_MODULES = import.meta.glob('/src/pages/**/index.vue')
const PAGE_ROUTES = Object.keys(PAGE_MODULES)
  .map((key) => key.replace(/^\/src\//, '').replace(/\.vue$/, ''))
  .sort()

describe('app page registry 不变量', () => {
  it('key / route 唯一', () => {
    const keys = APP_PAGE_REGISTRY.map((page) => page.pageKey)
    const routes = APP_PAGE_REGISTRY.map((page) => page.route)
    expect(new Set(keys).size).toBe(keys.length)
    expect(new Set(routes).size).toBe(routes.length)
  })

  it('tab 数量在平台允许的 2–5 之间，且 tab route 先在 pages 里', () => {
    expect(APP_TAB_PAGES.length).toBeGreaterThanOrEqual(2)
    expect(APP_TAB_PAGES.length).toBeLessThanOrEqual(5)
    for (const page of APP_TAB_PAGES) {
      expect(APP_PAGES).toContain(page.route)
      expect(page.tab.order).toBeTypeOf('number')
      expect(page.tab.iconPath).toMatch(/\.png$/)
      expect(page.tab.selectedIconPath).toMatch(/\.png$/)
    }
  })

  it('登录页不是 tab（未登录时不能先看到 tabBar / 主体页）', () => {
    const login = findPageByKey('miniapp/login')
    expect(login?.kind).toBe('hidden')
    expect(login?.requiresAuth).toBe(false)
    expect(APP_TAB_PAGES.some((page) => page.route === 'pages/login/index')).toBe(false)
  })

  it('扫码确认 / MFA 是非 tab 的受保护页（K7c 客户端 UI）', () => {
    const scan = findPageByKey('miniapp/scan')
    const mfa = findPageByKey('miniapp/mfa')

    expect(scan?.route).toBe('pages/scan/index')
    expect(scan?.kind).toBe('page')
    expect(scan?.requiresAuth).toBe(true)
    expect(mfa?.route).toBe('pages/mfa/index')
    expect(mfa?.kind).toBe('hidden')
    expect(mfa?.requiresAuth).toBe(true)

    for (const route of ['pages/scan/index', 'pages/mfa/index']) {
      expect(APP_PAGES).toContain(route)
      expect(APP_TAB_PAGES.some((page) => page.route === route)).toBe(false)
    }
  })

  it('设备签名密钥恢复页是非 tab 的隐藏受保护页（不参与菜单投影）', () => {
    const recovery = findPageByKey('miniapp/sign-recovery')
    expect(recovery?.route).toBe('pages/sign-recovery/index')
    expect(recovery?.kind).toBe('hidden')
    expect(recovery?.requiresAuth).toBe(true)
    expect(APP_PAGES).toContain('pages/sign-recovery/index')
    expect(APP_TAB_PAGES.some((page) => page.route === 'pages/sign-recovery/index')).toBe(false)
  })

  it('40606/40607 设备页是非 tab 的隐藏公开页（允许无会话到达，不参与菜单投影）', () => {
    const blocked = findPageByKey('miniapp/device-blocked')
    const locked = findPageByKey('miniapp/device-locked')
    expect(blocked).toMatchObject({
      route: 'pages/device-blocked/index',
      kind: 'hidden',
      requiresAuth: false,
      titleKey: 'errors.deviceBlocked.title',
    })
    expect(locked).toMatchObject({
      route: 'pages/device-locked/index',
      kind: 'hidden',
      requiresAuth: false,
      titleKey: 'errors.deviceLocked.title',
    })
    for (const route of ['pages/device-blocked/index', 'pages/device-locked/index']) {
      expect(APP_PAGES).toContain(route)
      expect(APP_TAB_PAGES.some((page) => page.route === route)).toBe(false)
    }
  })

  it('冷启动首页仍是 home（pages 第一项，保持现有三页 tab 行为）', () => {
    expect(APP_PAGES[0]).toBe('pages/home/index')
    expect(APP_TAB_PAGES.map((page) => page.route)).toEqual([
      'pages/home/index',
      'pages/components/index',
      'pages/profile/index',
    ])
  })

  it('每个 route 都有真实的 src/pages/**/index.vue 文件', () => {
    for (const page of APP_PAGE_REGISTRY) {
      expect(PAGE_ROUTES).toContain(page.route)
    }
  })

  it('src/pages 下的页面全部登记（防漏登记）', () => {
    expect([...PAGE_ROUTES].sort()).toEqual([...APP_PAGES].sort())
  })

  it('custom-tab-bar 的开关与页面预留 class 一致', () => {
    expect(CUSTOM_TAB_BAR).toBe(true)
    expect(TAB_PAGE_SHELL_CLASS).toBe('page-shell--with-tabbar')
    // custom-tab-bar 不是页面（不在 pages / registry 里）。
    expect(APP_PAGES.some((route) => route.startsWith('custom-tab-bar'))).toBe(false)
  })

  it('route / key 查找归一化前导斜杠', () => {
    expect(findPageByRoute('/pages/about/index')?.pageKey).toBe('miniapp/about')
    expect(normalizePageRoute('/pages/about/index/')).toBe('pages/about/index')
    expect(findPageByKey('miniapp/about')?.fallbackTitle).toBe('关于')
  })
})
