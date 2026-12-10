import type { MiniProgramTestProject } from 'weapp-vite/test'
import path from 'node:path'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestArtifact, createTestProject } from 'weapp-vite/test'

/**
 * 组件页交互回归（D18 #1 / D20：Wot UI 是 uni-app 方言组件，事件值在 `event.detail`）。
 *
 * 背景：wevu 的 `v-model` 编译产物是「把 detail 赋给绑定值」，而 Wot UI 的自定义组件
 * 不会把值直接放在事件对象上 —— wd-switch 的 `change` 是 `{ value }`，wd-input 的
 * `input` 是原生 input 的 detail（含 value）。页面改用 `useBindModel` + 显式 parser
 * 适配 detail 后，这里用真实编译产物 + headless 模拟器点击 / 输入，断言状态回写。
 *
 * 用 `renderComponent` 而不是 `renderPage`：页面挂到内存宿主页上，不触发 app.vue 的
 * 登录守卫（并行批次的 auth 功能），本用例只关心组件页自身的交互。
 */
const APP_ROOT = path.resolve(import.meta.dirname, '..', '..')

let project: MiniProgramTestProject | undefined

beforeAll(async () => {
  const artifact = await buildTestArtifact({
    cwd: APP_ROOT,
    configFile: 'weapp-vite.config.ts',
  })
  // app.vue 的 onLaunch 会拉一次语言包（i18n 基础，并行批次加入）；组件页本身不发请求。
  // 与 home.spec 同一口径 mock 该契约路由，保持本用例只验证组件交互。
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
              data: { 'components.title': '组件' },
            }),
        },
      ],
    },
  })
})

afterAll(async () => {
  await project?.close()
})

describe('组件页交互（weapp-vite/test）', () => {
  it('wd-switch 点击后翻转，change 事件把 detail.value 写回页面状态', async () => {
    const result = await project!.renderComponent('/pages/components/index')

    try {
      expect(result.screen.getByText('当前：开')).toBeDefined()

      // 点击 Wot UI 内部的 switch 视图（自定义组件根节点只挂 bindchange，tap 绑在内层 view）。
      const switchView = result.screen.getByAttribute('class', /^wd-switch(\s|$)/)
      await result.user.tap(switchView)
      await result.screen.refresh()

      expect(result.screen.getByText('当前：关')).toBeDefined()
    } finally {
      await result.close()
    }
  })
})
