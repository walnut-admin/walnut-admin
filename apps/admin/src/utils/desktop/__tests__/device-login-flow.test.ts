import type { Mock } from 'vitest'
import type { IDeviceLoginFlowApi, IDeviceLoginFlowDeps } from '../device-login-flow'
import type { LoopbackLnaState, LoopbackProbeAndDeliverResult } from '../loopback-probe'
import type {
  DeviceIntentClaimResponse,
  DeviceIntentCreateResponse,
} from '@/utils/desktop/device-login'
import { DESKTOP_LOCAL_PORTS } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createDeviceLoginFlowController,
  DEVICE_LOGIN_LOOPBACK_CONFIRM_TIMEOUT_MS,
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

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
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

function createHarness(
  options: {
    api?: Partial<IDeviceLoginFlowApi>
    loopback?: IDeviceLoginFlowDeps['loopback']
  } = {},
) {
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
    loopback: options.loopback,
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

  it('claim 成功响应带 sessionExportKey → 作为第三参透传给 onAuthorized（旧响应无该字段时仍只传两参）', async () => {
    const api = createApi({
      claim: vi.fn(async () =>
        claimResponse('CLAIMED', {
          accessToken: 'at-export',
          sessionKey: 'sk-export',
          sessionExportKey: 'ek-export',
        }),
      ),
    })
    const { controller, onAuthorized } = createHarness({ api })

    await controller.start()
    await vi.advanceTimersByTimeAsync(1_500)

    expect(onAuthorized).toHaveBeenCalledWith('at-export', 'sk-export', 'ek-export')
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

  it('取消时 in-flight claim 迟到返回：不写状态、不触发 onAuthorized', async () => {
    const pendingClaim = deferred<DeviceIntentClaimResponse>()
    const api = createApi({
      claim: vi.fn(() => pendingClaim.promise),
    })
    const { controller, onAuthorized } = createHarness({ api })

    await controller.start()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(api.claim).toHaveBeenCalledTimes(1)

    controller.cancel()
    pendingClaim.resolve(
      claimResponse('CLAIMED', { accessToken: 'late-at', sessionKey: 'late-sk' }),
    )
    await Promise.resolve()
    await Promise.resolve()

    expect(controller.phase.value).toBe('idle')
    expect(controller.state.value).toBeNull()
    expect(controller.intentId.value).toBeNull()
    expect(controller.errorKey.value).toBeNull()
    expect(onAuthorized).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(30_000)
    expect(api.claim).toHaveBeenCalledTimes(1)
    controller.dispose()
  })

  it('取消时 in-flight create 迟到返回：不打开深链、不进入 waiting', async () => {
    const pendingCreate = deferred<DeviceIntentCreateResponse>()
    const api = createApi({
      create: vi.fn(() => pendingCreate.promise),
    })
    const { controller, openDeepLink } = createHarness({ api })

    const startPromise = controller.start()
    expect(controller.phase.value).toBe('creating')

    controller.cancel()
    pendingCreate.resolve(createResponse())
    await startPromise

    expect(controller.phase.value).toBe('idle')
    expect(controller.state.value).toBeNull()
    expect(controller.intentId.value).toBeNull()
    expect(openDeepLink).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('取消后重新 start：旧 in-flight create 不得覆盖新 intent 状态', async () => {
    const firstCreate = deferred<DeviceIntentCreateResponse>()
    const secondCreate = deferred<DeviceIntentCreateResponse>()
    const create = vi
      .fn<IDeviceLoginFlowApi['create']>()
      .mockImplementationOnce(() => firstCreate.promise)
      .mockImplementationOnce(() => secondCreate.promise)
    const { controller, openDeepLink } = createHarness({ api: { create } })

    const firstStart = controller.start()
    controller.cancel()
    const secondStart = controller.start()

    secondCreate.resolve(
      createResponse({
        intentId: 'intent-new',
        challenge: 'challenge-new',
        verifier: 'verifier-new',
        matchCode: '654321',
      }),
    )
    await secondStart
    expect(controller.phase.value).toBe('waiting')
    expect(controller.intentId.value).toBe('intent-new')
    expect(controller.matchCode.value).toBe('654321')

    // 旧请求迟到：保持第二次 start 的状态与深链不被污染
    firstCreate.resolve(createResponse())
    await firstStart
    expect(controller.phase.value).toBe('waiting')
    expect(controller.intentId.value).toBe('intent-new')
    expect(controller.matchCode.value).toBe('654321')
    expect(openDeepLink).toHaveBeenCalledTimes(1)
    expect(openDeepLink).toHaveBeenCalledWith(
      'walnut-admin://auth/device?intent=intent-new&challenge=challenge-new',
    )
    controller.dispose()
  })

  it('onAuthorized 抛错：离开 claimed 进入可重试 error 态，retry 重新发起', async () => {
    const api = createApi({
      claim: vi.fn(async () =>
        claimResponse('CLAIMED', { accessToken: 'at-1', sessionKey: 'sk-1' }),
      ),
    })
    const { controller, onAuthorized } = createHarness({ api })
    onAuthorized.mockRejectedValueOnce(new Error('local session failed'))

    await controller.start()
    await vi.advanceTimersByTimeAsync(1_500)
    await Promise.resolve()

    expect(onAuthorized).toHaveBeenCalledExactlyOnceWith('at-1', 'sk-1')
    expect(controller.phase.value).toBe('unavailable')
    expect(controller.isClaimed.value).toBe(false)
    expect(controller.errorKey.value).toBe('device.login.genericError')

    // retry 仍可重新创建 intent（清掉旧错误、回到 waiting）
    await controller.retry()
    expect(controller.phase.value).toBe('waiting')
    expect(controller.errorKey.value).toBeNull()
    expect(api.create).toHaveBeenCalledTimes(2)

    controller.dispose()
  })

  it('onAuthorized 抛带业务码错误：errorKey 映射对应文案', async () => {
    const api = createApi({
      claim: vi.fn(async () =>
        claimResponse('CLAIMED', { accessToken: 'at-1', sessionKey: 'sk-1' }),
      ),
    })
    const { controller, onAuthorized } = createHarness({ api })
    onAuthorized.mockRejectedValueOnce({ code: 40109 })

    await controller.start()
    await vi.advanceTimersByTimeAsync(1_500)
    await Promise.resolve()

    expect(controller.phase.value).toBe('unavailable')
    expect(controller.errorKey.value).toBe('device.login.duplicateAuth')
    controller.dispose()
  })

  it('取消时 in-flight loopback 探测迟到返回：不进入 waiting / 不调度轮询', async () => {
    const pendingProbe = deferred<LoopbackProbeAndDeliverResult>()
    const queryLnaState = vi.fn(async (): Promise<LoopbackLnaState> => 'granted')
    const deliverIntent = vi.fn(() => pendingProbe.promise)
    const api = createApi()
    const { controller } = createHarness({
      api,
      loopback: { queryLnaState, deliverIntent },
    })

    const startPromise = controller.start()
    await Promise.resolve()
    await Promise.resolve()
    expect(deliverIntent).toHaveBeenCalledTimes(1)

    controller.cancel()
    pendingProbe.resolve(acceptedProbe())
    await startPromise

    expect(controller.phase.value).toBe('idle')
    expect(controller.intentId.value).toBeNull()
    expect(controller.delivery.value).toBe('none')

    await vi.advanceTimersByTimeAsync(30_000)
    expect(api.claim).not.toHaveBeenCalled()
    controller.dispose()
  })
})

function acceptedProbe(port = 47821): LoopbackProbeAndDeliverResult {
  return {
    discovery: {
      status: 'found',
      port,
      instanceId: 'instance-1',
      attempted: [{ port, outcome: 'found', instanceId: 'instance-1' }],
    },
    delivery: { port, outcome: 'accepted', httpStatus: 202 },
    accepted: true,
  }
}

function failedProbe(
  outcome: 'unreachable' | 'timeout' = 'unreachable',
): LoopbackProbeAndDeliverResult {
  return {
    discovery: {
      status: 'not-found',
      attempted: DESKTOP_LOCAL_PORTS.map((port) => ({ port, outcome })),
    },
    delivery: null,
    accepted: false,
  }
}

function createLoopbackHarness(
  options: {
    lna?: LoopbackLnaState
    requeryLna?: LoopbackLnaState
    probe?: LoopbackProbeAndDeliverResult
  } = {},
) {
  let lnaCalls = 0
  const queryLnaState = vi.fn(async (): Promise<LoopbackLnaState> => {
    lnaCalls += 1
    if (lnaCalls > 1 && options.requeryLna !== undefined) return options.requeryLna
    return options.lna ?? 'granted'
  })
  const deliverIntent = vi.fn(
    async (): Promise<LoopbackProbeAndDeliverResult> => options.probe ?? acceptedProbe(),
  )
  const harness = createHarness({ loopback: { queryLnaState, deliverIntent } })
  return { ...harness, queryLnaState, deliverIntent }
}

describe('device login D4b loopback 探测与降级', () => {
  it('loopback 202 已通知：不打开深链；60s 未确认给出超时提示', async () => {
    const { controller, openDeepLink, deliverIntent } = createLoopbackHarness({
      lna: 'granted',
      probe: acceptedProbe(47822),
    })

    await controller.start()

    expect(deliverIntent).toHaveBeenCalledWith(INTENT_ID, CHALLENGE)
    expect(openDeepLink).not.toHaveBeenCalled()
    expect(controller.phase.value).toBe('waiting')
    expect(controller.delivery.value).toBe('loopback')
    expect(controller.isLoopbackAccepted.value).toBe(true)
    expect(controller.lnaState.value).toBe('granted')
    expect(controller.loopbackProbe.value?.accepted).toBe(true)
    expect(controller.loopbackTimedOut.value).toBe(false)
    expect(controller.noResponse.value).toBe(false)

    await vi.advanceTimersByTimeAsync(DEVICE_LOGIN_NO_RESPONSE_MS)
    expect(controller.noResponse.value).toBe(false)

    await vi.advanceTimersByTimeAsync(
      DEVICE_LOGIN_LOOPBACK_CONFIRM_TIMEOUT_MS - DEVICE_LOGIN_NO_RESPONSE_MS - 1,
    )
    expect(controller.loopbackTimedOut.value).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(controller.loopbackTimedOut.value).toBe(true)
    expect(controller.phase.value).toBe('waiting')

    controller.dispose()
  })

  it('loopback 探测失败自动降级深链，并保留诊断结果', async () => {
    const { controller, openDeepLink, queryLnaState } = createLoopbackHarness({
      lna: 'prompt',
      probe: failedProbe('unreachable'),
      requeryLna: 'denied',
    })

    await controller.start()

    expect(queryLnaState).toHaveBeenCalledTimes(2)
    expect(controller.lnaState.value).toBe('denied')
    expect(openDeepLink).toHaveBeenCalledWith(
      `walnut-admin://auth/device?intent=${INTENT_ID}&challenge=${CHALLENGE}`,
    )
    expect(controller.delivery.value).toBe('deeplink')
    expect(controller.deepLinkOpened.value).toBe(true)
    expect(controller.loopbackProbe.value?.accepted).toBe(false)
    expect(controller.isLoopbackAccepted.value).toBe(false)

    await vi.advanceTimersByTimeAsync(DEVICE_LOGIN_NO_RESPONSE_MS)
    expect(controller.noResponse.value).toBe(true)

    controller.dispose()
  })

  it('lna denied：不探测、不自动打开深链；显式 useDeepLink 才打开', async () => {
    const { controller, openDeepLink, deliverIntent } = createLoopbackHarness({
      lna: 'denied',
    })

    await controller.start()

    expect(deliverIntent).not.toHaveBeenCalled()
    expect(openDeepLink).not.toHaveBeenCalled()
    expect(controller.phase.value).toBe('waiting')
    expect(controller.delivery.value).toBe('lna-denied')
    expect(controller.isLnaDenied.value).toBe(true)
    expect(controller.lnaState.value).toBe('denied')

    controller.useDeepLink()
    expect(openDeepLink).toHaveBeenCalledWith(
      `walnut-admin://auth/device?intent=${INTENT_ID}&challenge=${CHALLENGE}`,
    )
    expect(controller.delivery.value).toBe('deeplink')
    expect(controller.isLnaDenied.value).toBe(false)

    await vi.advanceTimersByTimeAsync(DEVICE_LOGIN_NO_RESPONSE_MS)
    expect(controller.noResponse.value).toBe(true)
    controller.dispose()
  })

  it('探测 / LNA 查询抛异常时安全降级深链', async () => {
    const queryLnaState = vi.fn(async (): Promise<LoopbackLnaState> =>
      Promise.reject(new Error('permissions blew up')),
    )
    const deliverIntent = vi.fn(async (): Promise<LoopbackProbeAndDeliverResult> =>
      Promise.reject(new Error('probe blew up')),
    )
    const { controller, openDeepLink } = createHarness({
      loopback: { queryLnaState, deliverIntent },
    })

    await controller.start()

    expect(controller.lnaState.value).toBe('unknown')
    expect(controller.loopbackProbe.value).toBeNull()
    expect(controller.delivery.value).toBe('deeplink')
    expect(openDeepLink).toHaveBeenCalledTimes(1)
    expect(controller.phase.value).toBe('waiting')

    controller.dispose()
  })

  it('attached 后清除 loopback 60s 超时计时器与提示', async () => {
    const api = createApi({
      claim: vi.fn(async () => claimResponse('ATTACHED')),
    })
    const queryLnaState = vi.fn(async (): Promise<LoopbackLnaState> => 'granted')
    const deliverIntent = vi.fn(async (): Promise<LoopbackProbeAndDeliverResult> => acceptedProbe())
    const { controller } = createHarness({
      api,
      loopback: { queryLnaState, deliverIntent },
    })

    await controller.start()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(controller.state.value).toBe('ATTACHED')
    expect(controller.isAttached.value).toBe(true)

    await vi.advanceTimersByTimeAsync(DEVICE_LOGIN_LOOPBACK_CONFIRM_TIMEOUT_MS)
    expect(controller.loopbackTimedOut.value).toBe(false)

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
