import type { MiniProgramTestProject } from 'weapp-vite/test'
import path from 'node:path'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestArtifact, createTestProject } from 'weapp-vite/test'

/**
 * 「我的」页偏好设置回归：语言切换（运行期语言包）与亮/暗切换（wot-theme-* class）。
 *
 * 用 `renderComponent` 绕过 app.vue 的登录守卫（未登录会被 reLaunch 登录页）；页面本身
 * 仍然消费真实产物 + 真实 i18n / theme 模块。语言包 mock 只覆盖本页用到的 key，缺 key
 * 走 `t()` 的 fallback 分支（与线上行为一致）。
 */
const APP_ROOT = path.resolve(import.meta.dirname, '..', '..')

const ZH_MESSAGES = {
  'sys.menu.account': '个人中心',
  'app.user.center.preference': '偏好设置',
  'app.base.language': '语言',
  'app.base.dark': '暗黑模式',
  'app.user.signout': '退出登录',
}

const EN_MESSAGES = {
  'sys.menu.account': 'Personal Center',
  'app.user.center.preference': 'Preference',
  'app.base.language': 'Language',
  'app.base.dark': 'Dark Mode',
  'app.user.signout': 'Sign Out',
}

function localeResponse(data: Record<string, string>) {
  return JSON.stringify({
    code: WalnutAdminConstAppResponseCode.SUCCESS,
    msg: 'ok',
    data,
  })
}

const AUTH_CAPABILITIES_RESPONSE = {
  code: WalnutAdminConstAppResponseCode.SUCCESS,
  msg: 'ok',
  data: {
    carrier: {
      clientType: 'miniapp',
      refreshToken: 'body',
      capSolver: 'cap-wx',
      sign: 'session',
      mfaFactorUi: false,
      qrConfirmUi: true,
      opaqueClient: true,
    },
    channels: {
      otp: {
        sms: { enabled: true, sendEnabled: true, configured: true },
        email: { enabled: true, sendEnabled: true, configured: true },
      },
      opaque: { enabled: true },
      qr: { enabled: true },
      oauth: { enabled: false, providers: {} },
      wechat: { enabled: false, legacy: true },
    },
    registration: { allowed: false, targetRealm: null, allowedRealms: [] },
  },
}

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
          response: () => localeResponse(ZH_MESSAGES),
        },
        {
          url: /\/system\/locale\/message\/en_US$/,
          method: 'GET',
          statusCode: 200,
          response: () => localeResponse(EN_MESSAGES),
        },
        {
          url: /\/auth\/capabilities$/,
          method: 'GET',
          statusCode: 200,
          response: () => JSON.stringify(AUTH_CAPABILITIES_RESPONSE),
        },
        {
          // 个人资料表单在 onShow 读取 GET /system/user/me/profile（app realm 自助）。
          url: /\/system\/user\/me\/profile$/,
          method: 'GET',
          statusCode: 200,
          response: () =>
            JSON.stringify({
              code: WalnutAdminConstAppResponseCode.SUCCESS,
              msg: 'ok',
              data: {
                id: 'user-1',
                userName: 'tester',
                nickName: 'Tester',
                description: '',
                age: null,
              },
            }),
        },
      ],
    },
  })
})

afterAll(async () => {
  await project?.close()
})

describe('我的页偏好设置（weapp-vite/test）', () => {
  it('切到 English 后页面文案随语言包更新', async () => {
    const result = await project!.renderComponent('/pages/profile/index')

    try {
      // 启动时 app.vue 的 initI18n 拉 zh_CN；本页 fallback 也是中文，初始断言稳定。
      expect(result.screen.getByText('偏好设置')).toBeDefined()

      const english = await result.screen.findByRole('button', { name: 'English' })
      await result.user.tap(english)

      // setLocale 异步拉 en_US 并更新 messages ref；等文案出现即证明整条链路通了。
      const preference = await result.screen.findByText('Preference')
      expect(preference.textContent.trim()).toBe('Preference')
      // 「语言」同时出现在偏好行与共享契约 cell，允许两个节点。
      expect(result.screen.getAllByText('Language').length).toBeGreaterThan(0)
    } finally {
      await result.close()
    }
  })

  it('暗黑开关翻转后 PageShell 根节点换成 wot-theme-dark', async () => {
    const result = await project!.renderComponent('/pages/profile/index')

    try {
      // 初始为跟随系统；headless 没有系统主题时解析为 light。
      expect(result.screen.getByAttribute('class', /wot-theme-light/)).toBeDefined()

      // 与 components.spec 同口径：点 wd-switch 的内层 class 节点。
      const switchView = result.screen.getByAttribute('class', /^wd-switch(\s|$)/)
      await result.user.tap(switchView)
      await result.screen.refresh()

      expect(result.screen.getByAttribute('class', /wot-theme-dark/)).toBeDefined()
    } finally {
      await result.close()
    }
  })
})
