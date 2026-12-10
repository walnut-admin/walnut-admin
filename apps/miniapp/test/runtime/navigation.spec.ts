import type { MiniProgramTestProject } from 'weapp-vite/test'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestArtifact, createTestProject } from 'weapp-vite/test'

/**
 * 动态菜单 R1 的 headless 验收（真实编译产物 + `@mpcore/test` 模拟器）：
 *   · about 页（菜单投影的二级入口目的地）能渲染并从 fixture 拿到投影摘要；
 *   · custom-tab-bar 组件能按投影渲染三个固定 tab（文案 / 图标 / 选中态数据）。
 *
 * 与 home.spec 同一套理由用 `renderComponent`：页面 onShow 的登录守卫在无 token 时
 * 会 reLaunch（模拟器里是 no-op），`renderPage` 会被重定向；组件渲染仍来自真实产物。
 */
const APP_ROOT = path.resolve(import.meta.dirname, '..', '..')

let project: MiniProgramTestProject | undefined

beforeAll(async () => {
  const artifact = await buildTestArtifact({
    cwd: APP_ROOT,
    configFile: 'weapp-vite.config.ts',
  })

  project = createTestProject({
    artifact,
    // 本组用例不触发网络请求；strictHostMocks 下空 mock 即可。
    host: { request: [] },
  })
})

afterAll(async () => {
  await project?.close()
})

describe('动态菜单投影（headless）', () => {
  it('about 页渲染投影摘要（3 个可见 tab / 默认首页 / 权限串）', async () => {
    const result = await project!.renderComponent('/pages/about/index')

    try {
      expect(result.screen.getByText('关于').textContent.trim()).toBe('关于')
      expect(result.screen.getByText('由菜单投影到达的二级页面')).toBeDefined()
      expect(result.screen.getByText('miniapp/about')).toBeDefined()
      expect(result.screen.getByText('pages/about/index')).toBeDefined()
      expect(result.screen.getByText('3')).toBeDefined()
      expect(result.screen.getByText('pages/home/index')).toBeDefined()
      expect(result.screen.getByText('system:locale:list')).toBeDefined()
    } finally {
      await result.close()
    }
  })

  it('custom-tab-bar 按投影渲染三个 tab 文案与选中态', async () => {
    const result = await project!.renderComponent('/custom-tab-bar/index')

    try {
      expect(result.screen.getByText('首页')).toBeDefined()
      expect(result.screen.getByText('组件')).toBeDefined()
      expect(result.screen.getByText('我的')).toBeDefined()

      // 选中态的根类 / 图标由投影数据驱动（首个可见 tab 为默认选中）。
      const images = result.screen.getAllByAttribute('src')
      expect(images).toHaveLength(3)
      expect(images[0]?.getAttribute('src')).toBe('static/tabbar/home-active.png')
      expect(images[1]?.getAttribute('src')).toBe('static/tabbar/components.png')
    } finally {
      await result.close()
    }
  })
})
