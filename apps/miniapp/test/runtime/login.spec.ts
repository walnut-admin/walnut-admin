import type { MiniProgramTestProject } from 'weapp-vite/test'
import { Buffer } from 'node:buffer'
import path from 'node:path'
import { WalnutAdminConstAppResponseCode, WalnutAdminConstAppTokenKey } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestArtifact, createTestProject } from 'weapp-vite/test'

/**
 * 登录页 headless 渲染（登录守卫的放行终点）。
 * 验证真实产物里 OTP 卡片、微信开关、统一能力驱动的密码模式展示，以及未登录不被再次重定向。
 */
const APP_ROOT = path.resolve(import.meta.dirname, '..', '..')

const CAPABILITIES_RESPONSE = {
  code: WalnutAdminConstAppResponseCode.SUCCESS,
  msg: 'ok',
  data: {
    password: { enabled: false },
    otp: {
      sms: { enabled: true, sendEnabled: true, configured: true },
      email: { enabled: true, sendEnabled: true, configured: true },
    },
    wechat: { enabled: false, legacy: true },
  },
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
let otpVerifyCalls = 0
let signoutCalls = 0

function setupRequiredAccessToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      userName: 'admin',
      userId: 'u1',
      realm: 'admin',
      mfaSetup: false,
      mfaSetupRequired: true,
    }),
  ).toString('base64url')
  return `header.${payload}.signature`
}

interface SessionLike {
  callWxMethod: (name: string, ...args: unknown[]) => unknown
}

beforeAll(async () => {
  const artifact = await buildTestArtifact({
    cwd: APP_ROOT,
    configFile: 'weapp-vite.config.ts',
  })

  project = createTestProject({
    artifact,
    host: {
      modal: { confirm: true },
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
        {
          url: /\/system\/device\/initial$/,
          method: 'POST',
          statusCode: 200,
          response: () =>
            JSON.stringify({
              code: WalnutAdminConstAppResponseCode.SUCCESS,
              msg: 'ok',
              data: { deviceId: `d1_${'a'.repeat(32)}` },
            }),
        },
        {
          url: /\/auth\/app\/capabilities$/,
          method: 'GET',
          statusCode: 200,
          response: () => JSON.stringify(CAPABILITIES_RESPONSE),
        },
        {
          url: /\/auth\/capabilities$/,
          method: 'GET',
          statusCode: 200,
          response: () => JSON.stringify(AUTH_CAPABILITIES_RESPONSE),
        },
        {
          url: /\/auth\/permissions$/,
          method: 'GET',
          statusCode: 200,
          response: () =>
            JSON.stringify({
              code: WalnutAdminConstAppResponseCode.SUCCESS,
              msg: 'ok',
              data: { permissionMenuTree: [], permissionStrings: [], indexMenuName: null },
            }),
        },
        {
          url: /\/security\/sign\/miniapp\/key$/,
          method: 'POST',
          statusCode: 200,
          response: () =>
            JSON.stringify({
              code: WalnutAdminConstAppResponseCode.SUCCESS,
              msg: 'ok',
              data: {
                signKey: 'k'.repeat(64),
                signKeyId: 'test-sign-key-id',
                expiresAt: Date.now() + 3_600_000,
              },
            }),
        },
        {
          url: /\/auth\/otp\/verify$/,
          method: 'POST',
          statusCode: 200,
          response: () => {
            otpVerifyCalls += 1
            return JSON.stringify({
              code: WalnutAdminConstAppResponseCode.SUCCESS,
              msg: 'ok',
              data: {
                accessToken: setupRequiredAccessToken(),
                refreshToken: 'rt-setup-required',
                sessionKey: 'sk-setup-required',
                clientType: 'miniapp',
              },
            })
          },
        },
        {
          url: /\/auth\/signout$/,
          method: 'POST',
          statusCode: 200,
          response: () => {
            signoutCalls += 1
            return JSON.stringify({
              code: WalnutAdminConstAppResponseCode.SUCCESS,
              msg: 'ok',
              data: true,
            })
          },
        },
      ],
    },
  })
})

afterAll(async () => {
  await project?.close()
})

describe('登录页 headless 渲染（weapp-vite/test）', () => {
  it('未登录打开登录页：OTP 双 tab 与协议勾选渲染，不被守卫再次重定向', async () => {
    const result = await project!.renderPage('/pages/login/index')

    try {
      // PageShell 标题 / 表单标签来自 i18n 的 fallback 文案（语言包 mock 只含 menu.title）。
      // 「验证码登录」同时是页面标题与卡片小标题，出现多次。
      expect(result.screen.getAllByText('验证码登录').length).toBeGreaterThan(0)
      expect(result.screen.getByText('使用手机号或邮箱验证码登录')).toBeDefined()
      expect(result.screen.getByText('手机验证码')).toBeDefined()
      expect(result.screen.getByText('邮箱验证码')).toBeDefined()
      expect(result.screen.getByText('手机号')).toBeDefined()
      expect(result.screen.getByText('验证码')).toBeDefined()
      expect(result.screen.getByText('获取验证码')).toBeDefined()
      expect(result.screen.getByText('我已阅读并同意《用户协议》与《隐私政策》')).toBeDefined()
      // K7c 起管理员可在 miniapp 用 OTP + MFA 登录，不再提示去 admin 端。
      expect(() => result.screen.getByText('管理端账号请使用 admin 端登录。')).toThrow()

      const button = await result.screen.findByRole('button', { name: /^登\s*录$/ })
      expect(button.textContent).toContain('登')
    } finally {
      await result.close()
    }
  })

  it('密码模式按统一能力展示；仍不渲染手机号快速验证', async () => {
    const result = await project!.renderPage('/pages/login/index')

    try {
      // 统一能力 carrier.opaqueClient=true + channels.opaque.enabled=true ⇒ 显示密码登录 tab。
      expect(await result.screen.findByText('密码登录')).toBeDefined()
      expect(result.screen.getAllByText('密码登录').length).toBeGreaterThan(0)
      expect(() => result.screen.getByText('微信一键登录')).toThrow()
      expect(() => result.screen.getByText('手机号快速验证')).toThrow()

      // `<button open-type="getPhoneNumber">` 必须彻底消失（不是隐藏）。
      const openTypeValues = result.screen
        .getAllByAttribute('open-type')
        .map((node) => node.getAttribute('open-type'))
      expect(openTypeValues).not.toContain('getPhoneNumber')
    } finally {
      await result.close()
    }
  })

  it('切到密码登录 tab 后渲染账号 / 密码输入框', async () => {
    const result = await project!.renderPage('/pages/login/index')

    try {
      const modeTab = await result.screen.findByText('密码登录')
      await result.user.tap(modeTab)
      await result.screen.refresh()

      expect(result.screen.getByText('账号 / 邮箱 / 手机号')).toBeDefined()
      const placeholders = result.screen
        .getAllByAttribute('placeholder')
        .map((node) => node.getAttribute('placeholder'))
      expect(placeholders).toContain('请输入账号、邮箱或手机号')
      expect(placeholders).toContain('请输入密码')
    } finally {
      await result.close()
    }
  })

  it('手机 / 邮箱 tab 切换后输入框占位符随通道变化', async () => {
    const result = await project!.renderPage('/pages/login/index')

    try {
      const emailTab = result.screen.getByText('邮箱验证码')
      await result.user.tap(emailTab)
      await result.screen.refresh()

      const placeholders = result.screen
        .getAllByAttribute('placeholder')
        .map((node) => node.getAttribute('placeholder'))

      expect(placeholders).toContain('请输入邮箱')
      expect(placeholders).toContain('请输入验证码')
    } finally {
      await result.close()
    }
  })

  it('策略要求 MFA 首绑：撤销会话、清本地 AT/RT 并留在登录页提示（不 reLaunch 首页）', async () => {
    otpVerifyCalls = 0
    signoutCalls = 0
    const result = await project!.renderPage('/pages/login/index')

    try {
      await result.screen.findByText('手机验证码')
      const inputs = result.screen.getAllByAttribute('class', /wd-input__inner/)
      expect(inputs).toHaveLength(2)

      // Wot UI 自定义组件在 headless 下通过页面 handler 驱动（事件 detail 直接作参数）。
      await result.page.callMethod('handleIdentifierInput', { value: '13800138000' })
      await result.page.callMethod('handleCodeInput', { value: '123456' })
      await result.user.tap(result.screen.getByAttribute('class', /login__agreement-row/))
      await result.screen.refresh()

      await result.user.tap(result.screen.getByRole('button', { name: /^登\s*录$/ }))

      expect(await result.screen.findByText(/当前账号需要完成 MFA 绑定/)).toBeDefined()
      expect(result.screen.getByText(/请先在 Web \/ App 的账号中心完成 MFA 绑定/)).toBeDefined()
      expect(otpVerifyCalls).toBe(1)
      expect(signoutCalls).toBe(1)

      // 仍停留在登录页（未被旧实现 reLaunch 到首页）。
      expect(result.screen.getAllByText('验证码登录').length).toBeGreaterThan(0)

      const session = (result.page as unknown as { session: SessionLike }).session
      expect(session.callWxMethod('getStorageSync', WalnutAdminConstAppTokenKey.ACCESS)).toBeFalsy()
      expect(
        session.callWxMethod('getStorageSync', WalnutAdminConstAppTokenKey.REFRESH),
      ).toBeFalsy()
    } finally {
      await result.close()
    }
  })
})
