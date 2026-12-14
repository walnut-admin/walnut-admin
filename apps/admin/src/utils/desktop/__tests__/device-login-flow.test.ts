import type { Mock } from 'vitest'
import type { IDeviceLoginFlowApi } from '../device-login-flow'
import type {
  DeviceIntentClaimResponse,
  DeviceIntentCreateResponse,
} from '@/utils/desktop/device-login'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createDeviceLoginFlowController,
  DEVICE_LOGIN_NO_RESPONSE_MS,
  DEVICE_LOGIN_POLL_BACKOFF_BASE_MS,
  DEVICE_LOGIN_POLL_FALLBACK_MS,
  DEVICE_LOGIN_POLL_GRACE_MS,
  getDeviceRetryAfterMs,
  nextDevicePollDelay,
  normalizeDevicePollDelay,
  remainingDeviceSeconds,
} from '../device-login-flow'

/**
 * D4a · Web 发起端状态机单测（计划 §4.9）。
 *
 * 不挂载 SFC：控制器用注入 API + 假定时器直接测。
 * 覆盖创建 / 深链 / pollAfterMs 轮询 / 指数退避 / 3s 提示 / 过期 / 40109 / 降级。
 */

const NOW = new Date('2026-12-12T00:00:00.000Z').getTime()
const INTENT_ID = 'intent-abcdefghijklmnopqrstuvwxyz0123456789'
const CHALLENGE = 'challenge_abcdefghijklmnopqrstuvwxyz0123456789'
const VERIFIER = 'verifier_abcdefghijklmnopqrstuvwxyz0123456789'

function codeError(code: number): Error & { code: number } {
  return Object.assign(new Error(`[${code}] test`), { code })
}

function createResponse(
  overrides: Partial<DeviceIntentCreateResponse> = {},
): DeviceIntentCreateResponse {
  return {
    intentId: INTENT_ID,
    challenge: CHALLENGE,
    verifier: VERIFIER,
    expiresAt: NOW + 120_000,
    matchCode: '123456',
    pollAfterMs: 1_500,
    reused: false,
    version: 0,
    ...overrides,
  }
}

function claimResponse(
  state: DeviceIntentClaimResponse['state'],
  overrides: Partial<DeviceIntentClaimResponse> = {},
): DeviceIntentClaimResponse {
  return {
    state,
    pollAfterMs: 1_500,
    expiresAt: NOW + 120_000,
    ...overrides,
  }
}

function claimError(code: number) {
  return codeError(code)
}

function createApi(overrides: Partial<IDeviceLoginFlowApi> = {}): IDeviceLoginFlowApi {
  return {
    create: vi.fn(async () => createResponse()),
    claim: vi.fn(async () => claimResponse('PENDING')),
    ...overrides,
  }
}

interface FlowHarness {
  api: IDeviceLoginFlowApi
  openDeepLink: Mock<(url: string) => void>
  onAuthorized: Mock<(accessToken: string, sessionKey: string) => void | Promise<void>>
  onFallback: Mock<() => void>
  onExitOtherSession: Mock<() => void | Promise<void>>
}

function createHarness(options: { api?: Partial<IDeviceLoginFlowApi> } = {}) {
  const harness: FlowHarness = {
    api: createApi(options.api),
    openDeepLink: vi.fn(),
    onAuthorized: vi.fn(async () => undefined),
    onFallback: vi.fn(),
    onExitOtherSession: vi.fn(async () => undefined),
  }
  const controller = createDeviceLoginFlowController({
    api: harness.api,
    onAuthorized: harness.onAuthorized,
    onFallback: harness.onFallback,
    onExitOtherSession: harness.onExitOtherSession,
    openDeepLink: harness.openDeepLink,
  })

  return { ...harness, controller }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('device login 状态机', () => {
  it('create 返回 null intentId / verifier（reused）：不可用且不打开深链', async () => {
    const { controller, openDeepLink } = createHarness({
      api: { create: vi.fn(async () => createResponse({ intentId: null, verifier: null })) },
    })

    await controller.start()

    expect(controller.phase.value).toBe('unavailable')
    expect(controller.errorKey.value).toBe('device.login.unavailable')
    expect(controller.intentId.value).toBeNull()
    expect(openDeepLink).not.toHaveBeenCalled()

    controller.dispose()
  })

  it('创建成功：固定 replace=true、只打开 intent+challenge 深链、按 pollAfterMs 轮询', async () => {
    const { api, controller, openDeepLink } = createHarness()

    await controller.start()

    expect(api.create).toHaveBeenCalledWith({ replace: true })
    expect(openDeepLink).toHaveBeenCalledWith(
      `walnut-admin://auth/device?intent=${INTENT_ID}&challenge=${CHALLENGE}`,
    )
    expect(controller.phase.value).toBe('waiting')
    expect(controller.state.value).toBe('PENDING')
    expect(controller.matchCode.value).toBe('123456')
    expect(controller.secondsLeft.value).toBe(120)
    expect(api.claim).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1_499)
    expect(api.claim).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(api.claim).toHaveBeenCalledWith(INTENT_ID, VERIFIER)

    controller.dispose()
  })

  it('3s 无桌面端响应：显示提示但不停止轮询', async () => {
    const { controller } = createHarness()

    await controller.start()
    expect(controller.noResponse.value).toBe(false)

    await vi.advanceTimersByTimeAsync(DEVICE_LOGIN_NO_RESPONSE_MS)

    expect(controller.noResponse.value).toBe(true)
    expect(controller.phase.value).toBe('waiting')

    // 仍在轮询
    await vi.advanceTimersByTimeAsync(1_500)
    controller.dispose()
  })

  it('轮询 PENDING → ATTACHED → CLAIMED：CLAIMED 才回调 AT / sessionKey，之后停止轮询', async () => {
    const api = createApi({
      claim: vi
        .fn()
        .mockResolvedValueOnce(claimResponse('PENDING'))
        .mockResolvedValueOnce(claimResponse('ATTACHED', { pollAfterMs: 2_000 }))
        .mockResolvedValueOnce(
          claimResponse('CLAIMED', { accessToken: 'at-1', sessionKey: 'sk-1' }),
        ),
    })
    const { controller, onAuthorized, openDeepLink } = createHarness({ api })

    await controller.start()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(controller.state.value).toBe('PENDING')
    expect(onAuthorized).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1_500)
    expect(controller.state.value).toBe('ATTACHED')
    expect(controller.isAttached.value).toBe(true)
    expect(controller.noResponse.value).toBe(false)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(controller.state.value).toBe('CLAIMED')
    expect(controller.phase.value).toBe('claimed')
    expect(onAuthorized).toHaveBeenCalledWith('at-1', 'sk-1')
    expect(openDeepLink).toHaveBeenCalledTimes(1)

    const calls = (api.claim as ReturnType<typeof vi.fn>).mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect((api.claim as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls)

    controller.dispose()
  })

  it('服务端 pollAfterMs 覆盖默认间隔（且做安全钳制）', async () => {
    const api = createApi({
      create: vi.fn(async () => createResponse({ pollAfterMs: 2_500 })),
      claim: vi.fn(async () => claimResponse('PENDING', { pollAfterMs: 4_000 })),
    })
    const { controller } = createHarness({ api })

    await controller.start()
    await vi.advanceTimersByTimeAsync(2_499)
    expect(api.claim).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(api.claim).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(3_999)
    expect(api.claim).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(api.claim).toHaveBeenCalledTimes(2)

    controller.dispose()
  })

  it('网络失败按指数退避（2s → 4s → 8s）', async () => {
    const api = createApi({
      claim: vi.fn().mockRejectedValue(new Error('network')),
    })
    const { controller } = createHarness({ api })

    await controller.start()

    await vi.advanceTimersByTimeAsync(1_500)
    expect(api.claim).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(DEVICE_LOGIN_POLL_BACKOFF_BASE_MS - 1)
    expect(api.claim).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(api.claim).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(DEVICE_LOGIN_POLL_BACKOFF_BASE_MS * 2 - 1)
    expect(api.claim).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(api.claim).toHaveBeenCalledTimes(3)

    controller.dispose()
  })

  it('40109：显示「先退出 / 换账号」，不自动重试、不静默登出；显式退出后重新发起', async () => {
    const api = createApi({
      claim: vi.fn().mockRejectedValue(claimError(40109)),
    })
    const { controller, onExitOtherSession } = createHarness({ api })

    await controller.start()
    await vi.advanceTimersByTimeAsync(1_500)

    expect(controller.errorKey.value).toBe('device.login.duplicateAuth')
    expect(controller.phase.value).toBe('waiting')
    expect(onExitOtherSession).not.toHaveBeenCalled()

    const calls = (api.claim as ReturnType<typeof vi.fn>).mock.calls.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect((api.claim as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls)

    await controller.exitOtherSession()
    expect(onExitOtherSession).toHaveBeenCalledTimes(1)
    expect(api.create).toHaveBeenCalledTimes(2)

    controller.dispose()
  })

  it('42901 优先按服务端 retryAfterSec 退避', async () => {
    const api = createApi({
      claim: vi
        .fn()
        .mockRejectedValueOnce(
          Object.assign(new Error('[42901] rate limited'), {
            code: 42901,
            meta: { retryAfterSec: 5 },
          }),
        )
        .mockResolvedValue(claimResponse('PENDING')),
    })
    const { controller } = createHarness({ api })

    await controller.start()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(api.claim).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(5_000 - 1)
    expect(api.claim).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(api.claim).toHaveBeenCalledTimes(2)

    controller.dispose()
  })

  it('40061：EXPIRED 终态并停止轮询', async () => {
    const api = createApi({ claim: vi.fn().mockRejectedValue(claimError(40061)) })
    const { controller } = createHarness({ api })

    await controller.start()
    await vi.advanceTimersByTimeAsync(1_500)

    expect(controller.state.value).toBe('EXPIRED')
    expect(controller.errorKey.value).toBe('device.login.expired')
    expect(controller.isTerminal.value).toBe(true)

    const calls = (api.claim as ReturnType<typeof vi.fn>).mock.calls.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect((api.claim as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls)

    controller.dispose()
  })

  it('40060：INVALID 终态并停止轮询（展示 invalid 文案）', async () => {
    const api = createApi({ claim: vi.fn().mockRejectedValue(claimError(40060)) })
    const { controller } = createHarness({ api })

    await controller.start()
    await vi.advanceTimersByTimeAsync(1_500)

    expect(controller.state.value).toBe('INVALID')
    expect(controller.errorKey.value).toBe('device.login.invalid')
    expect(controller.isTerminal.value).toBe(true)

    controller.dispose()
  })

  it('50301：phase=unavailable，给降级出口', async () => {
    const { controller } = createHarness({
      api: { create: vi.fn().mockRejectedValue(claimError(50301)) },
    })

    await controller.start()

    expect(controller.phase.value).toBe('unavailable')
    expect(controller.errorKey.value).toBe('device.login.unavailable')

    controller.dispose()
  })

  it('本地超时（expiresAt + 30s）：EXPIRED 并停止轮询', async () => {
    const api = createApi({
      create: vi.fn(async () => createResponse({ expiresAt: NOW + 5_000 })),
      claim: vi.fn(async () =>
        claimResponse('PENDING', { expiresAt: NOW + 5_000, pollAfterMs: 1_500 }),
      ),
    })
    const { controller } = createHarness({ api })

    await controller.start()
    expect(controller.secondsLeft.value).toBe(5)

    await vi.advanceTimersByTimeAsync(5_000 + DEVICE_LOGIN_POLL_GRACE_MS - 1_000)
    expect(controller.state.value).not.toBe('EXPIRED')

    await vi.advanceTimersByTimeAsync(1_000)
    expect(controller.state.value).toBe('EXPIRED')
    expect(controller.phase.value).toBe('unavailable')
    expect(controller.errorKey.value).toBe('device.login.expired')

    const calls = (api.claim as ReturnType<typeof vi.fn>).mock.calls.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect((api.claim as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls)

    controller.dispose()
  })

  it('用户取消：回到 idle 且停止轮询（服务端票按 TTL 过期）', async () => {
    const { api, controller } = createHarness()

    await controller.start()
    controller.cancel()

    expect(controller.phase.value).toBe('idle')
    expect(controller.state.value).toBeNull()
    expect(controller.intentId.value).toBeNull()

    await vi.advanceTimersByTimeAsync(30_000)
    expect(api.claim).not.toHaveBeenCalled()

    controller.dispose()
  })

  it('fallback 只委托调用方切 tab，不自己动轮询', async () => {
    const { controller, onFallback } = createHarness()

    await controller.start()
    controller.fallback()

    expect(onFallback).toHaveBeenCalledTimes(1)
    expect(controller.phase.value).toBe('waiting')

    controller.dispose()
  })
})

describe('device login 纯函数', () => {
  it('normalizeDevicePollDelay：非法值回落、过低 500ms、过高 10s', () => {
    expect(normalizeDevicePollDelay(undefined)).toBe(DEVICE_LOGIN_POLL_FALLBACK_MS)
    expect(normalizeDevicePollDelay(0)).toBe(DEVICE_LOGIN_POLL_FALLBACK_MS)
    expect(normalizeDevicePollDelay(123)).toBe(500)
    expect(normalizeDevicePollDelay(2_500)).toBe(2_500)
    expect(normalizeDevicePollDelay(60_000)).toBe(10_000)
  })

  it('nextDevicePollDelay：正常回退、指数退避、封顶 15s', () => {
    expect(nextDevicePollDelay(0)).toBe(DEVICE_LOGIN_POLL_FALLBACK_MS)
    expect(nextDevicePollDelay(1)).toBe(DEVICE_LOGIN_POLL_BACKOFF_BASE_MS)
    expect(nextDevicePollDelay(2)).toBe(DEVICE_LOGIN_POLL_BACKOFF_BASE_MS * 2)
    expect(nextDevicePollDelay(10)).toBe(15_000)
  })

  it('getDeviceRetryAfterMs：只认正数秒，非法值返回 null', () => {
    expect(getDeviceRetryAfterMs({ meta: { retryAfterSec: 5 } })).toBe(5_000)
    expect(getDeviceRetryAfterMs({ meta: { retryAfterSec: 0 } })).toBeNull()
    expect(getDeviceRetryAfterMs({ meta: {} })).toBeNull()
    expect(getDeviceRetryAfterMs(new Error('x'))).toBeNull()
    expect(getDeviceRetryAfterMs(null)).toBeNull()
  })

  it('remainingDeviceSeconds 向上取整，过期返回 0', () => {
    expect(remainingDeviceSeconds(NOW + 1_001, NOW)).toBe(2)
    expect(remainingDeviceSeconds(NOW + 1_000, NOW)).toBe(1)
    expect(remainingDeviceSeconds(NOW - 1, NOW)).toBe(0)
  })
})
