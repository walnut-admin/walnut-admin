import type { MiniProgramTestProject } from 'weapp-vite/test'
import type { SeedableRuntimeSession } from './runtime-session-seed'
import path from 'node:path'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildTestArtifact, createTestProject } from 'weapp-vite/test'
import { createRuntimeSessionSeed, seedRuntimeSession } from './runtime-session-seed'
import {
  createSignHandshakeHostMocks,
  installRuntimeWxRandomValues,
} from './sign-handshake-host-mocks'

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
let artifact: Awaited<ReturnType<typeof buildTestArtifact>> | undefined

interface SessionLike extends SeedableRuntimeSession {
  callWxMethod: (name: string, ...args: unknown[]) => unknown
}

/**
 * 以真实页面（renderPage）渲染「我的」：先种一个已登录会话（与 home.spec 同口径覆盖
 * 会话原型 reLaunch），再切回原实现，避免守卫把页面重定向到登录页。
 */
async function renderProfilePage(target: MiniProgramTestProject = project!) {
  const probe = await target.renderPage('/pages/about/index')
  const session = (probe.page as unknown as { session: SessionLike }).session
  const proto = Object.getPrototypeOf(session) as {
    reLaunch: (this: SessionLike, route: string) => unknown
  }
  const original = proto.reLaunch
  const runtimeSeed = await createRuntimeSessionSeed(
    JSON.stringify({
      accessToken: 'test-access-token',
      sessionKey: 'test-session-key',
      userName: 'tester',
    }),
  )
  proto.reLaunch = function (this: SessionLike, route: string) {
    seedRuntimeSession(this, runtimeSeed)
    installRuntimeWxRandomValues(this)
    return original.call(this, route)
  }
  await probe.close()
  try {
    return await target.renderPage('/pages/profile/index')
  } finally {
    proto.reLaunch = original
  }
}

type ProfileGetMode = 'default' | 'age' | 'fail'
let profileGetMode: ProfileGetMode = 'default'
let profileGetCalls = 0
const profilePutBodies: unknown[] = []

const BASE_PROFILE = {
  id: 'user-1',
  userName: 'tester',
  nickName: 'Tester',
  description: '',
  age: null,
}

const AGE_PROFILE = {
  id: 'user-1',
  userName: 'tester',
  nickName: 'Tester',
  description: 'hello',
  age: 28,
}

function profileSuccess(data: unknown) {
  return JSON.stringify({
    code: WalnutAdminConstAppResponseCode.SUCCESS,
    msg: 'ok',
    data,
  })
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function profileHostMocks(profileGetDelay = 0) {
  return [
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
      url: /\/auth\/app\/capabilities$/,
      method: 'GET',
      statusCode: 200,
      response: () =>
        JSON.stringify({
          code: WalnutAdminConstAppResponseCode.SUCCESS,
          msg: 'ok',
          data: {
            password: { enabled: false },
            otp: {
              sms: { enabled: false, sendEnabled: false, configured: false },
              email: { enabled: false, sendEnabled: false, configured: false },
            },
            wechat: { enabled: false, legacy: true },
          },
        }),
    },
    {
      url: /\/auth\/permissions$/,
      method: 'GET',
      statusCode: 200,
      response: () =>
        profileSuccess({
          permissionMenuTree: [],
          permissionStrings: [],
          indexMenuName: null,
        }),
    },
    {
      url: /\/system\/device\/initial$/,
      method: 'POST',
      statusCode: 200,
      response: () => profileSuccess({ deviceId: `d1_${'a'.repeat(32)}` }),
    },
    // Round6 起登录后握手 = challenge → initial → aes-key（旧 signKey mock 已删）。
    ...createSignHandshakeHostMocks(),
    {
      // 个人资料表单在 onShow 读取 GET /system/user/me/profile（app realm 自助）。
      url: /\/system\/user\/me\/profile$/,
      method: 'GET',
      statusCode: 200,
      delay: profileGetDelay,
      response: () => {
        profileGetCalls += 1
        if (profileGetMode === 'fail') {
          return JSON.stringify({
            code: WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR,
            msg: 'load failed',
            data: null,
          })
        }
        return profileSuccess(profileGetMode === 'age' ? AGE_PROFILE : BASE_PROFILE)
      },
    },
    {
      url: /\/system\/user\/me\/profile$/,
      method: 'PUT',
      statusCode: 200,
      response: (options: { data?: unknown }) => {
        // axios 的 transformRequest 已把 body 序列化成 JSON 文本，模拟器把原始 data 交回 mock。
        const raw = options.data
        const data = (typeof raw === 'string' ? JSON.parse(raw) : raw) as
          | { nickName?: string | null; description?: string; age?: number | null }
          | undefined
        profilePutBodies.push(data)
        return profileSuccess({
          id: 'user-1',
          userName: 'tester',
          nickName: data?.nickName ?? null,
          description: data?.description ?? '',
          age: data?.age ?? null,
        })
      },
    },
  ]
}

beforeAll(async () => {
  artifact = await buildTestArtifact({
    cwd: APP_ROOT,
    configFile: 'weapp-vite.config.ts',
  })

  project = createTestProject({
    artifact,
    host: {
      request: profileHostMocks(),
    },
  })
})

beforeEach(() => {
  profileGetMode = 'default'
  profileGetCalls = 0
  profilePutBodies.length = 0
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

  it('年龄渲染：已保存的 age 回填到输入框，占位符提示 1-150', async () => {
    profileGetMode = 'age'
    const result = await project!.renderComponent('/pages/profile/index')

    try {
      // 等 GET profile 回填：原生 input 的 value 属性出现已保存年龄。
      await result.screen.findByAttribute('value', '28', 30_000)
      const inputs = result.screen.getAllByAttribute('class', /wd-input__inner/)
      expect(inputs).toHaveLength(3)
      expect(inputs[0]!.getAttribute('value')).toBe('Tester')
      expect(inputs[2]!.getAttribute('value')).toBe('28')
      expect(inputs[2]!.getAttribute('placeholder')).toContain('1-150')
    } finally {
      await result.close()
    }
  })

  it('保存资料：编辑昵称 / 简介 / 年龄后 PUT 载荷 trim + age 数值化', async () => {
    profileGetMode = 'age'
    const result = await renderProfilePage()

    try {
      await result.screen.findByAttribute('value', '28', 30_000)
      // Wot UI 自定义组件在 headless 下通过页面 handler 驱动（事件 detail 直接作参数）。
      await result.page.callMethod('handleNickNameInput', { value: '  Alicia  ' })
      await result.page.callMethod('handleBioInput', { value: '  new bio  ' })
      await result.page.callMethod('handleAgeInput', { value: '30' })
      await result.screen.refresh()

      const save = result.screen.getByRole('button', { name: '保存资料' })
      expect(save.getAttribute('class') ?? '').not.toContain('is-disabled')
      await result.user.tap(save)

      expect(await result.screen.findByText('个人资料已更新')).toBeDefined()
      expect(profilePutBodies).toEqual([{ nickName: 'Alicia', description: 'new bio', age: 30 }])
    } finally {
      await result.close()
    }
  })

  it('年龄校验：越界值不提交并提示 1-150 范围', async () => {
    profileGetMode = 'age'
    const result = await renderProfilePage()

    try {
      await result.screen.findByAttribute('value', '28', 30_000)
      await result.page.callMethod('handleAgeInput', { value: '999' })
      await result.screen.refresh()

      const save = result.screen.getByRole('button', { name: '保存资料' })
      expect(save.getAttribute('class') ?? '').not.toContain('is-disabled')
      await result.user.tap(save)

      expect(await result.screen.findByText(/年龄需为 1-150/)).toBeDefined()
      expect(profilePutBodies).toHaveLength(0)
    } finally {
      await result.close()
    }
  })

  it('加载失败：保存按钮禁用并显示重新加载，点击保存不会 PUT 覆盖后端资料', async () => {
    profileGetMode = 'fail'
    const result = await project!.renderComponent('/pages/profile/index')

    try {
      expect(await result.screen.findByText('加载个人资料失败，请稍后重试。')).toBeDefined()
      expect(result.screen.getByText('重新加载')).toBeDefined()

      const save = result.screen.getByRole('button', { name: '保存资料' })
      expect(save.getAttribute('class') ?? '').toContain('is-disabled')
      await result.user.tap(save)
      await result.screen.refresh()

      expect(profilePutBodies).toHaveLength(0)
      expect(result.screen.getByText('加载个人资料失败，请稍后重试。')).toBeDefined()
    } finally {
      await result.close()
    }
  })

  it('主题开关：兼容 wevu 直接布尔载荷与 legacy 事件包装', async () => {
    const result = await renderProfilePage()

    try {
      await result.page.callMethod('handleThemeChange', { value: true })
      await result.screen.refresh()
      expect(result.screen.getByAttribute('class', /wot-theme-dark/)).toBeDefined()

      await result.page.callMethod('handleThemeChange', { detail: { value: false } })
      await result.screen.refresh()
      expect(result.screen.getByAttribute('class', /wot-theme-light/)).toBeDefined()
    } finally {
      await result.close()
    }
  })

  it('onShow 遇到未保存草稿：跳过重载，不覆盖输入（含 legacy 事件包装）', async () => {
    profileGetMode = 'age'
    const result = await renderProfilePage()

    try {
      await result.screen.findByAttribute('value', '28', 30_000)
      // 首次加载可能因握手期间的二次 onShow 触发 1~2 次 GET（loadProfile 有在途保护，结果一致）；
      // 关键不变量：草稿存在后手动 onShow 不得再触发任何 GET。
      const loadsAfterInitial = profileGetCalls
      expect(loadsAfterInitial).toBeGreaterThanOrEqual(1)

      // legacy 完整事件对象形态也能写入草稿；随后 onShow 不应触发后台重载。
      await result.page.callMethod('handleNickNameInput', {
        detail: { value: 'Draft Name' },
      })
      await result.screen.refresh()
      const saveBeforeShow = result.screen.getByRole('button', { name: '保存资料' })
      expect(saveBeforeShow.getAttribute('class') ?? '').not.toContain('is-disabled')

      await result.page.callMethod('onShow')
      await result.page.waitFor(50)
      await result.screen.refresh()

      expect(profileGetCalls).toBe(loadsAfterInitial)
      const inputs = result.screen.getAllByAttribute('class', /wd-input__inner/)
      expect(inputs[0]!.getAttribute('value')).toBe('Draft Name')
      expect(inputs[2]!.getAttribute('value')).toBe('28')
      expect(
        result.screen.getByRole('button', { name: '保存资料' }).getAttribute('class') ?? '',
      ).not.toContain('is-disabled')
    } finally {
      await result.close()
    }
  })

  it('加载中禁用输入；在途响应不覆盖期间编辑的草稿', async () => {
    profileGetMode = 'age'
    const delayedProject = createTestProject({
      artifact: artifact!,
      host: { request: profileHostMocks(400) },
    })

    try {
      const result = await renderProfilePage(delayedProject)

      try {
        // 初次加载在途：表单处于 loading 提示与禁用态。
        expect(await result.screen.findByText('加载中…')).toBeDefined()
        await waitFor(() => profileGetCalls === 1)
        await result.screen.refresh()
        const loadingInputs = result.screen.getAllByAttribute('class', /wd-input__inner/)
        expect(loadingInputs).toHaveLength(3)
        for (const input of loadingInputs) {
          expect(input.getAttribute('disabled')).toBeDefined()
        }

        // 等初次加载回填完成。
        await result.screen.findByAttribute('value', '28', 30_000)
        expect(result.screen.queryByText('加载中…')).toBeNull()

        // 干净状态下 onShow 触发后台重载（加载中同样禁用输入）。
        await result.page.callMethod('onShow')
        await waitFor(() => profileGetCalls === 2)
        expect(await result.screen.findByText('加载中…')).toBeDefined()
        await result.screen.refresh()
        const refreshingInputs = result.screen.getAllByAttribute('class', /wd-input__inner/)
        for (const input of refreshingInputs) {
          expect(input.getAttribute('disabled')).toBeDefined()
        }

        // 重载在途时产生编辑：迟到的服务端响应不能把年龄覆盖回 28。
        await result.page.callMethod('handleAgeInput', { value: '77' })
        await result.page.waitFor(500)
        await result.screen.refresh()

        const inputsAfter = result.screen.getAllByAttribute('class', /wd-input__inner/)
        expect(inputsAfter[2]!.getAttribute('value')).toBe('77')
        expect(result.screen.queryByText('加载中…')).toBeNull()
        expect(
          result.screen.getByRole('button', { name: '保存资料' }).getAttribute('class') ?? '',
        ).not.toContain('is-disabled')
      } finally {
        await result.close()
      }
    } finally {
      await delayedProject.close()
    }
  })
})
