import type { AppLockSessionPort } from './controller'
import type { BiometricOutcome, BiometricPort, BiometricStatus } from '@/native/biometric'
import { BIOMETRIC_PROTOCOL_VERSION, createBiometricGateway } from '@/native/biometric'

/** 单测辅助（非生产入口）：构造原生 status / fake port / fake session。 */

export function makeBiometricStatus(overrides: Partial<BiometricStatus> = {}): BiometricStatus {
  return {
    protocolVersion: BIOMETRIC_PROTOCOL_VERSION,
    apiLevel: 35,
    supported: true,
    enrolled: true,
    deviceSecure: true,
    enabled: false,
    hasVault: false,
    hasKey: false,
    unlocked: false,
    locked: false,
    reason: null,
    ...overrides,
  }
}

/** 已开启 App 锁的 status（enabled 必须同时有 vault / key；缺省 locked）。 */
export function enabledBiometricStatus(overrides: Partial<BiometricStatus> = {}): BiometricStatus {
  return makeBiometricStatus({
    enabled: true,
    hasVault: true,
    hasKey: true,
    locked: true,
    ...overrides,
  })
}

type OutcomeMethod = 'enable' | 'verify' | 'disable' | 'reset' | 'lock' | 'openEnrollmentSettings'
export type BiometricCall = 'status' | OutcomeMethod

const OK_RESULTS: Record<OutcomeMethod, BiometricOutcome> = {
  enable: { ok: true, unlocked: true },
  verify: { ok: true, unlocked: true },
  disable: { ok: true, keyDeleted: true },
  reset: { ok: true },
  lock: { ok: true },
  openEnrollmentSettings: { ok: true, opened: true },
}

export interface FakeBiometric {
  port: BiometricPort
  gateway: ReturnType<typeof createBiometricGateway>
  calls: BiometricCall[]
  currentStatus: BiometricStatus
  setStatus: (status: BiometricStatus) => void
  pushStatus: (status: BiometricStatus | Error) => void
  pushResult: (method: OutcomeMethod, result: BiometricOutcome | Error) => void
}

export function createFakeBiometric(
  initialStatus: BiometricStatus = makeBiometricStatus(),
): FakeBiometric {
  let currentStatus = initialStatus
  const statusQueue: Array<BiometricStatus | Error> = []
  const resultQueues: Record<OutcomeMethod, Array<BiometricOutcome | Error>> = {
    enable: [],
    verify: [],
    disable: [],
    reset: [],
    lock: [],
    openEnrollmentSettings: [],
  }
  const calls: BiometricCall[] = []

  function takeOutcome(method: OutcomeMethod): Promise<BiometricOutcome> {
    const queued = resultQueues[method].shift() ?? OK_RESULTS[method]
    return queued instanceof Error ? Promise.reject(queued) : Promise.resolve(queued)
  }

  const port: BiometricPort = {
    async status() {
      calls.push('status')
      const queued = statusQueue.shift()
      if (queued instanceof Error) throw queued
      return queued ?? currentStatus
    },
    enable() {
      calls.push('enable')
      return takeOutcome('enable')
    },
    verify() {
      calls.push('verify')
      return takeOutcome('verify')
    },
    disable() {
      calls.push('disable')
      return takeOutcome('disable')
    },
    reset() {
      calls.push('reset')
      return takeOutcome('reset')
    },
    lock() {
      calls.push('lock')
      return takeOutcome('lock')
    },
    openEnrollmentSettings() {
      calls.push('openEnrollmentSettings')
      return takeOutcome('openEnrollmentSettings')
    },
  }

  return {
    port,
    gateway: createBiometricGateway({ port, isNative: true, statusTimeoutMs: 0 }),
    calls,
    get currentStatus() {
      return currentStatus
    },
    setStatus(status) {
      currentStatus = status
    },
    pushStatus(status) {
      statusQueue.push(status)
    },
    pushResult(method, result) {
      resultQueues[method].push(result)
    },
  }
}

export interface FakeSession {
  session: AppLockSessionPort
  hasSession: () => boolean
  setHasSession: (value: boolean, notify?: boolean) => void
  signOutCalls: () => number
  clearLocalCalls: () => number
  setFailSignOut: (value: boolean) => void
  setSignOutClears: (value: boolean) => void
}

export function createFakeSession(initialHasSession: boolean): FakeSession {
  const listeners = new Set<() => void>()
  const state = {
    hasSession: initialHasSession,
    signOutCalls: 0,
    clearLocalCalls: 0,
    failSignOut: false,
    signOutClears: true,
  }

  function emit(): void {
    for (const listener of Array.from(listeners)) listener()
  }

  const session: AppLockSessionPort = {
    hasSession: () => state.hasSession,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    async signOut() {
      state.signOutCalls += 1
      if (state.failSignOut) throw new Error('signout failed')
      if (state.signOutClears) {
        state.hasSession = false
        emit()
      }
    },
    async clearLocal() {
      state.clearLocalCalls += 1
      state.hasSession = false
      emit()
    },
  }

  return {
    session,
    hasSession: () => state.hasSession,
    setHasSession(value, notify = true) {
      state.hasSession = value
      if (notify) emit()
    },
    signOutCalls: () => state.signOutCalls,
    clearLocalCalls: () => state.clearLocalCalls,
    setFailSignOut(value) {
      state.failSignOut = value
    },
    setSignOutClears(value) {
      state.signOutClears = value
    },
  }
}

/** 让已排队的 microtask / 0ms timer 跑完。 */
export async function flushAsync(): Promise<void> {
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await Promise.resolve()
}
