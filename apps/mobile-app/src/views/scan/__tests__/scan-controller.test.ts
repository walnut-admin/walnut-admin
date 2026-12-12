import type { QrApi, QrScanResponse } from '@/api/qr'
import type { QrCaptureResult, QrScanner } from '@/qr/scanner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FetchHttpError } from '@/http/fetch-client'
import {
  createQrScanController,
  focusQrDenyButton,
  QR_SCAN_DEFAULT_FOCUS,
  QR_SCAN_DENY_BUTTON_ID,
} from '../scan-controller'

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
  for (const controller of controllers.splice(0)) {
    controller.dispose()
  }
})

function scannerWith(capture: QrScanner['capture']): Pick<QrScanner, 'capture'> {
  return { capture }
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
    capture?: QrCaptureResult
    decode?: (imageUrl: string) => Promise<string | null>
    api?: ReturnType<typeof apiWith>
    onApproved?: () => void
    isSessionAlive?: () => boolean
  } = {},
) {
  const captureResult = options.capture ?? {
    status: 'captured',
    imageUrl: 'data:image/jpeg;base64,ZmFrZQ==',
  }
  const capture = vi.fn(async () => captureResult)
  const api = options.api ?? apiWith()
  const controller = createQrScanController({
    api: api.api,
    scanner: scannerWith(capture),
    decode: options.decode ?? (async () => PAYLOAD),
    now: () => T0,
    ...(options.onApproved === undefined ? {} : { onApproved: options.onApproved }),
    ...(options.isSessionAlive === undefined ? {} : { isSessionAlive: options.isSessionAlive }),
  })

  controllers.push(controller)
  return { controller, api, capture }
}

describe('确认页默认拒绝', () => {
  it('defaultFocus 是 deny，focus 落在拒绝按钮', () => {
    expect(QR_SCAN_DEFAULT_FOCUS).toBe('deny')

    const focus = vi.fn()
    const doc = {
      getElementById: (id: string) =>
        id === QR_SCAN_DENY_BUTTON_ID ? ({ focus } as unknown as HTMLElement) : null,
    } as unknown as Document

    expect(focusQrDenyButton(doc)).toBe(true)
    expect(focus).toHaveBeenCalledTimes(1)
    expect(focusQrDenyButton({ getElementById: () => null } as unknown as Document)).toBe(false)
  })

  it('未扫描时 approve / deny 不会调用 confirm', async () => {
    const { controller, api } = setup()

    await controller.approve()
    await controller.deny()

    expect(api.confirm).not.toHaveBeenCalled()
    expect(controller.phase.value).toBe('idle')
  })
})

describe('取图 / 权限 / 解码失败', () => {
  it('相机权限被拒 → 提示并保留相册兜底', async () => {
    const { controller, api } = setup({
      capture: { status: 'permission-denied', source: 'camera' },
    })

    await controller.start('camera')

    expect(controller.phase.value).toBe('idle')
    expect(controller.permissionDeniedSource.value).toBe('camera')
    expect(controller.errorCode.value).toBe('PERMISSION_DENIED')
    expect(controller.error.value).toContain('相机权限')
    expect(api.scan).not.toHaveBeenCalled()
  })

  it('相机被拒后仍可从相册完成扫描（兜底链路）', async () => {
    const capture = vi
      .fn()
      .mockResolvedValueOnce({ status: 'permission-denied', source: 'camera' })
      .mockResolvedValueOnce({
        status: 'captured',
        imageUrl: 'data:image/jpeg;base64,ZmFrZQ==',
      })
    const api = apiWith()
    const controller = createQrScanController({
      api: api.api,
      scanner: scannerWith(capture),
      decode: async () => PAYLOAD,
      now: () => T0,
    })
    controllers.push(controller)

    await controller.start('camera')
    expect(controller.phase.value).toBe('idle')

    await controller.start('photos')
    expect(capture).toHaveBeenNthCalledWith(2, 'photos')
    expect(controller.phase.value).toBe('confirm')
    expect(api.scan).toHaveBeenCalledWith(TICKET)
  })

  it('识别不到二维码 → DECODE_FAILED；非本协议 / 非法 ticket → PAYLOAD_INVALID', async () => {
    const cases: Array<[string | null, string]> = [
      [null, 'DECODE_FAILED'],
      ['https://admin.example.com/login', 'PAYLOAD_INVALID'],
      ['walnut-admin://auth/device#t=abc', 'PAYLOAD_INVALID'],
      ['walnut-admin://auth/qr#t=bad ticket', 'PAYLOAD_INVALID'],
    ]

    for (const [decoded, expectedCode] of cases) {
      const { controller, api } = setup({ decode: async () => decoded })

      await controller.start('camera')

      expect(controller.phase.value).toBe('idle')
      expect(controller.errorCode.value).toBe(expectedCode)
      expect(api.scan).not.toHaveBeenCalled()
    }
  })

  it('二维码形状对但 ticket 为空 → PAYLOAD_INVALID', async () => {
    const { controller, api } = setup({
      decode: async () => 'walnut-admin://auth/qr#t=',
    })

    await controller.start('camera')

    expect(controller.errorCode.value).toBe('PAYLOAD_INVALID')
    expect(controller.error.value).toContain('缺少登录票据')
    expect(api.scan).not.toHaveBeenCalled()
  })

  it('取图通道不可用 → SCANNER_UNAVAILABLE', async () => {
    const { controller } = setup({
      capture: { status: 'unavailable', reason: 'no camera' },
    })

    await controller.start('camera')

    expect(controller.phase.value).toBe('idle')
    expect(controller.errorCode.value).toBe('SCANNER_UNAVAILABLE')
    expect(controller.error.value).toContain('相机')
  })
})

describe('scan → 确认页', () => {
  it('scan 成功进入 confirm，展示服务端字段（站点 / 账号 / 短码）', async () => {
    const { controller, api } = setup()

    await controller.start('camera')

    expect(api.scan).toHaveBeenCalledWith(TICKET)
    expect(controller.phase.value).toBe('confirm')
    expect(controller.scan.value).toMatchObject({
      state: 'ATTACHED',
      version: 3,
      matchCode: '123456',
      origin: 'https://admin.example.com',
      uaLabel: 'Chrome 142 / Windows',
      region: '上海',
      createdAt: T0,
      expiresAt: T0 + 120_000,
      account: { userNameMasked: 'a***n' },
    })
    expect(controller.secondsLeft.value).toBe(120)
  })

  it('确认端不持有 Web AT / RT / sessionKey（响应夹带 token 也会被白名单丢弃）', async () => {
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

    await controller.start('camera')

    const projected = controller.scan.value
    expect(projected).not.toBeNull()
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
    expect(serialized).not.toContain('sessionKey')

    await controller.approve()
    expect(JSON.stringify(controller.scan.value)).not.toContain('web-at-secret')
  })

  it('scan 业务错误（40053 已被扫）映射为 ALREADY_SCANNED 并回到 idle', async () => {
    const api = apiWith({
      scan: async () => {
        throw new FetchHttpError(40053, 'already scanned')
      },
    })
    const { controller } = setup({ api })

    await controller.start('camera')

    expect(controller.phase.value).toBe('idle')
    expect(controller.errorCode.value).toBe('ALREADY_SCANNED')
    expect(controller.error.value).toContain('其他设备')
  })
})

describe('approve / deny', () => {
  it('deny 发送显式 deny，进入 denied，不触发 onApproved', async () => {
    const onApproved = vi.fn()
    const { controller, api } = setup({ onApproved })

    await controller.start('camera')
    await controller.deny()

    expect(api.confirm).toHaveBeenCalledWith({ ticket: TICKET, decision: 'deny' })
    expect(controller.phase.value).toBe('denied')
    expect(onApproved).not.toHaveBeenCalled()
  })

  it('approve 发送显式 approve，进入 approved 并回调（页面据此回首页）', async () => {
    const onApproved = vi.fn()
    const { controller, api } = setup({ onApproved })

    await controller.start('camera')
    await controller.approve()

    expect(api.confirm).toHaveBeenCalledWith({ ticket: TICKET, decision: 'approve' })
    expect(controller.phase.value).toBe('approved')
    expect(onApproved).toHaveBeenCalledTimes(1)
    expect(controller.scan.value?.state).toBe('APPROVED')
    expect(controller.scan.value?.version).toBe(4)
  })

  it('confirm 业务错误回到确认页可重试，并映射文案', async () => {
    const api = apiWith({
      confirm: async () => {
        throw new FetchHttpError(40052, 'state conflict')
      },
    })
    const { controller } = setup({ api })

    await controller.start('camera')
    await controller.approve()

    expect(controller.phase.value).toBe('confirm')
    expect(controller.errorCode.value).toBe('STATE_CONFLICT')
    expect(controller.error.value).toContain('状态已变化')
  })

  it('40109 / 40122 映射并标记会话已结束（提供重新登录出口）', async () => {
    for (const [httpCode, expected] of [
      [40109, 'DUPLICATE_AUTH'],
      [40122, 'CLIENT_NOT_ALLOWED'],
    ] as const) {
      const api = apiWith({
        confirm: async () => {
          throw new FetchHttpError(httpCode, 'auth gone')
        },
      })
      const { controller } = setup({ api, isSessionAlive: () => false })

      await controller.start('camera')
      await controller.deny()

      expect(controller.phase.value).toBe('confirm')
      expect(controller.errorCode.value).toBe(expected)
      expect(controller.sessionEnded.value).toBe(true)
    }
  })

  it('50301 映射为「扫码登录暂不可用」', async () => {
    const api = apiWith({
      scan: async () => {
        throw new FetchHttpError(50301, 'endpoint down')
      },
    })
    const { controller } = setup({ api })

    await controller.start('camera')

    expect(controller.errorCode.value).toBe('UNAVAILABLE')
    expect(controller.error.value).toContain('暂不可用')
  })
})
