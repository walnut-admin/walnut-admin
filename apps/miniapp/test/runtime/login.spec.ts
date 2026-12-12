import type { MiniProgramTestProject } from 'weapp-vite/test'
import path from 'node:path'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestArtifact, createTestProject } from 'weapp-vite/test'

/**
 * 登录页 headless 渲染（登录守卫的**放行终点**）。
 *
 * 与 home.spec 的分工：
 *   · home / components 用 `renderComponent` 绕过 app.vue 的 onShow 守卫（未登录会被
 *     reLaunch 到登录页）；
 *   · 本用例用 `renderPage` 打开登录页 —— 它是守卫的放行终点，正好验证「未登录进登录页
 *     不会被再次重定向」以及表单在真实产物里可渲染。
 *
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
    host: {
      request: [
        {
          url: /\/system\/locale\/message\/zh_CN$/,
          method: 'GET',
          statusCode: 200,
          response: () =>
            JSON.stringify({
              code: WalnutAdminConstAppResponseCode.SUCCESS,
              msg: 'ok',
              data: { 'menu.title': '首页' },
            }),
        },
      ],
    },
  })
})

afterAll(async () => {
  await project?.close()
})

describe('登录页 headless 渲染（weapp-vite/test）', () => {
  it('未登录打开登录页：表单与能力提示渲染，不被守卫再次重定向', async () => {
    const result = await project!.renderPage('/pages/login/index')

    try {
      // PageShell 标题 / 表单标签来自 i18n 的 fallback 文案（语言包 mock 只含 menu.title）。
      expect(result.screen.getByText('账号登录')).toBeDefined()
      expect(result.screen.getByText('用户名')).toBeDefined()
      expect(result.screen.getByText('密码')).toBeDefined()
      // Batch B：微信一键 / 手机号快速验证入口与账号密码表单同页渲染。
      expect(result.screen.getByText('微信一键登录')).toBeDefined()
      expect(result.screen.getByText('手机号快速验证')).toBeDefined()

      const button = await result.screen.findByRole('button', { name: /^登\s*录$/ })
      expect(button.textContent).toContain('登')

      // 能力探测：headless 没有标准 WebAssembly / crypto.getRandomValues。
      expect(result.screen.getByText(/不支持 OPAQUE/)).toBeDefined()
    } finally {
      await result.close()
    }
  })

  it('空表单提交走本地校验（不发请求、不进 OPAQUE）', async () => {
    const result = await project!.renderPage('/pages/login/index')

    try {
      const button = await result.screen.findByRole('button', { name: /^登\s*录$/ })
      await result.user.tap(button)
      await result.screen.refresh()

      expect(result.screen.getByText('请输入用户名和密码。')).toBeDefined()
    } finally {
      await result.close()
    }
  })
})
