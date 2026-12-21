import type { MiniProgramTestProject } from 'weapp-vite/test'
import type { RuntimeSessionSeed } from './runtime-session-seed'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  createRuntimeProject,
  createRuntimeTestSession,
  success,
  withRuntimeSession,
} from './harness'
import { createSignHandshakeHostMocks } from './sign-handshake-host-mocks'

/**
 * 账号密码页 Wot 事件回归：输入事件既可能收到 wevu 直接传入的 `{ value }`，也可能
 * 是完整事件对象 `{ detail: { value } }`；密码 / 验证码状态与提交按钮可用性都要正确。
 */
const ZH_MESSAGES = {
  'miniapp.password.title': '账号密码',
  'miniapp.password.changeTitle': '修改密码',
  'miniapp.password.setTitle': '设置密码',
  'miniapp.password.currentPassword': '当前密码',
  'miniapp.password.newPassword': '新密码',
  'miniapp.password.code': '验证码',
  'miniapp.password.currentPasswordPlaceholder': '请输入当前密码',
  'miniapp.password.newPasswordPlaceholder': '请输入 8-80 位新密码',
  'miniapp.password.codePlaceholder': '请输入验证码',
  'miniapp.password.changeSubmit': '确认修改',
  'miniapp.password.setSubmit': '确认设置',
}

type PasswordStatusMode = 'change' | 'set'
let statusMode: PasswordStatusMode = 'change'
let project: MiniProgramTestProject | undefined
let runtimeSeed: RuntimeSessionSeed | undefined

async function renderPasswordPage() {
  return await withRuntimeSession(
    project!,
    runtimeSeed!,
    () => project!.renderPage('/pages/password/index'),
    { installRandomValues: true },
  )
}

beforeAll(async () => {
  project = createRuntimeProject({
    request: [
      {
        url: /\/system\/locale\/message\/zh_CN$/,
        method: 'GET',
        statusCode: 200,
        response: () => success(ZH_MESSAGES),
      },
      {
        url: /\/auth\/capabilities$/,
        method: 'GET',
        statusCode: 200,
        response: () =>
          success({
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
          }),
      },
      {
        url: /\/auth\/permissions$/,
        method: 'GET',
        statusCode: 200,
        response: () =>
          success({ permissionMenuTree: [], permissionStrings: [], indexMenuName: null }),
      },
      {
        url: /\/auth\/app\/capabilities$/,
        method: 'GET',
        statusCode: 200,
        response: () =>
          success({
            password: { enabled: false },
            otp: {
              sms: { enabled: false, sendEnabled: false, configured: false },
              email: { enabled: false, sendEnabled: false, configured: false },
            },
            wechat: { enabled: false, legacy: true },
          }),
      },
      {
        url: /\/system\/device\/initial$/,
        method: 'POST',
        statusCode: 200,
        response: () => success({ deviceId: `d1_${'a'.repeat(32)}` }),
      },
      // Round6 起登录后握手 = challenge → initial → aes-key（旧 signKey mock 已删）。
      ...createSignHandshakeHostMocks(),
      {
        url: /\/auth\/opaque\/user\/status$/,
        method: 'GET',
        statusCode: 200,
        response: () =>
          success(
            statusMode === 'change'
              ? { set: true, usable: true, resetRequired: false }
              : { set: false, usable: false, resetRequired: false },
          ),
      },
    ],
  })
  runtimeSeed = await createRuntimeTestSession()
})

beforeEach(() => {
  statusMode = 'change'
})

afterAll(async () => {
  await project?.close()
})

describe('账号密码页 Wot 事件（weapp-vite/test）', () => {
  it('修改模式：直接 `{ value }` 与 legacy `{ detail: { value } }` 都写入当前 / 新密码', async () => {
    statusMode = 'change'
    const result = await renderPasswordPage()

    try {
      const submit = await result.screen.findByRole('button', { name: '确认修改' }, 30_000)

      await result.page.callMethod('handleCurrentPasswordInput', { value: 'old-password-1' })
      await result.page.callMethod('handleNewPasswordInput', {
        detail: { value: 'new-password-1' },
      })
      await result.screen.refresh()

      const inputs = result.screen.getAllByAttribute('class', /wd-input__inner/)
      expect(inputs[0]!.getAttribute('value')).toBe('old-password-1')
      expect(inputs[1]!.getAttribute('value')).toBe('new-password-1')
      expect(submit.getAttribute('class') ?? '').not.toContain('is-disabled')

      // legacy 包装覆盖同一个 handler：直接值写入同样生效。
      await result.page.callMethod('handleCurrentPasswordInput', {
        detail: { value: 'old-password-2' },
      })
      await result.page.callMethod('handleNewPasswordInput', { value: 'new-password-2' })
      await result.screen.refresh()

      const inputsAfter = result.screen.getAllByAttribute('class', /wd-input__inner/)
      expect(inputsAfter.map((input) => input.getAttribute('value'))).toEqual([
        'old-password-2',
        'new-password-2',
      ])
    } finally {
      await result.close()
    }
  })

  it('设置模式：验证码与 legacy 新密码写入后可提交设置', async () => {
    statusMode = 'set'
    const result = await renderPasswordPage()

    try {
      const submit = await result.screen.findByRole('button', { name: '确认设置' }, 30_000)

      await result.page.callMethod('handleCodeInput', { value: '123456' })
      await result.page.callMethod('handleNewPasswordInput', {
        detail: { value: 'new-password-3' },
      })
      await result.screen.refresh()

      const inputs = result.screen.getAllByAttribute('class', /wd-input__inner/)
      expect(inputs.map((input) => input.getAttribute('value'))).toEqual([
        '123456',
        'new-password-3',
      ])
      expect(submit.getAttribute('class') ?? '').not.toContain('is-disabled')
    } finally {
      await result.close()
    }
  })
})
