import type { QrScanCaptureResult, QrScanner } from './scanner'
import type { QrApi, QrScanResponse } from '@/api/qr'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MiniAppHttpError } from '@/http/http-client'
import {
  createQrScanController,
  QR_SCAN_DEFAULT_DECISION,
  sanitizeQrScanResponse,
} from './scan-controller'

const TICKET = 't'.repeat(43)
const PAYLOAD = `walnut-admin://auth/qr#t=${TICKET}`
const T0 = 1_760_000_000_000

const BASE_SCAN: QrScanResponse = {
  state: 'ATTACHED',
  version: 3,
  matchCode: '123456',
  origin: 'https://admin.example.com',
  uaLabel: 'Chrome 142 / Windows',
  region: '上海',
  createdAt: T0,
  expiresAt: T0 + 120_000,
  account: { userNameMasked: 'a***n' },
}

const controllers: Array<ReturnType<typeof createQrScanController>> = []

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.dispose()
})

function scannerWith(
  capture: QrScanner['scan'] = async () => ({ status: 'success', text: PAYLOAD }),
): Pick<QrScanner, 'scan'> {
  return { scan: capture }
}

function apiWith(
  options: {
    scan?: (ticket: string) => Promise<QrScanResponse>
    confirm?: QrApi['confirm']
  } = {},
) {
  const scan = vi.fn(options.scan ?? (async () => BASE_SCAN))
  const confirm = vi.fn(
    options.confirm ??
      (async (input) => ({
        state: input.decision === 'approve' ? ('APPROVED' as const) : ('DENIED' as const),
        version: 4,
      })),
  )

  return { api: { scan, confirm } as Pick<QrApi, 'scan' | 'confirm'>, scan, confirm }
}

function setup(
  options: {
    capture?: QrScanCaptureResult
    scanner?: QrScanner['scan']
    api?: ReturnType<typeof apiWith>
    onApproved?: () => void
    isSessionAlive?: () => boolean
  } = {},
) {
  const api = options.api ?? apiWith()
  const controller = createQrScanController({
    api: api.api,
    scanner: scannerWith(
      options.scanner ?? (async () => options.capture ?? { status: 'success', text: PAYLOAD }),
    ),
    now: () => T0,
    ...(options.onApproved === undefined ? {} : { onApproved: options.onApproved }),
    ...(options.isSessionAlive === undefined ? {} : { isSessionAlive: options.isSessionAlive }),
  })

  controllers.push(controller)
  return { controller, api }
}

describe('确认页默认动作 = 拒绝', () => {
  it('默认决策是 deny；未扫描时 approve / deny 都不会调用 confirm', async () => {
    expect(QR_SCAN_DEFAULT_DECISION).toBe('deny')

    const { controller, api } = setup()

    await controller.approve()
    await controller.deny()

    expect(api.confirm).not.toHaveBeenCalled()
    expect(controller.phase.value).toBe('idle')
    expect(controller.defaultDecision).toBe('deny')
  })
})

describe('取图 / 权限 / 取消 / 解码失败', () => {
  it('用户取消扫码 → 回 idle，不报错但有取消提示', async () => {
    const { controller, api } = setup({ capture: { status: 'cancelled' } })

    await controller.start()

    expect(controller.phase.value).toBe('idle')
    expect(controller.cancelled.value).toBe(true)
    expect(controller.error.value).toBe('')
    expect(controller.errorCode.value).toBeNull()
    expect(api.scan).not.toHaveBeenCalled()
  })

  it('相机权限被拒 → 明确提示，且不调用 scan', async () => {
    const { controller, api } = setup({
      capture: { status: 'permission-denied', message: 'auth deny' },
    })

    await controller.start()

    expect(controller.phase.value).toBe('idle')
    expect(controller.errorCode.value).toBe('PERMISSION_DENIED')
    expect(controller.error.value).toContain('相机权限')
    expect(api.scan).not.toHaveBeenCalled()
  })

  it('扫码通道不可用 → SCANNER_UNAVAILABLE', async () => {
    const { controller } = setup({
      capture: { status: 'unavailable', message: 'scanCode:fail' },
    })

    await controller.start()

    expect(controller.errorCode.value).toBe('SCANNER_UNAVAILABLE')
    expect(controller.error.value).toContain('无法打开扫码')
  })

  it('未识别到内容 → DECODE_FAILED；协议 / ticket 非法 → PAYLOAD_INVALID', async () => {
    const decodeCase = setup({ capture: { status: 'success', text: '  ' } })
    await decodeCase.controller.start()
    expect(decodeCase.controller.errorCode.value).toBe('DECODE_FAILED')

    for (const text of [
      'https://admin.example.com/login',
      'walnut-admin://auth/device#t=abc',
      'walnut-admin://auth/qr#t=bad ticket',
    ]) {
      const { controller, api } = setup({ capture: { status: 'success', text } })
      await controller.start()
      expect(controller.phase.value).toBe('idle')
      expect(controller.errorCode.value).toBe('PAYLOAD_INVALID')
      expect(api.scan).not.toHaveBeenCalled()
    }
  })

  it('形状对但缺 ticket → PAYLOAD_INVALID 并提示缺少登录票据', async () => {
    const { controller } = setup({
      capture: { status: 'success', text: 'walnut-admin://auth/qr#t=' },
    })

    await controller.start()

    expect(controller.errorCode.value).toBe('PAYLOAD_INVALID')
    expect(controller.error.value).toContain('缺少登录票据')
  })
})

describe('scan → 确认页', () => {
  it('scan 成功进入 confirm，展示白名单字段与倒计时', async () => {
    const { controller, api } = setup()

    await controller.start()

    expect(api.scan).toHaveBeenCalledExactlyOnceWith(TICKET)
    expect(controller.phase.value).toBe('confirm')
    expect(controller.scan.value).toMatchObject(BASE_SCAN)
    expect(controller.secondsLeft.value).toBe(120)
  })

  it('确认端不持有 Web AT / RT / sessionKey（响应夹带也会被白名单丢弃）', async () => {
    const api = apiWith({
      scan: async () =>
        ({
          ...BASE_SCAN,
          accessToken: 'web-at-secret',
          refreshToken: 'web-rt-secret',
          sessionKey: 'web-session-key',
          userId: 'web-user-id',
        }) as unknown as QrScanResponse,
    })
    const { controller } = setup({ api })

    await controller.start()

    const projected = controller.scan.value
    expect(Object.keys(projected ?? {}).sort()).toEqual(
      [
        'account',
        'createdAt',
        'expiresAt',
        'matchCode',
        'origin',
        'region',
        'state',
        'uaLabel',
        'version',
      ].sort(),
    )
    const serialized = JSON.stringify(projected)
    expect(serialized).not.toContain('web-at-secret')
    expect(serialized).not.toContain('web-rt-secret')
    expect(serialized).not.toContain('web-session-key')
    expect(serialized).not.toContain('accessToken')
    expect(serialized).not.toContain('refreshToken')
  })

  it('sanitizeQrScanResponse 只保留确认页字段（含 account 子对象）', () => {
    expect(
      sanitizeQrScanResponse({
        ...BASE_SCAN,
        extra: 'x',
        account: { userNameMasked: 'u***r', userId: 'u1' },
      } as unknown as QrScanResponse),
    ).toEqual({
      ...BASE_SCAN,
      account: { userNameMasked: 'u***r' },
    })
  })

  it('40053 已被扫 → ALREADY_SCANNED，回 idle', async () => {
    const api = apiWith({
      scan: async () => {
        throw new MiniAppHttpError(40053, 'already scanned')
      },
    })
    const { controller } = setup({ api })

    await controller.start()

    expect(controller.phase.value).toBe('idle')
    expect(controller.errorCode.value).toBe('ALREADY_SCANNED')
    expect(controller.error.value).toContain('其他设备')
  })

  it('40054 / 40122 → 明确「暂不能确认」，不假装成功', async () => {
    for (const [code, expected] of [
      [40054, 'SCANNER_MISMATCH'],
      [40122, 'CLIENT_NOT_ALLOWED'],
    ] as const) {
      const api = apiWith({
        scan: async () => {
          throw new MiniAppHttpError(code, 'blocked')
        },
      })
      const { controller } = setup({ api })

      await controller.start()

      expect(controller.phase.value).toBe('idle')
      expect(controller.errorCode.value).toBe(expected)
      expect(controller.error.value).toContain('暂不能确认')
      expect(controller.error.value).not.toContain('已确认')
    }
  })

  it('40114 → MFA_REQUIRED；40109 / 40121 标记会话结束（页面给重新登录出口）', async () => {
    const mfa = setup({
      api: apiWith({
        scan: async () => {
          throw new MiniAppHttpError(40114, 'mfa required')
        },
      }),
    })
    await mfa.controller.start()
    expect(mfa.controller.errorCode.value).toBe('MFA_REQUIRED')
    expect(mfa.controller.sessionEnded.value).toBe(false)

    for (const code of [40109, 40121]) {
      const { controller } = setup({
        api: apiWith({
          confirm: async () => {
            throw new MiniAppHttpError(code, 'auth gone')
          },
        }),
        isSessionAlive: () => false,
      })

      await controller.start()
      await controller.deny()

      expect(controller.phase.value).toBe('confirm')
      expect(controller.sessionEnded.value).toBe(true)
    }
  })

  it('40122 是「端未开放」而非会话终态：保留会话，只给失败文案', async () => {
    const { controller } = setup({
      api: apiWith({
        scan: async () => {
          throw new MiniAppHttpError(40122, 'not allowed')
        },
      }),
      isSessionAlive: () => true,
    })

    await controller.start()

    expect(controller.errorCode.value).toBe('CLIENT_NOT_ALLOWED')
    expect(controller.error.value).toContain('当前端')
    expect(controller.sessionEnded.value).toBe(false)
  })
})

describe('approve / deny', () => {
  it('deny 发送显式 deny，进入 denied，不触发 onApproved', async () => {
    const onApproved = vi.fn()
    const { controller, api } = setup({ onApproved })

    await controller.start()
    await controller.deny()

    expect(api.confirm).toHaveBeenCalledExactlyOnceWith({ ticket: TICKET, decision: 'deny' })
    expect(controller.phase.value).toBe('denied')
    expect(onApproved).not.toHaveBeenCalled()
  })

  it('approve 发送显式 approve，进入 approved 并回调；state/version 用服务端响应', async () => {
    const onApproved = vi.fn()
    const { controller, api } = setup({ onApproved })

    await controller.start()
    await controller.approve()

    expect(api.confirm).toHaveBeenCalledExactlyOnceWith({ ticket: TICKET, decision: 'approve' })
    expect(controller.phase.value).toBe('approved')
    expect(controller.scan.value?.state).toBe('APPROVED')
    expect(controller.scan.value?.version).toBe(4)
    expect(onApproved).toHaveBeenCalledTimes(1)
  })

  it('confirm 业务错误回确认页可重试，并映射文案', async () => {
    const api = apiWith({
      confirm: async () => {
        throw new MiniAppHttpError(40052, 'state conflict')
      },
    })
    const { controller } = setup({ api })

    await controller.start()
    await controller.approve()

    expect(controller.phase.value).toBe('confirm')
    expect(controller.errorCode.value).toBe('STATE_CONFLICT')
    expect(controller.error.value).toContain('状态已变化')
  })

  it('50301 → UNAVAILABLE', async () => {
    const { controller } = setup({
      api: apiWith({
        scan: async () => {
          throw new MiniAppHttpError(50301, 'endpoint down')
        },
      }),
    })

    await controller.start()

    expect(controller.errorCode.value).toBe('UNAVAILABLE')
    expect(controller.error.value).toContain('暂不可用')
  })
})

describe('ticket 只在内存', () => {
  it('控制器 / 投影 / 重置后都不暴露 ticket，也不写 storage', async () => {
    const setStorageSync = vi.fn()
    const store = { setStorageSync }

    vi.stubGlobal('wx', store)
    const { controller } = setup()

    try {
      await controller.start()

      expect(JSON.stringify(controller.scan.value)).not.toContain(TICKET)
      expect(JSON.stringify(controller.error.value)).not.toContain(TICKET)

      controller.reset()

      expect(setStorageSync).not.toHaveBeenCalled()
      expect(controller.phase.value).toBe('idle')
      expect(controller.scan.value).toBeNull()
    } finally {
      controller.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('reset 后再 approve / deny 不会拿旧 ticket 去确认', async () => {
    const { controller, api } = setup()
    await controller.start()
    controller.reset()

    await controller.approve()
    await controller.deny()

    expect(api.confirm).not.toHaveBeenCalled()
  })
})
