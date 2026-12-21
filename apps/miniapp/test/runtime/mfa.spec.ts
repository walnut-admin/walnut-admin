import type { MiniProgramTestProject } from 'weapp-vite/test'
import type { RuntimeSessionSeed } from './runtime-session-seed'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  bodyOf,
  createRuntimeProject,
  createRuntimeTestSession,
  failure,
  success,
  waitFor,
  withRuntimeSession,
} from './harness'
import { createSignHandshakeHostMocks } from './sign-handshake-host-mocks'

/**
 * MFA 页 Wot 事件回归：wevu 把 Wot UI 自定义组件的 `event.detail` 直接作为 handler
 * 参数（`{ value }`），而旧事件对象是 `{ detail: { value } }`。两条路径都必须让输入 /
 * 信任开关更新状态，且提交载荷 `{ code, trusted }` 正确。
 */
const ZH_MESSAGES = {
  'miniapp.mfa.title': '二次验证',
  'miniapp.mfa.subtitle': '当前账号需要完成第二因子验证',
  'miniapp.mfa.totp': '动态验证码',
  'miniapp.mfa.backup': '备用码',
  'miniapp.mfa.verify': '验证',
}

let project: MiniProgramTestProject | undefined
let runtimeSeed: RuntimeSessionSeed | undefined
let verifyBodies: unknown[] = []
let verifyMode: 'success' | 'invalid' = 'success'

async function renderMfaPage() {
  return await withRuntimeSession(
    project!,
    runtimeSeed!,
    () => project!.renderPage('/pages/mfa/index'),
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
        url: /\/auth\/mfa\/status$/,
        method: 'GET',
        statusCode: 200,
        response: () => success([{ type: 'totp', enabled: true }]),
      },
      {
        url: /\/system\/user\/mfa\/totp\/verify$/,
        method: 'POST',
        statusCode: 200,
        response: (options: { data?: unknown }) => {
          verifyBodies.push(bodyOf(options))
          if (verifyMode === 'invalid') {
            return failure(
              WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED,
              'mfa failed',
            )
          }
          return success({
            accessToken: 'rotated-access-token',
            refreshToken: 'rotated-refresh-token',
            sessionKey: 'rotated-session-key',
            clientType: 'miniapp',
          })
        },
      },
    ],
  })
  runtimeSeed = await createRuntimeTestSession({ userName: 'admin' })
})

beforeEach(() => {
  verifyBodies = []
  verifyMode = 'success'
})

afterAll(async () => {
  await project?.close()
})

describe('mfa 页 Wot 事件（weapp-vite/test）', () => {
  it('直接 `{ value }` 输入与布尔信任开关：状态更新并按 `{ code, trusted }` 提交', async () => {
    const result = await renderMfaPage()

    try {
      const verify = await result.screen.findByRole('button', { name: '验证' }, 30_000)

      await result.page.callMethod('handleInput', { value: '123456' })
      await result.page.callMethod('handleTrustChange', { value: true })
      await result.screen.refresh()

      const inputs = result.screen.getAllByAttribute('class', /wd-input__inner/)
      expect(inputs[0]!.getAttribute('value')).toBe('123456')

      await result.user.tap(verify)
      await waitFor(() => verifyBodies.length > 0)

      expect(verifyBodies).toEqual([{ code: '123456', trusted: true }])
    } finally {
      await result.close()
    }
  })

  it('legacy `{ detail: { value } }` 输入与 legacy 布尔开关：状态更新并提交 trusted=true', async () => {
    const result = await renderMfaPage()

    try {
      const verify = await result.screen.findByRole('button', { name: '验证' }, 30_000)

      await result.page.callMethod('handleInput', { detail: { value: '654321' } })
      await result.page.callMethod('handleTrustChange', { detail: { value: true } })
      await result.screen.refresh()

      const inputs = result.screen.getAllByAttribute('class', /wd-input__inner/)
      expect(inputs[0]!.getAttribute('value')).toBe('654321')

      await result.user.tap(verify)
      await waitFor(() => verifyBodies.length > 0)

      expect(verifyBodies).toEqual([{ code: '654321', trusted: true }])
    } finally {
      await result.close()
    }
  })

  it('备用码：输入 legacy 载荷、信任开关强制 false，提交归一化备用码', async () => {
    const result = await renderMfaPage()

    try {
      await result.screen.findByRole('button', { name: '验证' }, 30_000)
      await result.page.callMethod('selectMethod', 'backup')
      await result.screen.refresh()

      await result.page.callMethod('handleInput', { detail: { value: 'abcd-efgh-jklm' } })
      await result.page.callMethod('handleTrustChange', { value: true })
      await result.screen.refresh()

      const inputs = result.screen.getAllByAttribute('class', /wd-input__inner/)
      expect(inputs[0]!.getAttribute('value')).toBe('abcd-efgh-jklm')

      await result.user.tap(result.screen.getByRole('button', { name: '验证' }))
      await waitFor(() => verifyBodies.length > 0)

      expect(verifyBodies).toEqual([{ code: 'ABCDEFGHJKLM', trusted: false }])
    } finally {
      await result.close()
    }
  })

  it('totp 服务端拒绝：提交了直接载荷且回可重试态，不显示成功', async () => {
    verifyMode = 'invalid'
    const result = await renderMfaPage()

    try {
      const verify = await result.screen.findByRole('button', { name: '验证' }, 30_000)
      await result.page.callMethod('handleInput', { value: '123456' })
      await result.screen.refresh()
      await result.user.tap(verify)
      await waitFor(() => verifyBodies.length > 0)
      await result.screen.refresh()

      expect(verifyBodies).toEqual([{ code: '123456', trusted: false }])
      expect(result.screen.queryByText('验证成功，正在返回…')).toBeNull()
    } finally {
      await result.close()
    }
  })
})
