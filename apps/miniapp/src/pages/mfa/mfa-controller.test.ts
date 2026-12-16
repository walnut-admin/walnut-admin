import type { MfaStatus } from '@/api/mfa'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MiniAppHttpError } from '@/http/http-client'
import { createMfaController } from './mfa-controller'

const STATUS: MfaStatus[] = [{ type: 'totp', enabled: true }]
const ROTATION = { accessToken: 'new-at', refreshToken: 'new-rt' }

const controllers: Array<ReturnType<typeof createMfaController>> = []

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.dispose()
  vi.restoreAllMocks()
})

function setup(
  options: {
    status?: () => Promise<MfaStatus[]>
    verify?: (input: { code: string; trusted: boolean }) => Promise<typeof ROTATION>
    onVerified?: () => void
  } = {},
) {
  const getStatus = vi.fn(options.status ?? (async () => STATUS))
  const verify = vi.fn(options.verify ?? (async () => ROTATION))
  const applySession = vi.fn()
  const controller = createMfaController({
    getStatus,
    verify,
    applySession,
    ...(options.onVerified === undefined ? {} : { onVerified: options.onVerified }),
  })

  controllers.push(controller)
  return { controller, getStatus, verify, applySession }
}

describe('状态加载', () => {
  it('拉取状态后 ready；TOTP 启用 → available', async () => {
    const { controller, getStatus } = setup()

    await controller.load()

    expect(getStatus).toHaveBeenCalledTimes(1)
    expect(controller.statusState.value).toBe('ready')
    expect(controller.available.value).toBe(true)
    expect(controller.error.value).toBe('')
  })

  it('没有 TOTP（或 webauthn-only）→ ready 但 available=false', async () => {
    const { controller } = setup({
      status: async () => [{ type: 'webauthn', enabled: true }],
    })

    await controller.load()

    expect(controller.statusState.value).toBe('ready')
    expect(controller.available.value).toBe(false)
  })

  it('状态接口失败（如当前服务端 40122）→ 可读错误，不假成功', async () => {
    const { controller } = setup({
      status: async () => {
        throw new MiniAppHttpError(40122, 'not allowed')
      },
    })

    await controller.load()

    expect(controller.statusState.value).toBe('failed')
    expect(controller.errorCode.value).toBe('CLIENT_NOT_ALLOWED')
    expect(controller.error.value).toContain('当前端')
    // 40122 是端能力未开放，不是会话终态（axios 层对能力端点放行）。
    expect(controller.sessionEnded.value).toBe(false)
  })
})

describe('验证提交', () => {
  it('格式非法时不发请求', async () => {
    const { controller, verify } = setup()
    await controller.load()

    controller.setCode('12345')
    await controller.submit()

    expect(verify).not.toHaveBeenCalled()
    expect(controller.errorCode.value).toBe('INVALID_FORMAT')
    expect(controller.error.value).not.toBe('')
  })

  it('6 位 TOTP 成功：verify → await applySession → verified → onVerified', async () => {
    const onVerified = vi.fn()
    const { controller, verify, applySession } = setup({ onVerified })
    await controller.load()

    controller.setCode(' 123 456 ')
    await controller.submit()

    expect(verify).toHaveBeenCalledExactlyOnceWith({ code: '123456', trusted: false })
    expect(applySession).toHaveBeenCalledExactlyOnceWith(ROTATION)
    expect(controller.phase.value).toBe('verified')
    expect(onVerified).toHaveBeenCalledTimes(1)
  })

  it('applySession 异步等待存储就绪；拒绝时回可重试态且不显示成功', async () => {
    const onVerified = vi.fn()
    const order: string[] = []
    const controller = createMfaController({
      getStatus: async () => STATUS,
      verify: async () => ROTATION,
      applySession: async () => {
        await Promise.resolve()
        order.push('applied')
      },
      onVerified,
    })
    controllers.push(controller)
    await controller.load()

    controller.setCode('123456')
    await controller.submit()
    expect(order).toEqual(['applied'])
    expect(controller.phase.value).toBe('verified')
    expect(onVerified).toHaveBeenCalledTimes(1)

    const failOnVerified = vi.fn()
    const failing = createMfaController({
      getStatus: async () => STATUS,
      verify: async () => ROTATION,
      applySession: async () => {
        throw new Error('storage vault unavailable')
      },
      onVerified: failOnVerified,
    })
    controllers.push(failing)
    await failing.load()
    failing.setCode('123456')
    await failing.submit()

    expect(failing.phase.value).toBe('idle')
    expect(failing.error.value).not.toBe('')
    expect(failOnVerified).not.toHaveBeenCalled()
  })

  it('备用码模式：归一化后提交（大写、去分隔符）', async () => {
    const { controller, verify } = setup()
    await controller.load()

    controller.setMethod('backup')
    controller.setCode('abcd-efgh-jklm')
    await controller.submit()

    expect(verify).toHaveBeenCalledExactlyOnceWith({
      code: 'ABCDEFGHJKLM',
      trusted: false,
    })
  })

  it('40115 验证失败：回可重试态，保留错误码与文案', async () => {
    const { controller, applySession } = setup({
      verify: async () => {
        throw new MiniAppHttpError(40115, 'mfa failed')
      },
    })
    await controller.load()

    controller.setCode('123456')
    await controller.submit()

    expect(controller.phase.value).toBe('idle')
    expect(controller.errorCode.value).toBe('MFA_VERIFY_FAILED')
    expect(controller.error.value).toContain('验证码')
    expect(applySession).not.toHaveBeenCalled()
  })

  it('40122 当前端未开放：明确文案，但不清会话（页面可继续查看提示）', async () => {
    const { controller } = setup({
      verify: async () => {
        throw new MiniAppHttpError(40122, 'not allowed')
      },
    })
    await controller.load()

    controller.setCode('123456')
    await controller.submit()

    expect(controller.errorCode.value).toBe('CLIENT_NOT_ALLOWED')
    expect(controller.error.value).toContain('当前端')
    expect(controller.sessionEnded.value).toBe(false)
    expect(controller.phase.value).toBe('idle')
  })

  it('切换通道会清空输入与错误', async () => {
    const { controller } = setup()
    await controller.load()

    controller.setCode('12345')
    await controller.submit()
    expect(controller.errorCode.value).toBe('INVALID_FORMAT')

    controller.setMethod('backup')

    expect(controller.method.value).toBe('backup')
    expect(controller.code.value).toBe('')
    expect(controller.error.value).toBe('')
    expect(controller.errorCode.value).toBeNull()
  })

  it('信任此设备默认关闭；TOTP 开启后随 verify 透传 trusted=true', async () => {
    const { controller, verify } = setup()
    await controller.load()

    expect(controller.trusted.value).toBe(false)
    expect(controller.canTrustDevice.value).toBe(true)

    controller.setTrusted(true)
    expect(controller.trusted.value).toBe(true)
    controller.setCode('123456')
    await controller.submit()

    expect(verify).toHaveBeenCalledExactlyOnceWith({ code: '123456', trusted: true })
  })

  it('备用码恢复不支持信任设备：切到备用码清掉 trusted，且 verify 强制 false', async () => {
    const { controller, verify } = setup()
    await controller.load()

    controller.setTrusted(true)
    controller.setMethod('backup')

    expect(controller.canTrustDevice.value).toBe(false)
    expect(controller.trusted.value).toBe(false)
    // 备用码模式下再次尝试开启也被忽略
    controller.setTrusted(true)
    expect(controller.trusted.value).toBe(false)

    controller.setCode('abcd-efgh-jklm')
    await controller.submit()

    expect(verify).toHaveBeenCalledExactlyOnceWith({
      code: 'ABCDEFGHJKLM',
      trusted: false,
    })
  })

  it('切回 TOTP 后信任开关恢复可用但保持默认关闭', async () => {
    const { controller } = setup()
    await controller.load()

    controller.setMethod('backup')
    expect(controller.canTrustDevice.value).toBe(false)
    controller.setMethod('totp')

    expect(controller.canTrustDevice.value).toBe(true)
    expect(controller.trusted.value).toBe(false)
  })
})
