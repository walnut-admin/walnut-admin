import type { SignRecoveryRequirement } from '@/crypto/sign-recovery'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearMobileSignRecoveryState,
  configureMobileHttpFlows,
  createMobileSignRecoveryEffect,
  readMobileSignRecoveryState,
  resetMobileSignRecoveryForTests,
  showMobileSignRecovery,
  SIGN_RECOVERY_NAV_DEBOUNCE_MS,
} from '../business/flows'

const REQUIREMENT: SignRecoveryRequirement = {
  reason: 'step-up-required',
  availableMethods: ['mfa'],
  code: 40119,
}

describe('r2-B 恢复页桥（mobile-app）', () => {
  beforeEach(() => {
    resetMobileSignRecoveryForTests()
  })

  afterEach(() => {
    configureMobileHttpFlows(null)
    resetMobileSignRecoveryForTests()
    vi.restoreAllMocks()
  })

  it('记录恢复需求并 push 恢复页；去抖窗口内并发只导航一次，需求以最新为准', async () => {
    const toSignRecovery = vi.fn()
    configureMobileHttpFlows({
      toAccountLocked: vi.fn(),
      toStepUp: vi.fn(),
      toSignRecovery,
    })

    showMobileSignRecovery(REQUIREMENT)
    await vi.waitFor(() => expect(toSignRecovery).toHaveBeenCalledTimes(1))
    expect(readMobileSignRecoveryState()).toEqual(REQUIREMENT)

    const second: SignRecoveryRequirement = {
      reason: 'no-verify-method',
      availableMethods: [],
      code: 40000,
    }
    showMobileSignRecovery(second)
    expect(toSignRecovery).toHaveBeenCalledTimes(1)
    expect(readMobileSignRecoveryState()).toEqual(second)
  })

  it('过窗口后再次需要恢复仍会导航；createMobileSignRecoveryEffect 转发同一出口', async () => {
    const toSignRecovery = vi.fn()
    configureMobileHttpFlows({
      toAccountLocked: vi.fn(),
      toStepUp: vi.fn(),
      toSignRecovery,
    })
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const effect = createMobileSignRecoveryEffect()
    effect(REQUIREMENT)
    await vi.waitFor(() => expect(toSignRecovery).toHaveBeenCalledTimes(1))

    now += SIGN_RECOVERY_NAV_DEBOUNCE_MS + 1
    effect(REQUIREMENT)
    await vi.waitFor(() => expect(toSignRecovery).toHaveBeenCalledTimes(2))
    expect(readMobileSignRecoveryState()).toEqual(REQUIREMENT)
  })

  it('导航失败不抛出（需求仍记录，错误由请求层原样抛给页面）', async () => {
    configureMobileHttpFlows({
      toAccountLocked: vi.fn(),
      toStepUp: vi.fn(),
      toSignRecovery: () => Promise.reject(new Error('navigation failed')),
    })
    expect(() => showMobileSignRecovery(REQUIREMENT)).not.toThrow()
    expect(readMobileSignRecoveryState()).toEqual(REQUIREMENT)
    await Promise.resolve()
  })

  it('clearMobileSignRecoveryState 只清需求记录，不影响去抖时间戳', () => {
    clearMobileSignRecoveryState()
    expect(readMobileSignRecoveryState()).toBeNull()
  })
})
