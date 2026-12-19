import type { IQrLoginApi } from '../qr-login'
import type { QrStatusResponse, QrTicketResponse } from '@/api/auth/qr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getQrErrorMessageKey, QR_ERROR_MESSAGE_KEYS } from '@/api/auth/qr'
import {
  createQrLoginController,
  maskUserName,
  nextQrPollDelay,
  QR_LOGIN_PHASE,
  QR_POLL_BACKOFF_BASE_MS,
  QR_POLL_INITIAL_MS,
  QR_POLL_INTERVAL_MS,
  QR_POLL_MAX_BACKOFF_MS,
  remainingSeconds,
} from '../qr-login'

/**
 * Q2 · Web 扫码登录状态机单测（计划 §3.3 / §7.3）。
 *
 * 不挂载 SFC：组件只做模板绑定，状态机在 `../qr-login.ts` 里用注入 API + 假定时器直接测。
 * 覆盖 50301 不渲染 / 轮询退避 / version 去重 / 倒计时 / 40109 / exchange 成功回调。
 */

const NOW = new Date('2026-12-12T00:00:00.000Z').getTime()

function ticket(overrides: Partial<QrTicketResponse> = {}): QrTicketResponse {
  return {
    ticket: 'ticket-abcdefghijklmnopqrstuvwxyz0123456789',
    expiresAt: NOW + 180_000,
    matchCode: '123456',
    qrPayload: 'walnut-admin://auth/qr#t=ticket-abcdefghijklmnopqrstuvwxyz0123456789',
    reused: false,
    version: 0,
    ...overrides,
  }
}

function status(
  state: QrStatusResponse['state'],
  version: number,
  approved?: { userNameMasked: string },
): QrStatusResponse {
  return { state, version, approved: approved ?? null }
}

function createApi(overrides: Partial<IQrLoginApi> = {}): IQrLoginApi {
  return {
    create: vi.fn(async () => ticket()),
    status: vi.fn(async () => status('PENDING', 1)),
    cancel: vi.fn(async () => ({ state: 'CANCELLED' as const, version: 1 })),
    exchange: vi.fn(async () => ({ accessToken: 'access-token', sessionKey: 'session-key' })),
    ...overrides,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('qr 登录状态机', () => {
  it('50301 / 创建失败：phase=unavailable，不渲染二维码，给降级入口', async () => {
    const api = createApi({
      create: vi.fn().mockRejectedValue(Object.assign(new Error('endpoint down'), { code: 50301 })),
    })
    const controller = createQrLoginController({ api, onAuthorized: vi.fn() })

    await controller.create()

    expect(controller.phase.value).toBe(QR_LOGIN_PHASE.UNAVAILABLE)
    expect(controller.showQrCode.value).toBe(false)
    expect(controller.qrUrl.value).toBe('')
    expect(controller.errorKey.value).toBe('qr.login.unavailable')

    controller.dispose()
  })

  it('创建成功：二维码内容固定为 walnut-admin://auth/qr#t=<ticket>，带短码与倒计时', async () => {
    const api = createApi()
    const controller = createQrLoginController({ api, onAuthorized: vi.fn() })

    await controller.create()

    expect(controller.phase.value).toBe(QR_LOGIN_PHASE.READY)
    expect(controller.showQrCode.value).toBe(true)
    expect(controller.qrUrl.value).toBe(
      'walnut-admin://auth/qr#t=ticket-abcdefghijklmnopqrstuvwxyz0123456789',
    )
    expect(controller.matchCode.value).toBe('123456')
    expect(controller.secondsLeft.value).toBe(180)
    expect(api.create).toHaveBeenCalledWith({ replace: true })

    controller.dispose()
  })

  it('轮询：首次 1.5s、之后 2s；只在更大 version 时更新；APPROVED 后停止', async () => {
    const api = createApi({
      status: vi
        .fn()
        .mockResolvedValueOnce(status('ATTACHED', 1))
        .mockResolvedValueOnce(status('APPROVED', 2, { userNameMasked: 'r**t' })),
    })
    const controller = createQrLoginController({ api, onAuthorized: vi.fn() })

    await controller.create()
    expect(api.status).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(QR_POLL_INITIAL_MS - 1)
    expect(api.status).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(api.status).toHaveBeenCalledTimes(1)
    expect(controller.state.value).toBe('ATTACHED')
    expect(controller.showQrCode.value).toBe(false)

    await vi.advanceTimersByTimeAsync(QR_POLL_INTERVAL_MS - 1)
    expect(api.status).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1)
    expect(api.status).toHaveBeenCalledTimes(2)
    expect(controller.state.value).toBe('APPROVED')
    expect(controller.isApproved.value).toBe(true)
    expect(controller.approvedAccount.value).toBe('r**t')

    // APPROVED 后不再轮询
    await vi.advanceTimersByTimeAsync(QR_POLL_INTERVAL_MS * 5)
    expect(api.status).toHaveBeenCalledTimes(2)

    controller.dispose()
  })

  it('轮询：乱序 / 旧 version 响应被丢弃', async () => {
    const api = createApi({
      status: vi
        .fn()
        .mockResolvedValueOnce(status('ATTACHED', 2))
        .mockResolvedValueOnce(status('PENDING', 1))
        .mockResolvedValueOnce(status('APPROVED', 1, { userNameMasked: 'r**t' })),
    })
    const controller = createQrLoginController({ api, onAuthorized: vi.fn() })

    await controller.create()
    await vi.advanceTimersByTimeAsync(QR_POLL_INITIAL_MS)
    expect(controller.state.value).toBe('ATTACHED')

    await vi.advanceTimersByTimeAsync(QR_POLL_INTERVAL_MS)
    expect(controller.state.value).toBe('ATTACHED')

    await vi.advanceTimersByTimeAsync(QR_POLL_INTERVAL_MS)
    expect(controller.state.value).toBe('ATTACHED')
    expect(controller.approvedAccount.value).toBeNull()

    controller.dispose()
  })

  it('轮询失败按指数退避（2s → 4s → 8s …）', async () => {
    const api = createApi({
      status: vi.fn().mockRejectedValue(new Error('network')),
    })
    const controller = createQrLoginController({ api, onAuthorized: vi.fn() })

    await controller.create()

    await vi.advanceTimersByTimeAsync(QR_POLL_INITIAL_MS)
    expect(api.status).toHaveBeenCalledTimes(1)

    // 第一次失败后 2s
    await vi.advanceTimersByTimeAsync(QR_POLL_INTERVAL_MS - 1)
    expect(api.status).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(api.status).toHaveBeenCalledTimes(2)

    // 第二次失败后 4s
    await vi.advanceTimersByTimeAsync(QR_POLL_INTERVAL_MS * 2 - 1)
    expect(api.status).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(api.status).toHaveBeenCalledTimes(3)

    controller.dispose()
  })

  it('倒计时用服务端 expiresAt；归零 → EXPIRED 并停止轮询', async () => {
    const api = createApi({
      create: vi.fn(async () => ticket({ expiresAt: NOW + 5_000 })),
    })
    const controller = createQrLoginController({ api, onAuthorized: vi.fn() })

    await controller.create()
    expect(controller.secondsLeft.value).toBe(5)

    await vi.advanceTimersByTimeAsync(5_000)

    expect(controller.secondsLeft.value).toBe(0)
    expect(controller.state.value).toBe('EXPIRED')
    expect(controller.isTerminal.value).toBe(true)
    expect(controller.showQrCode.value).toBe(false)

    // 过期后 30s 内不再轮询（归零时已清掉下一次 timer）
    const calls = (api.status as ReturnType<typeof vi.fn>).mock.calls.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect((api.status as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls)

    controller.dispose()
  })

  it('exchange 40109：展示「先在其它端退出」文案，不自动重试 / 不静默登出', async () => {
    const api = createApi({
      status: vi.fn().mockResolvedValue(status('APPROVED', 1, { userNameMasked: 'r**t' })),
      exchange: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('duplicate auth'), { code: 40109 })),
    })
    const onExitOtherSession = vi.fn(async () => undefined)
    const controller = createQrLoginController({
      api,
      onAuthorized: vi.fn(),
      onExitOtherSession,
    })

    await controller.create()
    await vi.advanceTimersByTimeAsync(QR_POLL_INITIAL_MS)
    expect(controller.isApproved.value).toBe(true)

    await controller.exchange()

    expect(controller.errorKey.value).toBe('qr.login.duplicateAuth')
    expect(controller.state.value).toBe('APPROVED')
    expect(onExitOtherSession).not.toHaveBeenCalled()
    expect(api.exchange).toHaveBeenCalledTimes(1)

    // 显式出口：撤当前会话后重新建票
    await controller.exitOtherSession()
    expect(onExitOtherSession).toHaveBeenCalledTimes(1)
    expect(api.create).toHaveBeenCalledTimes(2)

    controller.dispose()
  })

  it('exchange 成功：只回调 AT / sessionKey，控制器自身不持有 token', async () => {
    const api = createApi({
      status: vi.fn().mockResolvedValue(status('APPROVED', 1, { userNameMasked: 'r**t' })),
      exchange: vi.fn(async () => ({
        accessToken: 'new-access-token',
        sessionKey: 'new-session-key',
      })),
    })
    const onAuthorized = vi.fn()
    const controller = createQrLoginController({ api, onAuthorized })

    await controller.create()
    await vi.advanceTimersByTimeAsync(QR_POLL_INITIAL_MS)
    await controller.exchange()

    expect(onAuthorized).toHaveBeenCalledWith('new-access-token', 'new-session-key')
    expect(api.exchange).toHaveBeenCalledWith('ticket-abcdefghijklmnopqrstuvwxyz0123456789')
    expect('accessToken' in controller).toBe(false)
    expect('sessionKey' in controller).toBe(false)

    controller.dispose()
  })

  it('exchange 响应带 sessionExportKey → 作为第三参透传给 onAuthorized（会话加密 key 不留在控制器）', async () => {
    const api = createApi({
      status: vi.fn().mockResolvedValue(status('APPROVED', 1, { userNameMasked: 'r**t' })),
      exchange: vi.fn(async () => ({
        accessToken: 'new-access-token',
        sessionKey: 'new-session-key',
        sessionExportKey: 'new-session-export-key',
      })),
    })
    const onAuthorized = vi.fn()
    const controller = createQrLoginController({ api, onAuthorized })

    await controller.create()
    await vi.advanceTimersByTimeAsync(QR_POLL_INITIAL_MS)
    await controller.exchange()

    expect(onAuthorized).toHaveBeenCalledWith(
      'new-access-token',
      'new-session-key',
      'new-session-export-key',
    )
    expect('sessionExportKey' in controller).toBe(false)

    controller.dispose()
  })

  it('取消（不是我）：写入 CANCELLED 终态并停止轮询', async () => {
    const api = createApi({
      status: vi.fn().mockResolvedValue(status('APPROVED', 1, { userNameMasked: 'r**t' })),
      cancel: vi.fn(async () => ({ state: 'CANCELLED' as const, version: 2 })),
    })
    const controller = createQrLoginController({ api, onAuthorized: vi.fn() })

    await controller.create()
    await vi.advanceTimersByTimeAsync(QR_POLL_INITIAL_MS)
    await controller.cancel()

    expect(controller.state.value).toBe('CANCELLED')
    expect(controller.isTerminal.value).toBe(true)
    expect(controller.approvedAccount.value).toBeNull()

    const calls = (api.status as ReturnType<typeof vi.fn>).mock.calls.length
    await vi.advanceTimersByTimeAsync(QR_POLL_INTERVAL_MS * 3)
    expect((api.status as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls)

    controller.dispose()
  })
})

describe('qr 登录纯函数', () => {
  it('nextQrPollDelay：正常 2s、失败指数退避、封顶 15s', () => {
    expect(nextQrPollDelay(0)).toBe(QR_POLL_INTERVAL_MS)
    expect(nextQrPollDelay(1)).toBe(QR_POLL_BACKOFF_BASE_MS)
    expect(nextQrPollDelay(2)).toBe(QR_POLL_BACKOFF_BASE_MS * 2)
    expect(nextQrPollDelay(10)).toBe(QR_POLL_MAX_BACKOFF_MS)
  })

  it('remainingSeconds 向上取整，过期返回 0', () => {
    expect(remainingSeconds(NOW + 1_001, NOW)).toBe(2)
    expect(remainingSeconds(NOW + 1_000, NOW)).toBe(1)
    expect(remainingSeconds(NOW - 1, NOW)).toBe(0)
  })

  it('maskUserName 与服务端口径一致（首尾保留，中间打码）', () => {
    expect(maskUserName('root')).toBe('r**t')
    expect(maskUserName('ab')).toBe('a*')
    expect(maskUserName('a')).toBe('a*')
    expect(maskUserName('')).toBe('')
    expect(maskUserName('\u0000root\n')).toBe('r**t')
  })

  it('错误码映射覆盖 40050-40057 / 40109 / 50301', () => {
    for (let code = 40050; code <= 40057; code += 1) {
      expect(QR_ERROR_MESSAGE_KEYS[code], `missing key for ${code}`).toMatch(/^qr\.login\./)
    }

    expect(QR_ERROR_MESSAGE_KEYS[40109]).toBe('qr.login.duplicateAuth')
    expect(QR_ERROR_MESSAGE_KEYS[50301]).toBe('qr.login.unavailable')
    expect(getQrErrorMessageKey({ code: 40053 })).toBe('qr.login.alreadyScanned')
    expect(getQrErrorMessageKey(new Error('network'))).toBe('qr.login.genericError')
  })
})
