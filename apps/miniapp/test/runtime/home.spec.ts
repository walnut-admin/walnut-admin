import type { MiniProgramTestProject } from 'weapp-vite/test'
import path from 'node:path'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestArtifact, createTestProject } from 'weapp-vite/test'

/**
 * 首页 headless 渲染（D17 / S9）。
 *
 * 走真实编译产物：`buildTestArtifact()` 以 `weapp-vite.config.ts` 为入口编译到
 * `.weapp-vite/test-artifacts/`，再由 `@mpcore/test` 的模拟器加载 `app.json` 与页面。
 * 网络不依赖真实后端：`host.request` 匹配契约路由，返回成功信封。
 *
 * 用 `renderComponent` 而不是 `renderPage`：`app.vue` 的 `onShow` 现在会做登录守卫
 * （无 token ⇒ reLaunch 登录页），`renderPage` 对未登录的首页会直接落到登录页。
 * 首页自身的渲染 / 请求仍来自真实产物；登录页的可达性由 `login.spec.ts` 用 `renderPage`
 * 覆盖（登录页是守卫的放行终点，不会被重定向）。
 *
 * 注意：必须从 `weapp-vite/test` 取 re-export —— `@mpcore/test` 是 weapp-vite 的传递依赖，
 * 仓库 `hoist: false` 下不能直接从 `@mpcore/test` 解析（D17 / S9）。
 */
const APP_ROOT = path.resolve(import.meta.dirname, '..', '..')

const LOCALE_MESSAGES = {
  'menu.title': '首页',
  'menu.profile': '我的',
}

const LOCALE_RESPONSE = {
  code: WalnutAdminConstAppResponseCode.SUCCESS,
  msg: 'ok',
  data: LOCALE_MESSAGES,
}

let project: MiniProgramTestProject | undefined

beforeAll(async () => {
  const artifact = await buildTestArtifact({
    cwd: APP_ROOT,
    configFile: 'weapp-vite.config.ts',
  })

  project = createTestProject({
    artifact,
    // 未匹配的请求会被模拟器判错（strictHostMocks）—— 这里只放首页真正会发的契约路由。
    host: {
      request: [
        {
          url: /\/system\/locale\/message\/zh_CN$/,
          method: 'GET',
          statusCode: 200,
          // 模拟器对 mock 响应体做一次 JSON 深拷贝（ArrayBuffer 会退化成 `{}`），所以这里
          // 返回 JSON 文本；wevu 的 fetch shim 会把它包成 Response，再按 text 读取。
          response: () => JSON.stringify(LOCALE_RESPONSE),
        },
      ],
    },
  })
})

afterAll(async () => {
  await project?.close()
})

describe('首页 headless 渲染（weapp-vite/test）', () => {
  it('渲染页面壳、共享层探针与 mock 语言包结果', async () => {
    const result = await project!.renderComponent('/pages/home/index')

    try {
      // PageShell 的标题 / 副标题来自本地组件 slot 投影（D18：组件样式与 slot 元数据）。
      expect(result.screen.getByText('首页').textContent.trim()).toBe('首页')
      expect(result.screen.getByText('weapp-vite + wevu + Wot UI').textContent.trim()).toBe(
        'weapp-vite + wevu + Wot UI',
      )

      // 共享层探针：`@walnut/utils` 的 stripApiPrefix 与 `@walnut/types` 的 Fn 都在页面里执行。
      expect(result.screen.getByText('stripApiPrefix')).toBeDefined()
      expect(result.screen.getByText('/system/locale/message/zh_CN')).toBeDefined()
      expect(result.screen.getByText('WALNUT')).toBeDefined()

      // mock 的语言包经 axios → wx.request → 信封解包后进入页面状态。
      const summary = await result.screen.findByText(/^共 2 条消息$/)
      expect(summary.textContent.trim()).toBe('共 2 条消息')
      expect(result.screen.getByText(/^示例 key：menu\.title、menu\.profile$/)).toBeDefined()

      // 菜单投影的二级入口（R1 fixture）：MiniAppAbout 渲染成入口卡片，navigateTo 可达。
      expect(result.screen.getByText('动态入口（菜单投影）')).toBeDefined()
      expect(result.screen.getByText('关于')).toBeDefined()
    } finally {
      await result.close()
    }
  })

  it('wd-button 等 Wot UI 组件进入编译产物并可渲染', async () => {
    const result = await project!.renderComponent('/pages/home/index')

    try {
      // wd-button 由 weapp-vite 的 resolver 登记进页面 JSON；模拟器挂载后应能查到
      // 它的原生 button 节点，且 mock 请求成功后按钮文案切回「刷新」。
      const button = await result.screen.findByRole('button', { name: '刷新' })
      expect(button.textContent.trim()).toBe('刷新')
    } finally {
      await result.close()
    }
  })
})
