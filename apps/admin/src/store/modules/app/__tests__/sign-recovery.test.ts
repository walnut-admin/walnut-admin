import type { SignRecoveryDeps } from '../sign-recovery'
import { describe, expect, it, vi } from 'vitest'
import {
  resetDeviceIdentityForSignRecovery,
  shouldRecoverBootstrapDeviceIdentity,
  startSignRecovery,
  submitSignRecoveryMfa,
} from '../sign-recovery'

/**
 * R2-B admin 丢钥恢复编排（纯逻辑，不碰 DOM / 网络）：
 * - 有 AT（或 refresh 出的 AT）→ 直接 base reset；40119 → 提示 MFA；40101/40112 → 要求重新登录；
 * - 没有会话 → relogin-required（绝不匿名 reset）；
 * - 内联 MFA 提交 → resetSignKey({method:'mfa', credential})；
 * - 设备身份重置 = resetDeviceIdentity → resetLocalKeyPair。
 */

function makeDeps(overrides: Partial<SignRecoveryDeps> = {}) {
  const calls: string[] = []
  const deps: SignRecoveryDeps = {
    getAccessToken: vi.fn(() => 'at-1'),
    refreshAccessToken: vi.fn(async () => {
      calls.push('refresh')
      return 'at-refreshed'
    }),
    resetSignKey: vi.fn(async (input) => {
      calls.push(`reset:${JSON.stringify(input ?? {})}`)
    }),
    resetDeviceIdentity: vi.fn(async () => {
      calls.push('reset-device')
    }),
    resetLocalKeyPair: vi.fn(async () => {
      calls.push('reset-local-keypair')
    }),
    ...overrides,
  }
  return { deps, calls }
}

describe('r2-B admin 丢钥恢复编排', () => {
  it('有 AT：直接 resetSignKey({}) → reset-done；不 refresh', async () => {
    const { deps } = makeDeps()
    await expect(startSignRecovery(deps)).resolves.toEqual({ kind: 'reset-done' })
    expect(deps.resetSignKey).toHaveBeenCalledWith({})
    expect(deps.refreshAccessToken).not.toHaveBeenCalled()
  })

  it('无 AT：先用 RT refresh 换 AT，再 reset → reset-done', async () => {
    const { deps, calls } = makeDeps({ getAccessToken: () => '' })
    await expect(startSignRecovery(deps)).resolves.toEqual({ kind: 'reset-done' })
    expect(calls).toEqual(['refresh', 'reset:{}'])
  })

  it('无 AT 且 refresh 失败 → relogin-required；不调 reset（绝不匿名 reset）', async () => {
    const { deps } = makeDeps({
      getAccessToken: () => '',
      refreshAccessToken: vi.fn(async () => {
        throw new Error('no refresh token')
      }),
    })
    await expect(startSignRecovery(deps)).resolves.toEqual({ kind: 'relogin-required' })
    expect(deps.resetSignKey).not.toHaveBeenCalled()
  })

  it('reset 返回 40119（缺高敏验证）→ mfa-required + availableMethods（不丢失 meta）', async () => {
    const { deps } = makeDeps({
      resetSignKey: vi.fn(async () => {
        throw Object.assign(new Error('[40119] sensitive verification required'), {
          code: 40119,
          meta: {
            level: 'account_critical',
            operationType: 'identity_manage',
            availableMethods: ['mfa', 'email'],
          },
        })
      }),
    })
    await expect(startSignRecovery(deps)).resolves.toEqual({
      kind: 'mfa-required',
      availableMethods: ['mfa', 'email'],
    })
  })

  it('reset 返回 40101 / 40112 → relogin-required', async () => {
    for (const code of [40101, 40112]) {
      const { deps } = makeDeps({
        resetSignKey: vi.fn(async () => {
          throw Object.assign(new Error('auth error'), { code })
        }),
      })
      await expect(startSignRecovery(deps)).resolves.toEqual({ kind: 'relogin-required' })
    }
  })

  it('reset 其它失败 → failed（带 message，不抛）', async () => {
    const { deps } = makeDeps({
      resetSignKey: vi.fn(async () => {
        throw Object.assign(new Error('boom'), { code: 50000 })
      }),
    })
    await expect(startSignRecovery(deps)).resolves.toEqual({ kind: 'failed', message: 'boom' })
  })

  it('submitSignRecoveryMfa：空验证码不发请求；成功用 method=mfa + credential；错码 → failed', async () => {
    const { deps } = makeDeps()
    await expect(submitSignRecoveryMfa(deps, '   ')).resolves.toEqual({
      kind: 'failed',
      message: '请输入验证码',
    })
    expect(deps.resetSignKey).not.toHaveBeenCalled()

    await expect(submitSignRecoveryMfa(deps, ' 123456 ')).resolves.toEqual({ kind: 'reset-done' })
    expect(deps.resetSignKey).toHaveBeenCalledWith({ method: 'mfa', credential: '123456' })

    const wrong = makeDeps({
      resetSignKey: vi.fn(async () => {
        throw Object.assign(new Error('verification failed'), { code: 40000 })
      }),
    })
    await expect(submitSignRecoveryMfa(wrong.deps, '000000')).resolves.toEqual({
      kind: 'failed',
      message: 'verification failed',
    })
  })

  it('resetDeviceIdentityForSignRecovery：先换设备身份再删本机 keypair（顺序敏感）', async () => {
    const { deps, calls } = makeDeps()
    await resetDeviceIdentityForSignRecovery(deps)
    expect(calls).toEqual(['reset-device', 'reset-local-keypair'])
  })

  it('启动期 sign 自愈判据：只有 40667 / 40605 且存在旧设备状态才重建设备身份', () => {
    for (const code of [40667, 40605]) {
      expect(
        shouldRecoverBootstrapDeviceIdentity(Object.assign(new Error('x'), { code }), true),
      ).toBe(true)
      // 干净首次启动（无旧 deviceId、device-id 步骤未失败）不重建，避免风控真故障时循环。
      expect(
        shouldRecoverBootstrapDeviceIdentity(Object.assign(new Error('x'), { code }), false),
      ).toBe(false)
    }
    for (const code of [40112, 40119, 40000, 50000, 42900]) {
      expect(
        shouldRecoverBootstrapDeviceIdentity(Object.assign(new Error('x'), { code }), true),
      ).toBe(false)
    }
    expect(shouldRecoverBootstrapDeviceIdentity(new Error('no code'), true)).toBe(false)
    expect(shouldRecoverBootstrapDeviceIdentity(null, true)).toBe(false)
  })
})
