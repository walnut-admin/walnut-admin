import type { IQrConfirmApi } from '../qr-confirm'
import type { QrScanResponse } from '@/api/auth/qr'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createQrConfirmController,
  focusDenyButton,
  getQrConfirmErrorMessageKey,
  parseQrConfirmTicket,
  QR_CONFIRM_DEFAULT_FOCUS,
  QR_CONFIRM_DENY_BUTTON_ID,
  resolveQrConfirmRealmLabelKey,
} from '../qr-confirm'

/**
 * Q2 · 确认页单测（计划 §3.4 / §7.3）。
 *
 * 覆盖：ticket 只从 fragment 读取 / 默认焦点在拒绝 / approve·deny 显式 decision /
 * scan 失败文案 / 控制器不持有任何 token。
 */

const NOW = new Date('2026-12-12T00:00:00.000Z').getTime()

function scanData(overrides: Partial<QrScanResponse> = {}): QrScanResponse {
  return {
    state: 'ATTACHED',
    version: 1,
    matchCode: '654321',
    origin: 'https://admin.example.com',
    uaLabel: 'Chrome 130 / Windows 11',
    region: 'Shanghai',
    createdAt: NOW - 1_000,
    expiresAt: NOW + 120_000,
    account: { userNameMasked: 'r**t' },
    ...overrides,
  }
}

function createApi(overrides: Partial<IQrConfirmApi> = {}): IQrConfirmApi {
  return {
    scan: vi.fn(async () => scanData()),
    confirm: vi.fn(async ({ decision }: { ticket: string; decision: 'approve' | 'deny' }) => ({
      state: decision === 'approve' ? ('APPROVED' as const) : ('DENIED' as const),
      version: 2,
    })),
    ...overrides,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('parseQrConfirmTicket', () => {
  it('只从 fragment 的 t 参数读取 ticket', () => {
    expect(parseQrConfirmTicket('#t=abc123')).toBe('abc123')
    expect(parseQrConfirmTicket('#foo=1&t=abc123')).toBe('abc123')
    expect(parseQrConfirmTicket('t=abc123')).toBe('abc123')
  })

  it('缺失 / 空值返回 null', () => {
    expect(parseQrConfirmTicket('')).toBeNull()
    expect(parseQrConfirmTicket(undefined)).toBeNull()
    expect(parseQrConfirmTicket('#t=')).toBeNull()
    expect(parseQrConfirmTicket('#foo=1')).toBeNull()
  })
})

describe('确认页控制器', () => {
  it('scan 成功：只暴露服务端事实（站点/浏览器/地点/时间/短码/掩码账号），默认焦点=拒绝', async () => {
    const api = createApi()
    const controller = createQrConfirmController({ api })

    await controller.load('ticket-1')

    expect(controller.phase.value).toBe('ready')
    expect(controller.defaultFocus).toBe(QR_CONFIRM_DEFAULT_FOCUS)
    expect(controller.scan.value).toMatchObject({
      origin: 'https://admin.example.com',
      uaLabel: 'Chrome 130 / Windows 11',
      region: 'Shanghai',
      matchCode: '654321',
      account: { userNameMasked: 'r**t' },
    })
    expect(controller.secondsLeft.value).toBe(120)

    // 确认端不持有任何发起端会话材料
    expect('accessToken' in controller).toBe(false)
    expect('sessionKey' in controller).toBe(false)
    const scanKeys = Object.keys(controller.scan.value ?? {})
    expect(scanKeys).not.toContain('accessToken')
    expect(scanKeys).not.toContain('refreshToken')
    expect(scanKeys).not.toContain('sessionKey')

    controller.dispose()
  })

  it('approve / deny 都是显式 decision，成功后进入对应终态', async () => {
    const api = createApi()
    const controller = createQrConfirmController({ api })

    await controller.load('ticket-1')
    await controller.approve()
    expect(api.confirm).toHaveBeenCalledWith({ ticket: 'ticket-1', decision: 'approve' })
    expect(controller.phase.value).toBe('approved')

    const denyApi = createApi()
    const denyController = createQrConfirmController({ api: denyApi })
    await denyController.load('ticket-2')
    await denyController.deny()
    expect(denyApi.confirm).toHaveBeenCalledWith({ ticket: 'ticket-2', decision: 'deny' })
    expect(denyController.phase.value).toBe('denied')

    controller.dispose()
    denyController.dispose()
  })

  it('scan 失败：50301 / 40051 / 40054 映射为确认页文案', async () => {
    for (const [code, key] of [
      [50301, 'qr.confirm.unavailable'],
      [40051, 'qr.confirm.expired'],
      [40054, 'qr.confirm.scannerMismatch'],
    ] as const) {
      const api = createApi({
        scan: vi.fn().mockRejectedValue(Object.assign(new Error('scan failed'), { code })),
      })
      const controller = createQrConfirmController({ api })

      await controller.load('ticket-x')

      expect(controller.phase.value).toBe('error')
      expect(controller.errorKey.value).toBe(key)

      controller.dispose()
    }
  })

  it('缺少 ticket：不调用 scan，直接给出重新扫码提示', async () => {
    const api = createApi()
    const controller = createQrConfirmController({ api })

    await controller.load(null)

    expect(api.scan).not.toHaveBeenCalled()
    expect(controller.phase.value).toBe('error')
    expect(controller.errorKey.value).toBe('qr.confirm.missingTicket')

    controller.dispose()
  })

  it('approve 失败回到 ready 并保留服务端事实（不清空已扫码信息）', async () => {
    const api = createApi({
      confirm: vi.fn().mockRejectedValue(Object.assign(new Error('conflict'), { code: 40052 })),
    })
    const controller = createQrConfirmController({ api })

    await controller.load('ticket-1')
    await controller.approve()

    expect(controller.phase.value).toBe('ready')
    expect(controller.errorKey.value).toBe('qr.confirm.stateConflict')
    expect(controller.scan.value?.matchCode).toBe('654321')
    expect(controller.ticket.value).toBe('ticket-1')

    controller.dispose()
  })

  it('ticket 只在内存：scan 失败 / approve 终态 / dispose 后清除', async () => {
    const scanFailApi = createApi({
      scan: vi.fn().mockRejectedValue(Object.assign(new Error('expired'), { code: 40051 })),
    })
    const scanFail = createQrConfirmController({ api: scanFailApi })
    await scanFail.load('ticket-scan-fail')
    expect(scanFail.ticket.value).toBeNull()
    await scanFail.approve()
    expect(scanFailApi.confirm).not.toHaveBeenCalled()
    scanFail.dispose()

    const api = createApi()
    const controller = createQrConfirmController({ api })
    await controller.load('ticket-approve')
    expect(controller.ticket.value).toBe('ticket-approve')
    await controller.approve()
    expect(controller.ticket.value).toBeNull()
    expect(controller.phase.value).toBe('approved')
    controller.dispose()

    const denyApi = createApi()
    const deny = createQrConfirmController({ api: denyApi })
    await deny.load('ticket-deny')
    await deny.deny()
    expect(deny.ticket.value).toBeNull()
    expect(deny.phase.value).toBe('denied')
    deny.dispose()

    const disposeApi = createApi()
    const disposed = createQrConfirmController({ api: disposeApi })
    await disposed.load('ticket-dispose')
    expect(disposed.ticket.value).toBe('ticket-dispose')
    disposed.dispose()
    expect(disposed.ticket.value).toBeNull()
  })

  it('旧 load 的迟到响应不覆盖新票（页面已挂载时后到深链替换当前确认）', async () => {
    let resolveFirst: ((value: QrScanResponse) => void) | undefined
    const first = new Promise<QrScanResponse>((resolve) => {
      resolveFirst = resolve
    })
    const scan = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce(scanData({ matchCode: '222222' }))
    const controller = createQrConfirmController({ api: createApi({ scan }) })

    const loadingFirst = controller.load('ticket-first')
    await controller.load('ticket-second')

    expect(controller.phase.value).toBe('ready')
    expect(controller.busy.value).toBe(false)
    expect(controller.ticket.value).toBe('ticket-second')
    expect(controller.scan.value?.matchCode).toBe('222222')

    resolveFirst?.(scanData({ matchCode: '111111' }))
    await loadingFirst
    expect(controller.scan.value?.matchCode).toBe('222222')
    expect(controller.ticket.value).toBe('ticket-second')
    expect(controller.busy.value).toBe(false)
    controller.dispose()
  })

  it('in-flight scan 被 load(null) 取代：busy 复位且进入缺票错误态（不卡死）', async () => {
    let resolveFirst: ((value: QrScanResponse) => void) | undefined
    const first = new Promise<QrScanResponse>((resolve) => {
      resolveFirst = resolve
    })
    const scan = vi.fn().mockReturnValueOnce(first)
    const controller = createQrConfirmController({ api: createApi({ scan }) })

    const loading = controller.load('ticket-slow')
    expect(controller.phase.value).toBe('loading')
    expect(controller.busy.value).toBe(true)

    await controller.load(null)
    expect(controller.phase.value).toBe('error')
    expect(controller.errorKey.value).toBe('qr.confirm.missingTicket')
    expect(controller.busy.value).toBe(false)
    expect(controller.ticket.value).toBeNull()

    resolveFirst?.(scanData())
    await loading
    expect(controller.phase.value).toBe('error')
    expect(controller.busy.value).toBe(false)
    controller.dispose()
  })

  it('in-flight scan 期间 dispose：busy 复位且迟到响应/后续状态不生效', async () => {
    let resolveFirst: ((value: QrScanResponse) => void) | undefined
    const first = new Promise<QrScanResponse>((resolve) => {
      resolveFirst = resolve
    })
    const scan = vi.fn().mockReturnValueOnce(first)
    const controller = createQrConfirmController({ api: createApi({ scan }) })

    const loading = controller.load('ticket-dispose-loading')
    expect(controller.busy.value).toBe(true)

    controller.dispose()
    expect(controller.busy.value).toBe(false)
    expect(controller.phase.value).toBe('idle')
    expect(controller.ticket.value).toBeNull()

    resolveFirst?.(scanData())
    await loading
    expect(controller.phase.value).toBe('idle')
    expect(controller.busy.value).toBe(false)
    expect(controller.scan.value).toBeNull()
  })
})

describe('确认页焦点与错误映射', () => {
  it('默认焦点落在「拒绝」按钮', () => {
    document.body.innerHTML = `<button id="${QR_CONFIRM_DENY_BUTTON_ID}">deny</button>`

    expect(focusDenyButton(document)).toBe(true)
    expect(document.activeElement?.id).toBe(QR_CONFIRM_DENY_BUTTON_ID)
  })

  it('找不到拒绝按钮时返回 false，不抛', () => {
    expect(focusDenyButton(document)).toBe(false)
  })

  it('resolveQrConfirmRealmLabelKey 区分 admin / app / 未知账号域', () => {
    expect(resolveQrConfirmRealmLabelKey('admin')).toBe('qr.confirm.realm.admin')
    expect(resolveQrConfirmRealmLabelKey('app')).toBe('qr.confirm.realm.app')
    expect(resolveQrConfirmRealmLabelKey(null)).toBe('qr.confirm.realm.unknown')
    expect(resolveQrConfirmRealmLabelKey(undefined)).toBe('qr.confirm.realm.unknown')
  })

  it('getQrConfirmErrorMessageKey 覆盖 40050-40057 / 40109 / 50301', () => {
    expect(getQrConfirmErrorMessageKey(40050)).toBe('qr.confirm.invalid')
    expect(getQrConfirmErrorMessageKey(40051)).toBe('qr.confirm.expired')
    expect(getQrConfirmErrorMessageKey(40052)).toBe('qr.confirm.stateConflict')
    expect(getQrConfirmErrorMessageKey(40053)).toBe('qr.confirm.stateConflict')
    expect(getQrConfirmErrorMessageKey(40054)).toBe('qr.confirm.scannerMismatch')
    expect(getQrConfirmErrorMessageKey(40055)).toBe('qr.confirm.invalid')
    expect(getQrConfirmErrorMessageKey(40056)).toBe('qr.confirm.invalid')
    expect(getQrConfirmErrorMessageKey(40057)).toBe('qr.confirm.rateLimited')
    expect(getQrConfirmErrorMessageKey(40109)).toBe('qr.confirm.duplicateAuth')
    expect(getQrConfirmErrorMessageKey(50301)).toBe('qr.confirm.unavailable')
    expect(getQrConfirmErrorMessageKey(99999)).toBe('qr.confirm.genericError')
    expect(getQrConfirmErrorMessageKey(new Error('x'))).toBe('qr.confirm.genericError')
  })
})
