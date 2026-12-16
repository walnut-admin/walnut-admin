import type { PasswordControllerDeps } from './password-controller'
import { describe, expect, it, vi } from 'vitest'
import { MiniAppOpaqueError } from '@/api/opaque'
import { createPasswordController } from './password-controller'

function setup(overrides: Partial<PasswordControllerDeps> = {}) {
  const onDone = vi.fn()
  const deps: PasswordControllerDeps = {
    getStatus: vi.fn(async () => ({ set: true, usable: true, resetRequired: false })),
    changePassword: vi.fn(async () => true),
    sendReauthOtp: vi.fn(async () => true),
    verifyReauthOtp: vi.fn(async () => ({ reauthToken: 'ticket-1', expiresIn: 300 })),
    setPasswordWithTicket: vi.fn(async () => true),
    onDone,
    ...overrides,
  }
  return { deps, onDone, controller: createPasswordController(deps) }
}

describe('password-controller · 状态加载与模式', () => {
  it('usable=true → change 模式；可提交修改', async () => {
    const { controller } = setup()
    await controller.load()

    expect(controller.statusState.value).toBe('ready')
    expect(controller.mode.value).toBe('change')
    expect(controller.canSubmitChange.value).toBe(false)

    controller.setCurrentPassword('old-password')
    controller.setNewPassword('new-password-1')
    expect(controller.canSubmitChange.value).toBe(true)
  })

  it('resetRequired / set=false → set 模式（OTP 取票后设置）', async () => {
    const { controller } = setup({
      getStatus: async () => ({ set: true, usable: false, resetRequired: true }),
    })
    await controller.load()
    expect(controller.mode.value).toBe('set')
    expect(controller.canSendOtp.value).toBe(true)
    expect(controller.canSubmitSet.value).toBe(false)
  })

  it('status 加载失败 → failed + 错误码', async () => {
    const { controller } = setup({
      getStatus: async () => {
        throw new MiniAppOpaqueError('CHANNEL_DISABLED', 'closed')
      },
    })
    await controller.load()
    expect(controller.statusState.value).toBe('failed')
    expect(controller.errorCode.value).toBe('CHANNEL_DISABLED')
  })
})

describe('password-controller · 修改密码', () => {
  it('提交成功：调用 changePassword → done + onDone', async () => {
    const { controller, deps, onDone } = setup()
    await controller.load()
    controller.setCurrentPassword('old-password')
    controller.setNewPassword('new-password-1')

    await expect(controller.submitChange()).resolves.toBe(true)
    expect(deps.changePassword).toHaveBeenCalledWith({
      currentPassword: 'old-password',
      newPassword: 'new-password-1',
    })
    expect(controller.phase.value).toBe('done')
    expect(onDone).toHaveBeenCalledOnce()
  })

  it('本地前置不满足不发请求；服务端错误映射并保留可重试', async () => {
    const { controller, deps } = setup({
      changePassword: vi.fn(async () => {
        throw new MiniAppOpaqueError('INVALID_CREDENTIALS', 'bad')
      }),
    })
    await controller.load()

    await expect(controller.submitChange()).resolves.toBe(false)
    expect(deps.changePassword).not.toHaveBeenCalled()

    controller.setCurrentPassword('wrong-old')
    controller.setNewPassword('new-password-1')
    await expect(controller.submitChange()).resolves.toBe(false)
    expect(controller.errorCode.value).toBe('INVALID_CREDENTIALS')
    expect(controller.phase.value).toBe('idle')
  })
})

describe('password-controller · OTP 取票设置口令', () => {
  it('发送验证码 + 校验换票 → 设置口令成功', async () => {
    const { controller, deps, onDone } = setup({
      getStatus: async () => ({ set: false, usable: false, resetRequired: false }),
    })
    await controller.load()

    await expect(controller.sendOtp()).resolves.toBe(true)
    expect(deps.sendReauthOtp).toHaveBeenCalledWith('email')
    expect(controller.otpMessage.value).toBe('sent')

    controller.setChannel('sms')
    expect(controller.verifyCode.value).toBe('')
    controller.setVerifyCode('123456')
    controller.setNewPassword('new-password-2')
    await expect(controller.submitSet()).resolves.toBe(true)

    expect(deps.verifyReauthOtp).toHaveBeenCalledWith('sms', '123456')
    expect(deps.setPasswordWithTicket).toHaveBeenCalledWith({
      newPassword: 'new-password-2',
      reauthToken: 'ticket-1',
    })
    expect(controller.phase.value).toBe('done')
    expect(onDone).toHaveBeenCalledOnce()
  })

  it('验证码错误 / 设置失败：映射错误且不重复消费已验证票据路径', async () => {
    const { controller, deps } = setup({
      getStatus: async () => ({ set: false, usable: false, resetRequired: false }),
      verifyReauthOtp: vi.fn(async () => {
        throw new MiniAppOpaqueError('INVALID_VERIFY_CODE', 'bad code')
      }),
    })
    await controller.load()
    controller.setVerifyCode('000000')
    controller.setNewPassword('new-password-3')

    await expect(controller.submitSet()).resolves.toBe(false)
    expect(controller.errorCode.value).toBe('INVALID_VERIFY_CODE')
    expect(deps.setPasswordWithTicket).not.toHaveBeenCalled()
  })

  it('发送失败（限流）→ 映射错误且不写已发送', async () => {
    const { controller } = setup({
      getStatus: async () => ({ set: false, usable: false, resetRequired: false }),
      sendReauthOtp: vi.fn(async () => {
        throw new MiniAppOpaqueError('RATE_LIMITED', 'slow')
      }),
    })
    await controller.load()
    await expect(controller.sendOtp()).resolves.toBe(false)
    expect(controller.errorCode.value).toBe('RATE_LIMITED')
    expect(controller.otpMessage.value).toBe('')
  })
})
