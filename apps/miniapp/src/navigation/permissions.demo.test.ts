import { describe, expect, it } from 'vitest'
import { APP_PAGE_REGISTRY } from '@/app-page-registry'
import { projectMenu } from './menu-projection'
import { PERMISSIONS_DEMO_FIXTURE } from './permissions.demo'

/**
 * fixture 形状守卫：它是 `GET /auth/permissions` 的**投影消费子集**（DB 导出的
 * MiniApp 子树 + 权限串 + indexMenuName）。字段映射以 server `menu.entity.ts` /
 * `assembleSysMenu` 为准；这里钉住投影依赖的字段，防止后续手改 fixture 时静默漂移。
 */
describe('permissions demo fixture（DB 导出）', () => {
  it('顶层是 MiniApp catalog，子行覆盖 3 tab + about + 未知 settings 页', () => {
    const [catalog] = PERMISSIONS_DEMO_FIXTURE.permissionMenuTree
    expect(catalog?.type).toBe('catalog')
    expect(catalog?.name).toBe('MiniApp')
    expect(catalog?.component).toBeNull()
    expect(catalog?.meta?.order).toBe(1000)

    const children = catalog?.children ?? []
    expect(children.map((child) => child.component)).toEqual([
      'miniapp/home',
      'miniapp/components',
      'miniapp/profile',
      'miniapp/about',
      null,
    ])
    for (const child of children) {
      expect(child.type === 'catalog' || child.type === 'menu').toBe(true)
      expect(typeof child.meta?.order).toBe('number')
      expect(child.meta?.show).toBe(true)
    }

    const settings = children.find((child) => child.name === 'MiniAppSettings')
    expect(settings?.type).toBe('catalog')
    expect(settings?.children?.map((child) => child.component)).toEqual(['miniapp/settings/theme'])
  })

  it('权限串来自 demo 元素行；默认首页是 MiniAppHome', () => {
    expect(PERMISSIONS_DEMO_FIXTURE.permissionStrings).toEqual(['system:locale:list'])
    expect(PERMISSIONS_DEMO_FIXTURE.indexMenuName).toBe('MiniAppHome')
  })

  it('投影 fixture：3 个可见 tab + about 入口；settings/theme 按未知页丢弃并告警', () => {
    const result = projectMenu({
      menuTree: PERMISSIONS_DEMO_FIXTURE.permissionMenuTree,
      permissionStrings: PERMISSIONS_DEMO_FIXTURE.permissionStrings,
      registry: APP_PAGE_REGISTRY,
      indexMenuName: PERMISSIONS_DEMO_FIXTURE.indexMenuName,
    })

    expect(result.tabs.map((tab) => tab.pageKey)).toEqual([
      'miniapp/home',
      'miniapp/components',
      'miniapp/profile',
    ])
    expect(result.tabs.every((tab) => tab.visible)).toBe(true)
    expect(result.entries.map((entry) => entry.pageKey)).toEqual(['miniapp/about'])
    expect(result.entries[0]?.route).toBe('pages/about/index')

    const unknown = result.warnings.filter((warning) => warning.code === 'UNKNOWN_PAGE')
    expect(unknown).toHaveLength(1)
    expect(unknown[0]?.component).toBe('miniapp/settings/theme')
    expect(result.warnings.map((warning) => warning.code)).not.toContain('TAB_FALLBACK')
    expect(result.indexRoute).toBe('pages/home/index')
  })
})
